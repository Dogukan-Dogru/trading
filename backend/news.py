"""News headlines and the event calendar.

Headlines and earnings / dividend dates come from Yahoo Finance via yfinance
(cached in memory). Macro events such as FED / TCMB decisions are entered by the
user (events table), since there is no free, reliable feed for them.
"""

import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone

import yfinance as yf

from . import catalog

log = logging.getLogger("news")

NEWS_TTL = 15 * 60
CAL_TTL = 6 * 3600
_cache: dict[tuple, tuple[float, object]] = {}
_lock = threading.Lock()
_pool = ThreadPoolExecutor(max_workers=4, thread_name_prefix="news")


def _cached(key: tuple, ttl: float, fn):
    with _lock:
        hit = _cache.get(key)
        if hit and time.time() - hit[0] < ttl:
            return hit[1]
    try:
        val = fn()
    except Exception as e:
        log.warning("%s failed: %s", key, e)
        return hit[1] if hit else None  # serve stale data on errors
    with _lock:
        _cache[key] = (time.time(), val)
    return val


def _parse_news(item: dict, symbol: str) -> dict | None:
    c = item.get("content") or {}
    title = c.get("title")
    if not title:
        return None
    url = (c.get("clickThroughUrl") or {}).get("url") or (c.get("canonicalUrl") or {}).get("url")
    ts = c.get("pubDate") or c.get("displayTime")
    try:
        t = int(datetime.fromisoformat(ts.replace("Z", "+00:00")).timestamp()) if ts else None
    except ValueError:
        t = None
    return {
        "id": item.get("id") or c.get("id"),
        "symbol": symbol,
        "title": title,
        "summary": c.get("summary") or "",
        "url": url,
        "provider": (c.get("provider") or {}).get("displayName") or "",
        "time": t,
    }


def symbol_news(symbol: str) -> list[dict]:
    sym = catalog.get(symbol)
    if sym.ticker is None:
        return []

    def fetch():
        items = yf.Ticker(sym.ticker).news or []
        return [n for n in (_parse_news(i, sym.symbol) for i in items) if n]

    return _cached(("news", sym.symbol), NEWS_TTL, fetch) or []


def feed(symbols: list[str], limit: int = 60) -> list[dict]:
    """Merged, de-duplicated headlines for several symbols, newest first."""
    seen, out = set(), []
    for items in _pool.map(symbol_news, symbols):
        for n in items:
            if n["id"] in seen:
                continue
            seen.add(n["id"])
            out.append(n)
    out.sort(key=lambda n: n["time"] or 0, reverse=True)
    return out[:limit]


def _to_date(v) -> str | None:
    if v is None:
        return None
    if isinstance(v, (datetime, date)):
        return v.isoformat()[:10]
    return str(v)[:10]


def is_company(sym: catalog.Symbol) -> bool:
    """Stocks have a corporate calendar; indices, FX and metals don't."""
    if sym.ticker is None or sym.market not in ("bist", "nasdaq") or sym.ticker.startswith("^"):
        return False
    return not (sym.market == "bist" and sym.symbol.startswith("X"))  # BIST indices: XU100, XBANK...


def symbol_calendar(symbol: str) -> list[dict]:
    sym = catalog.get(symbol)
    if not is_company(sym):
        return []

    def fetch():
        cal = yf.Ticker(sym.ticker).calendar or {}
        ev = []
        for d in cal.get("Earnings Date") or []:
            est = cal.get("Earnings Average")
            ev.append({"date": _to_date(d), "type": "earnings", "symbol": sym.symbol,
                       "title": f"{sym.symbol} bilanço", "detail": f"Beklenen HBK: {est:.2f}" if est else ""})
        if cal.get("Ex-Dividend Date"):
            ev.append({"date": _to_date(cal["Ex-Dividend Date"]), "type": "dividend", "symbol": sym.symbol,
                       "title": f"{sym.symbol} temettü (hak kullanım)", "detail": ""})
        return ev

    return _cached(("cal", sym.symbol), CAL_TTL, fetch) or []


def calendar(symbols: list[str], events: list[dict], days_back: int = 7, days_ahead: int = 120) -> list[dict]:
    lo = (date.today() - timedelta(days=days_back)).isoformat()
    hi = (date.today() + timedelta(days=days_ahead)).isoformat()
    out = []
    for evs in _pool.map(symbol_calendar, symbols):
        out += [e for e in evs if e["date"] and lo <= e["date"] <= hi]
    for e in events:
        if lo <= e["date"] <= hi:
            out.append({"id": e["id"], "date": e["date"], "type": "manual", "symbol": None,
                        "title": e["title"], "detail": e["note"]})
    out.sort(key=lambda e: e["date"])
    return out
