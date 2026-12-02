"""Shared market-data cache: candles, last-fetch times and the full symbol list.

Two backends with the same functions:

* **sqlite** (default): `data/market.db` through db.py. Needs a writable disk.
* **supabase**: the tables in `supabase/cache.sql`, reached with the secret key (the
  browser roles have no access). Used on Vercel, whose disk is read-only and wiped
  between requests. Picked with CACHE_BACKEND=supabase, or automatically when the
  VERCEL environment variable is set.
"""

import os
import threading
import time

from . import db

CHUNK = 1000  # rows per upsert request


def backend() -> str:
    b = os.environ.get("CACHE_BACKEND", "").strip().lower()
    if b in ("sqlite", "supabase"):
        return b
    return "supabase" if os.environ.get("VERCEL") else "sqlite"


def serverless() -> bool:
    """Running on Vercel: no background tasks, no WebSocket, no writable disk."""
    return bool(os.environ.get("VERCEL"))


_rest = None
_rest_lock = threading.Lock()


def _r():
    global _rest
    with _rest_lock:
        if _rest is None:
            from .store import _Rest  # local import: store -> db only, no cycle
            _rest = _Rest(None)
        return _rest


def _sb() -> bool:
    return backend() == "supabase"


# --- candles ---------------------------------------------------------------

def get_candles(symbol: str, interval: str, tail: int | None = None) -> list[tuple]:
    """Bars oldest first; `tail` = only the newest N."""
    if not _sb():
        return db.last_candles(symbol, interval, tail) if tail else db.get_candles(symbol, interval)
    rows = _r().req("POST", "rpc/cache_candles",
                    json={"p_symbol": symbol, "p_interval": interval, "p_limit": tail}) or []
    return [tuple(r) for r in rows]


def upsert_candles(symbol: str, interval: str, rows: list[tuple]) -> None:
    if not rows:
        return
    if not _sb():
        return db.upsert_candles(symbol, interval, rows)
    body = [{"symbol": symbol, "interval": interval, "ts": r[0], "open": r[1], "high": r[2],
             "low": r[3], "close": r[4], "volume": r[5]} for r in rows]
    for i in range(0, len(body), CHUNK):
        _r().req("POST", "candles", params={"on_conflict": "symbol,interval,ts"}, json=body[i:i + CHUNK],
                 prefer="resolution=merge-duplicates,return=minimal")


# Fetch times are read before every series access; on Supabase each read is a network
# round trip, so they are remembered briefly in this process (and primed in bulk).
MEMO_TTL = 20
_memo: dict[tuple[str, str], tuple[float, float | None]] = {}


def _quote(v: str) -> str:
    return '"' + v.replace('"', '') + '"'


def prime_last_fetch(symbols: list[str], interval: str) -> None:
    """Load the fetch times of many series in one request (supabase backend only)."""
    if not _sb() or not symbols:
        return
    rows = _r().get("series_meta", select="symbol,last_fetch", interval=f"eq.{interval}",
                    symbol="in.(" + ",".join(_quote(s) for s in symbols) + ")")
    found = {x["symbol"]: x["last_fetch"] for x in rows}
    now = time.monotonic()
    for s in symbols:
        _memo[(s, interval)] = (now, found.get(s))


def get_last_fetch(symbol: str, interval: str) -> float | None:
    if not _sb():
        return db.get_last_fetch(symbol, interval)
    hit = _memo.get((symbol, interval))
    if hit and time.monotonic() - hit[0] < MEMO_TTL:
        return hit[1]
    rows = _r().get("series_meta", select="last_fetch", symbol=f"eq.{symbol}", interval=f"eq.{interval}")
    value = rows[0]["last_fetch"] if rows else None
    _memo[(symbol, interval)] = (time.monotonic(), value)
    return value


def set_last_fetch(symbol: str, interval: str, t: float | None = None) -> None:
    if not _sb():
        return db.set_last_fetch(symbol, interval, t)
    t = t if t is not None else time.time()
    _memo[(symbol, interval)] = (time.monotonic(), t)
    _r().req("POST", "series_meta", params={"on_conflict": "symbol,interval"},
             json={"symbol": symbol, "interval": interval, "last_fetch": t},
             prefer="resolution=merge-duplicates,return=minimal")


# --- symbol universe -------------------------------------------------------

def replace_universe(rows: list[tuple]) -> None:
    if not _sb():
        return db.replace_universe(rows)
    now = time.time()
    body = [{"symbol": s, "name": n, "market": m, "ticker": t, "currency": c, "updated": now}
            for s, n, m, t, c in rows]
    for i in range(0, len(body), CHUNK):
        _r().req("POST", "symbol_universe", params={"on_conflict": "symbol"}, json=body[i:i + CHUNK],
                 prefer="resolution=merge-duplicates,return=minimal")
    # Codes that left the exchange were not touched above.
    _r().req("DELETE", "symbol_universe", params={"updated": f"lt.{now}"}, prefer="return=minimal")


def get_universe() -> list[tuple]:
    if not _sb():
        return db.get_universe()
    return [tuple(r) for r in (_r().req("POST", "rpc/cache_universe", json={}) or [])]


def universe_updated() -> float | None:
    if not _sb():
        return db.universe_updated()
    rows = _r().get("symbol_universe", select="updated", order="updated.asc", limit="1")
    return rows[0]["updated"] if rows else None
