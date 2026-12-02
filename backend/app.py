"""FastAPI app: REST API, WebSocket price push, background refresh worker,
and the static frontend.

On Vercel (the VERCEL env var is set) there is no long-running process: no worker,
no WebSocket, no writable disk. The browser polls /api/live instead, which refreshes
that user's prices and checks their alarms; the price cache lives in Supabase
(cache.py); a daily cron call keeps the symbol list fresh.

Run:  .venv\\Scripts\\python -m uvicorn backend.app:app --port 8000
"""

import asyncio
import contextlib
import json
import logging
import math
import os
import mimetypes
from pathlib import Path

import re
import threading
import time

from fastapi import Body, Depends, FastAPI, Header, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import alerts, cache, catalog, data, db, news, notifier, portfolio, source, universe, store as stores
from .store import Admin, AuthError

notifier.load_env()
# Windows' registry often maps .js to text/plain, which browsers reject for ES modules.
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("application/manifest+json", ".webmanifest")

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("app")

REFRESH_SECONDS = 60
FRONTEND = Path(__file__).resolve().parent.parent / "public"


def _clean(obj):
    """Replace NaN/inf with None so the JSON is valid."""
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    if isinstance(obj, dict):
        return {k: _clean(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [_clean(v) for v in obj]
    return obj


class Hub:
    """Connected browsers, each tagged with the signed-in user's id."""

    def __init__(self) -> None:
        self.clients: dict[WebSocket, str] = {}

    async def send(self, ws: WebSocket, msg: dict) -> None:
        try:
            await ws.send_json(msg)
        except Exception:
            self.clients.pop(ws, None)


hub = Hub()


def _cycle() -> tuple[dict[str, list[dict]], list[dict]]:
    """One refresh pass (runs in a thread): returns per-user watchlist quotes and fired alerts."""
    admin = Admin()
    watchlists = admin.watchlists()
    active = admin.active_alerts()
    symbols = {s for syms in watchlists.values() for s in syms}
    symbols |= {a["symbol"] for a in active} | set(admin.position_symbols())
    data.refresh_daily(sorted(symbols))
    snaps = {uid: data.watchlist_snapshot(watchlists.get(uid, [])) for uid in set(hub.clients.values())}
    return snaps, alerts.check_all(admin, active)


async def worker() -> None:
    """Refresh prices on a fixed cadence, push them to clients, evaluate alerts."""
    while True:
        try:
            snaps, fired = await asyncio.to_thread(_cycle)
            health = source.health()
            for ws, uid in list(hub.clients.items()):
                if uid in snaps:
                    await hub.send(ws, {"type": "watchlist", "data": _clean(snaps[uid])})
                await hub.send(ws, {"type": "source", "data": health})
            for a in fired:
                uid = a.pop("user_id")
                for ws, cuid in list(hub.clients.items()):
                    if cuid == uid:
                        await hub.send(ws, {"type": "alert", "data": _clean(a)})
        except RuntimeError as e:
            # Config/Supabase problems: one line, not a traceback every minute.
            log.warning("worker cycle skipped: %s", e)
        except Exception:
            log.exception("worker cycle failed")
        await asyncio.sleep(REFRESH_SECONDS)


@contextlib.asynccontextmanager
async def lifespan(_: FastAPI):
    if cache.serverless():  # nothing may outlive a request there; see ensure_universe()
        yield
        return
    db.init(catalog.DEFAULT_WATCHLIST)
    ensure_universe()
    tasks = [asyncio.create_task(worker()), asyncio.create_task(universe_refresher())]
    yield
    for t in tasks:
        t.cancel()


_universe = {"loaded": False, "tried": 0.0}
_universe_lock = threading.Lock()


def ensure_universe() -> None:
    """Register the full symbol list once per process (lazily: serverless has no startup hook
    we can rely on). An empty cache on a fresh deployment is filled on the spot."""
    if _universe["loaded"]:
        return
    with _universe_lock:
        if _universe["loaded"] or time.time() - _universe["tried"] < 60:
            return
        _universe["tried"] = time.time()
        try:
            if universe.load() == 0 and cache.serverless():
                universe.refresh()
            _universe["loaded"] = True
        except Exception:
            log.exception("symbol list could not be loaded; only the curated symbols are available")


async def universe_refresher():
    """Keep the full BIST / NASDAQ symbol list fresh (weekly), off the event loop."""
    while True:
        if universe.is_stale():
            try:
                await asyncio.to_thread(universe.refresh)
            except Exception:
                log.exception("universe refresh failed")
        await asyncio.sleep(6 * 3600)


app = FastAPI(title="Piyasa Takip", lifespan=lifespan)
app.add_middleware(GZipMiddleware, minimum_size=2048)


@app.middleware("http")
async def no_cache_frontend(request, call_next):
    """Always revalidate frontend files so edits show up on a normal reload."""
    resp = await call_next(request)
    if not request.url.path.startswith("/api"):
        resp.headers["Cache-Control"] = "no-cache"
    return resp


def user_store(authorization: str | None = Header(None)):
    """Per-request store for the signed-in user (401 if signed out in supabase mode)."""
    token = authorization[7:] if authorization and authorization.lower().startswith("bearer ") else None
    ensure_universe()
    try:
        return stores.for_request(token)
    except AuthError as e:
        raise HTTPException(401, str(e))


Store = Depends(user_store)


@app.get("/api/config")
def config():
    """Public: tells the browser whether to show the login screen and how to get live prices."""
    cfg = stores.public_config() | {"realtime": "poll" if cache.serverless() else "ws",
                                    "poll_seconds": REFRESH_SECONDS}
    if cache.serverless() and stores.mode() == "local":
        # Local mode writes to SQLite, and Vercel's disk is read-only: say so instead of 500s.
        cfg["error"] = ("Sunucu ayarı eksik: Vercel'de SUPABASE_URL ve SUPABASE_PUBLISHABLE_KEY tanımlı değil. "
                        "Vercel > Settings > Environment Variables bölümünden ekleyip yeniden dağıtın (Redeploy).")
    return cfg


@app.get("/api/me")
def me(st=Store):
    chat = st.get_setting("telegram_chat_id") or ""
    if not chat and stores.mode() == "local":
        chat = os.environ.get("TELEGRAM_CHAT_ID", "")
    return {"auth": stores.mode(), "email": getattr(st, "email", ""),
            "telegram_bot": notifier.telegram_configured(), "telegram_chat": chat}


class TelegramIn(BaseModel):
    chat_id: str = ""


@app.put("/api/me/telegram")
def set_telegram(body: TelegramIn, st=Store):
    chat = body.chat_id.strip()
    if chat and not re.fullmatch(r"-?\d{3,20}", chat):
        raise HTTPException(400, "Sohbet ID'si sadece rakamlardan oluşmalı (grup ise başında - olabilir)")
    st.set_setting("telegram_chat_id", chat or None)
    return {"ok": True}


@app.get("/api/symbols", dependencies=[Store])
def symbols():
    return [s.to_dict() | {"units": data.units_for(s), "curated": s.symbol in catalog.BY_SYMBOL}
            for s in catalog.all_symbols()]


@app.get("/api/intervals", dependencies=[Store])
def intervals():
    return data.INTERVALS


@app.get("/api/candles", dependencies=[Store])
def candles(symbol: str, interval: str = "1d", unit: str | None = None):
    try:
        rows = data.candles(symbol, interval, unit)
    except (KeyError, ValueError) as e:
        raise HTTPException(404, str(e))
    return JSONResponse(_clean({"symbol": catalog.get(symbol).to_dict(),
                                "interval": interval, "unit": unit, "candles": rows,
                                "source": source.health()}))


@app.get("/api/source", dependencies=[Store])
def source_health():
    """Is the upstream price source answering? (rate limit / blocked / unreachable)"""
    return source.health()


@app.get("/api/live")
def live(st=Store):
    """One poll (used instead of the WebSocket on Vercel): refresh this user's prices,
    check their alarms, and report the data source's health."""
    watch = st.watchlist()
    active = [a for a in st.alerts() if a.get("active")]
    syms = set(watch) | {a["symbol"] for a in active} | {p["symbol"] for p in st.positions()}
    data.refresh_daily(sorted(syms))
    fired = alerts.check_user(st, active)
    for a in fired:
        a.pop("user_id", None)
    return JSONResponse(_clean({"watchlist": data.watchlist_snapshot(watch), "alerts": fired,
                                "source": source.health()}))


@app.get("/api/cron/daily")
def cron_daily(authorization: str | None = Header(None)):
    """Called by Vercel Cron once a day (Authorization: Bearer $CRON_SECRET)."""
    secret = os.environ.get("CRON_SECRET")
    if not secret:
        raise HTTPException(503, "CRON_SECRET is not set")
    if authorization != f"Bearer {secret}":
        raise HTTPException(401, "unauthorized")
    if not universe.is_stale():
        return {"universe": "fresh"}
    return {"universe": universe.refresh()}


@app.get("/api/watchlist")
def watchlist(st=Store):
    return JSONResponse(_clean(data.watchlist_snapshot(st.watchlist())))


class AddSymbol(BaseModel):
    symbol: str


@app.post("/api/watchlist")
def add_watchlist(body: AddSymbol, st=Store):
    try:
        sym = catalog.get(body.symbol)
    except KeyError as e:
        raise HTTPException(404, str(e))
    st.add_watch(sym.symbol)
    return JSONResponse(_clean(data.quote(sym.symbol)))


@app.delete("/api/watchlist/{symbol}")
def remove_watchlist(symbol: str, st=Store):
    st.remove_watch(symbol.upper())
    return {"ok": True}


# --- settings (indicator config + templates) ------------------------------

SETTING_KEYS = {"indicators", "indicator_templates"}


@app.get("/api/settings/{key}")
def get_setting(key: str, st=Store):
    if key not in SETTING_KEYS:
        raise HTTPException(404, "unknown setting")
    return {"key": key, "value": st.get_setting(key)}


@app.put("/api/settings/{key}")
def put_setting(key: str, body: dict = Body(...), st=Store):
    if key not in SETTING_KEYS:
        raise HTTPException(404, "unknown setting")
    st.set_setting(key, body.get("value"))
    return {"ok": True}


# --- drawings ----------------------------------------------------------------

DRAWING_TYPES = {"trend", "ray", "extended", "hline", "hray", "vline", "channel", "fib",
                 "rect", "text", "long", "short", "measure", "pricerange", "daterange"}


class DrawingIn(BaseModel):
    symbol: str
    unit: str
    type: str
    points: list[dict]
    text: str = ""
    color: str = "#4c8dff"


def _drawing_data(d: DrawingIn) -> dict:
    if d.type not in DRAWING_TYPES:
        raise HTTPException(400, "unknown drawing type")
    pts = [{"time": float(p["time"]), "price": float(p["price"])} for p in d.points][:3]
    return {"type": d.type, "points": pts, "text": d.text[:300], "color": d.color[:20]}


@app.get("/api/drawings")
def list_drawings(symbol: str, unit: str, st=Store):
    return st.drawings(symbol.upper(), unit)


@app.post("/api/drawings")
def create_drawing(d: DrawingIn, st=Store):
    return st.add_drawing(d.symbol.upper(), d.unit, _drawing_data(d))


@app.put("/api/drawings/{drawing_id}")
def edit_drawing(drawing_id: int, d: DrawingIn, st=Store):
    if not st.update_drawing(drawing_id, _drawing_data(d)):
        raise HTTPException(404, "not found")
    return {"ok": True}


@app.delete("/api/drawings/{drawing_id}")
def remove_drawing(drawing_id: int, st=Store):
    st.delete_drawing(drawing_id)
    return {"ok": True}


@app.delete("/api/drawings")
def clear_drawings(symbol: str, unit: str, st=Store):
    return {"deleted": st.clear_drawings(symbol.upper(), unit)}


# --- alerts --------------------------------------------------------------------

class AlertIn(BaseModel):
    symbol: str
    kind: str
    params: dict = {}
    note: str = ""


@app.get("/api/alerts/kinds", dependencies=[Store])
def alert_kinds():
    return [{"kind": k, "label": v[0], "crossing": v[1], "params": v[2]} for k, v in alerts.KINDS.items()]


@app.get("/api/alerts")
def list_alerts(st=Store):
    return JSONResponse(_clean(st.alerts()))


@app.post("/api/alerts")
def create_alert(a: AlertIn, st=Store):
    try:
        return JSONResponse(_clean(alerts.create(st, a.symbol, a.kind, a.params, a.note)))
    except (KeyError, ValueError) as e:
        raise HTTPException(400, str(e))


@app.post("/api/alerts/{alert_id}/rearm")
def rearm_alert(alert_id: int, st=Store):
    a = alerts.rearm(st, alert_id)
    if not a:
        raise HTTPException(404, "not found")
    return JSONResponse(_clean(a))


@app.delete("/api/alerts/{alert_id}")
def delete_alert(alert_id: int, st=Store):
    st.delete_alert(alert_id)
    return {"ok": True}


@app.post("/api/telegram/test")
def telegram_test(st=Store):
    chat = me(st)["telegram_chat"]
    ok, info = notifier.send_telegram("✅ Piyasa Takip: Telegram bağlantısı çalışıyor.", chat)
    return {"ok": ok, "info": info}


# --- portfolio -----------------------------------------------------------------

class PositionIn(BaseModel):
    symbol: str
    qty: float
    cost: float
    date: str | None = None
    note: str = ""


@app.get("/api/portfolio")
def get_portfolio(st=Store):
    return JSONResponse(_clean(portfolio.summary(st)))


@app.post("/api/portfolio")
def add_position(p: PositionIn, st=Store):
    try:
        args = portfolio.validate(p.symbol, p.qty, p.cost, p.date, p.note)
    except (KeyError, ValueError) as e:
        raise HTTPException(400, str(e))
    return {"id": st.add_position(*args)}


@app.put("/api/portfolio/{pid}")
def edit_position(pid: int, p: PositionIn, st=Store):
    try:
        args = portfolio.validate(p.symbol, p.qty, p.cost, p.date, p.note)
    except (KeyError, ValueError) as e:
        raise HTTPException(400, str(e))
    if not st.update_position(pid, *args):
        raise HTTPException(404, "not found")
    return {"ok": True}


@app.delete("/api/portfolio/{pid}")
def remove_position(pid: int, st=Store):
    st.delete_position(pid)
    return {"ok": True}


# --- news & calendar -----------------------------------------------------------

def _feed_symbols(st, symbol: str | None) -> list[str]:
    if symbol:
        return [catalog.get(symbol).symbol]
    return list(dict.fromkeys(st.watchlist() + [p["symbol"] for p in st.positions()]))


@app.get("/api/news")
def get_news(symbol: str | None = None, limit: int = 60, st=Store):
    try:
        syms = _feed_symbols(st, symbol)
    except KeyError as e:
        raise HTTPException(404, str(e))
    return news.feed(syms, limit=min(limit, 200))


@app.get("/api/calendar")
def get_calendar(symbol: str | None = None, st=Store):
    try:
        syms = _feed_symbols(st, symbol)
    except KeyError as e:
        raise HTTPException(404, str(e))
    return news.calendar(syms, st.events())


class EventIn(BaseModel):
    date: str
    title: str
    note: str = ""


@app.post("/api/events")
def add_event(e: EventIn, st=Store):
    from datetime import date as _d
    try:
        day = _d.fromisoformat(e.date).isoformat()
    except ValueError:
        raise HTTPException(400, "Geçersiz tarih")
    if not e.title.strip():
        raise HTTPException(400, "Başlık gerekli")
    return {"id": st.add_event(day, e.title.strip()[:120], e.note.strip()[:300])}


@app.delete("/api/events/{eid}")
def remove_event(eid: int, st=Store):
    st.delete_event(eid)
    return {"ok": True}


@app.websocket("/ws")
async def ws_endpoint(ws: WebSocket):
    """Live prices. In supabase mode the first message must be {"type":"auth","token":...};
    the token is not put in the URL so it doesn't end up in access logs."""
    await ws.accept()
    try:
        if stores.mode() == "local":
            hub.clients[ws] = stores.LOCAL_USER
            await hub.send(ws, {"type": "source", "data": source.health()})
        while True:
            raw = await ws.receive_text()
            if raw == "ping":
                continue
            try:
                msg = json.loads(raw)
            except ValueError:
                continue
            if msg.get("type") == "auth" and stores.mode() == "supabase":
                try:
                    user = await asyncio.to_thread(stores.verify_token, msg.get("token"))
                except AuthError:
                    await ws.close(code=4401)
                    return
                hub.clients[ws] = user["id"]
                await hub.send(ws, {"type": "source", "data": source.health()})
    except WebSocketDisconnect:
        pass
    finally:
        hub.clients.pop(ws, None)


# Locally FastAPI serves the frontend; on Vercel the CDN serves public/ and it isn't bundled.
if FRONTEND.is_dir():
    app.mount("/", StaticFiles(directory=FRONTEND, html=True), name="frontend")
