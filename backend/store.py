"""Per-user data storage: watchlist, settings, drawings, alerts, portfolio, events.

Two modes, picked from the environment at startup:

* **supabase** (SUPABASE_URL + SUPABASE_PUBLISHABLE_KEY set): users sign in with Supabase
  Auth; their rows live in Supabase Postgres behind row-level security. Requests
  are made with the user's own access token, so the database itself enforces
  that nobody reads another account's data. The background worker uses
  SUPABASE_SECRET_KEY (bypasses RLS) to evaluate alerts for all users.
* **local** (nothing set): single user, everything in data/market.db, no login.

Market data (candles) is always cached locally in SQLite; it isn't per user.
"""

import hashlib
import logging
import os
import threading
import time

import requests

from . import catalog, db

log = logging.getLogger("store")

LOCAL_USER = "local"


def _publishable() -> str:
    """Publishable key (current name) or the legacy anon key."""
    return os.environ.get("SUPABASE_PUBLISHABLE_KEY") or os.environ.get("SUPABASE_ANON_KEY") or ""


def mode() -> str:
    return "supabase" if os.environ.get("SUPABASE_URL") and _publishable() else "local"


def public_config() -> dict:
    """What the browser needs to sign in. The anon/publishable key is meant to be public."""
    if mode() != "supabase":
        return {"auth": "local"}
    return {"auth": "supabase", "supabase_url": os.environ["SUPABASE_URL"].rstrip("/"),
            "supabase_anon_key": _publishable()}


class AuthError(Exception):
    pass


# --- token verification (supabase mode) -------------------------------------

_tok_cache: dict[str, tuple[float, dict]] = {}
_tok_lock = threading.Lock()
_http = requests.Session()
TOKEN_TTL = 300


def _url(path: str) -> str:
    return os.environ["SUPABASE_URL"].rstrip("/") + path


def verify_token(token: str | None) -> dict:
    """Return {"id", "email"} for a valid Supabase access token, else raise AuthError.

    Asks Supabase Auth directly (works with both legacy and new signing keys) and
    caches the answer briefly so each API call doesn't cost a round trip.
    """
    if not token:
        raise AuthError("Giriş gerekli")
    key = hashlib.sha256(token.encode()).hexdigest()
    now = time.time()
    with _tok_lock:
        hit = _tok_cache.get(key)
        if hit and hit[0] > now:
            return hit[1]
    try:
        r = _http.get(_url("/auth/v1/user"), timeout=10, headers={
            "apikey": _publishable(), "Authorization": f"Bearer {token}"})
    except requests.RequestException as e:
        raise AuthError(f"Supabase'e ulaşılamadı: {type(e).__name__}")
    if r.status_code != 200:
        raise AuthError("Oturum geçersiz veya süresi doldu")
    u = r.json()
    user = {"id": u["id"], "email": u.get("email") or ""}
    with _tok_lock:
        if len(_tok_cache) > 1000:
            _tok_cache.clear()
        _tok_cache[key] = (now + TOKEN_TTL, user)
    return user


# --- PostgREST helper ---------------------------------------------------------

class _Rest:
    """Tiny PostgREST client. `token` = user JWT (RLS applies) or None for the secret key."""

    def __init__(self, token: str | None):
        if token:
            self.headers = {"apikey": _publishable(), "Authorization": f"Bearer {token}"}
        else:
            secret = os.environ.get("SUPABASE_SECRET_KEY") or os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
            if not secret:
                raise RuntimeError("SUPABASE_SECRET_KEY eksik (.env)")
            self.headers = {"apikey": secret}
            if secret.startswith("eyJ"):  # legacy service_role JWT also goes in Authorization
                self.headers["Authorization"] = f"Bearer {secret}"

    def req(self, method: str, table: str, params: dict | None = None, json=None, prefer: str | None = None):
        h = dict(self.headers)
        if prefer:
            h["Prefer"] = prefer
        r = _http.request(method, _url(f"/rest/v1/{table}"), params=params, json=json, headers=h, timeout=15)
        if r.status_code >= 400:
            # Body may describe the SQL problem; never includes keys.
            log.warning("supabase %s %s -> %s %s", method, table, r.status_code, r.text[:300])
            raise RuntimeError(f"Supabase hatası ({r.status_code})")
        return r.json() if r.content else None

    def get(self, table, **params):
        return self.req("GET", table, params=params)

    def insert(self, table, row, upsert: str | None = None):
        prefer = "return=representation"
        params = None
        if upsert:
            prefer += ",resolution=merge-duplicates"
            params = {"on_conflict": upsert}
        return self.req("POST", table, params=params, json=row, prefer=prefer)

    def update(self, table, row, **filters):
        return self.req("PATCH", table, params=filters, json=row, prefer="return=representation")

    def delete(self, table, **filters):
        return self.req("DELETE", table, params=filters, prefer="return=representation")


def _eq(v) -> str:
    return f"eq.{v}"


# --- user-scoped stores -----------------------------------------------------------

class LocalStore:
    """Single-user store backed by the local SQLite file."""

    user_id = LOCAL_USER

    def watchlist(self): return db.get_watchlist()
    def add_watch(self, s): db.add_to_watchlist(s)
    def remove_watch(self, s): db.remove_from_watchlist(s)
    def get_setting(self, k, default=None): return db.get_setting(k, default)
    def set_setting(self, k, v): db.set_setting(k, v)
    def drawings(self, symbol, unit): return db.get_drawings(symbol, unit)
    def add_drawing(self, symbol, unit, data): return db.add_drawing(symbol, unit, data)
    def update_drawing(self, did, data): return db.update_drawing(did, data)
    def delete_drawing(self, did): db.delete_drawings(drawing_id=did)
    def clear_drawings(self, symbol, unit): return db.delete_drawings(symbol=symbol, unit=unit)
    def alerts(self): return db.get_alerts()
    def alert(self, aid): return db.get_alert(aid)
    def add_alert(self, symbol, kind, params, note): return db.get_alert(db.add_alert(symbol, kind, params, note))
    def update_alert(self, aid, **f): db.update_alert(aid, **_alert_fields(f))
    def delete_alert(self, aid): db.delete_alert(aid)
    def positions(self): return db.get_positions()
    def add_position(self, *a): return db.add_position(*a)
    def update_position(self, pid, *a): return db.update_position(pid, *a)
    def delete_position(self, pid): db.delete_position(pid)
    def events(self): return db.get_events()
    def add_event(self, *a): return db.add_event(*a)
    def delete_event(self, eid): db.delete_event(eid)


def _alert_fields(f: dict) -> dict:
    if "active" in f and f["active"] is not None:
        f["active"] = bool(f["active"])
    return f


def _alert_row(r: dict) -> dict:
    r = dict(r)
    r.pop("user_id", None)
    r["params"] = r.get("params") or {}
    return r


def _drawing_row(r: dict) -> dict:
    return {"id": r["id"], "symbol": r["symbol"], "unit": r["unit"], **(r["data"] or {})}


POS_SELECT = "id,symbol,qty,cost,date,note"


class SupabaseStore:
    """Store bound to one signed-in user; every call carries their token (RLS)."""

    def __init__(self, user: dict, token: str):
        self.user_id = user["id"]
        self.email = user.get("email", "")
        self.r = _Rest(token)

    # watchlist (new accounts start with the default list)
    def watchlist(self):
        rows = self.r.get("watchlist", select="symbol", order="position")
        if not rows and not self.get_setting("watchlist_seeded"):
            self.r.insert("watchlist", [{"symbol": s, "position": i} for i, s in enumerate(catalog.DEFAULT_WATCHLIST)])
            self.set_setting("watchlist_seeded", True)
            return list(catalog.DEFAULT_WATCHLIST)
        return [x["symbol"] for x in rows]

    def add_watch(self, s):
        rows = self.r.get("watchlist", select="position", order="position.desc", limit=1)
        pos = rows[0]["position"] + 1 if rows else 0
        self.r.req("POST", "watchlist", params={"on_conflict": "user_id,symbol"},
                   json={"symbol": s, "position": pos}, prefer="resolution=ignore-duplicates")
        self.set_setting("watchlist_seeded", True)

    def remove_watch(self, s):
        self.r.delete("watchlist", symbol=_eq(s))
        self.set_setting("watchlist_seeded", True)

    # settings
    def get_setting(self, k, default=None):
        rows = self.r.get("settings", select="value", key=_eq(k))
        return rows[0]["value"] if rows else default

    def set_setting(self, k, v):
        self.r.insert("settings", {"user_id": self.user_id, "key": k, "value": v}, upsert="user_id,key")

    # drawings
    def drawings(self, symbol, unit):
        rows = self.r.get("drawings", select="id,symbol,unit,data", symbol=_eq(symbol), unit=_eq(unit), order="id")
        return [_drawing_row(x) for x in rows]

    def add_drawing(self, symbol, unit, data):
        return _drawing_row(self.r.insert("drawings", {"symbol": symbol, "unit": unit, "data": data})[0])

    def update_drawing(self, did, data):
        return bool(self.r.update("drawings", {"data": data}, id=_eq(did)))

    def delete_drawing(self, did):
        self.r.delete("drawings", id=_eq(did))

    def clear_drawings(self, symbol, unit):
        return len(self.r.delete("drawings", symbol=_eq(symbol), unit=_eq(unit)) or [])

    # alerts
    def alerts(self):
        return [_alert_row(x) for x in self.r.get("alerts", select="*", order="id.desc")]

    def alert(self, aid):
        rows = self.r.get("alerts", select="*", id=_eq(aid))
        return _alert_row(rows[0]) if rows else None

    def add_alert(self, symbol, kind, params, note):
        row = {"symbol": symbol, "kind": kind, "params": params, "note": note, "created": time.time()}
        return _alert_row(self.r.insert("alerts", row)[0])

    def update_alert(self, aid, **f):
        self.r.update("alerts", _alert_fields(f), id=_eq(aid))

    def delete_alert(self, aid):
        self.r.delete("alerts", id=_eq(aid))

    # portfolio
    def positions(self):
        return self.r.get("positions", select=POS_SELECT, order="symbol,date")

    def add_position(self, symbol, qty, cost, date, note):
        row = {"symbol": symbol, "qty": qty, "cost": cost, "date": date, "note": note}
        return self.r.insert("positions", row)[0]["id"]

    def update_position(self, pid, symbol, qty, cost, date, note):
        row = {"symbol": symbol, "qty": qty, "cost": cost, "date": date, "note": note}
        return bool(self.r.update("positions", row, id=_eq(pid)))

    def delete_position(self, pid):
        self.r.delete("positions", id=_eq(pid))

    # manual calendar events
    def events(self):
        return self.r.get("events", select="id,date,title,note", order="date")

    def add_event(self, date, title, note):
        return self.r.insert("events", {"date": date, "title": title, "note": note})[0]["id"]

    def delete_event(self, eid):
        self.r.delete("events", id=_eq(eid))


def for_request(token: str | None):
    """Store for an API call. Raises AuthError in supabase mode without a valid token."""
    if mode() == "local":
        return LocalStore()
    return SupabaseStore(verify_token(token), token)


# --- worker-side access across all users ---------------------------------------
# Used by the background loop only (never with request input).

class Admin:
    def __init__(self):
        self.local = mode() == "local"
        self.r = None if self.local else _Rest(None)

    def watchlists(self) -> dict[str, list[str]]:
        if self.local:
            return {LOCAL_USER: db.get_watchlist()}
        out: dict[str, list[str]] = {}
        for x in self.r.get("watchlist", select="user_id,symbol", order="position"):
            out.setdefault(x["user_id"], []).append(x["symbol"])
        return out

    def position_symbols(self) -> list[str]:
        if self.local:
            return sorted({p["symbol"] for p in db.get_positions()})
        return sorted({x["symbol"] for x in self.r.get("positions", select="symbol")})

    def active_alerts(self) -> list[dict]:
        if self.local:
            return [a | {"user_id": LOCAL_USER} for a in db.get_alerts(active_only=True)]
        return [_alert_row(x) | {"user_id": x["user_id"]}
                for x in self.r.get("alerts", select="*", active="is.true")]

    def update_alert(self, aid, **f):
        if self.local:
            db.update_alert(aid, **_alert_fields(f))
        else:
            self.r.update("alerts", _alert_fields(f), id=_eq(aid))

    def telegram_chats(self) -> dict[str, str]:
        """user_id -> Telegram chat id each user saved in their settings."""
        if self.local:
            chat = db.get_setting("telegram_chat_id") or os.environ.get("TELEGRAM_CHAT_ID")
            return {LOCAL_USER: chat} if chat else {}
        rows = self.r.get("settings", select="user_id,value", key="eq.telegram_chat_id")
        return {x["user_id"]: str(x["value"]) for x in rows if x["value"]}
