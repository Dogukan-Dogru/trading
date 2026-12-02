"""Health of the upstream data source (Yahoo Finance via yfinance).

Every upstream call reports its outcome here. A failure is classified so the browser
can say *why* prices stopped (rate limit, blocked, unreachable) instead of just showing
stale numbers. A symbol that simply has no data (delisted, wrong code) is not a source
failure and leaves the state alone.
"""

import os
import threading
import time

import yfinance as yf
from yfinance.exceptions import (YFInvalidPeriodError, YFPricesMissingError, YFRateLimitError,
                                 YFTickerMissingError, YFTzMissingError)

# Make yfinance raise instead of silently returning an empty frame, so a block or a
# network failure can be told apart from "this symbol has no bars".
yf.config.debug.hide_exceptions = False

# Vercel's disk is read-only except /tmp; yfinance keeps a timezone/cookie cache on disk.
if os.environ.get("VERCEL"):
    yf.set_tz_cache_location("/tmp/yf-cache")

SYMBOL_ERRORS = (YFPricesMissingError, YFTickerMissingError, YFTzMissingError, YFInvalidPeriodError)
# Kinds shown at once; the others wait for a second failure in a row (one blip is noise).
IMMEDIATE = {"rate_limit", "blocked", "down"}

_lock = threading.Lock()
_state = {"kind": None, "detail": None, "since": None, "fails": 0, "last_ok": None}


def classify(e: Exception) -> str | None:
    """Return a failure kind, or None when the error is about one symbol only."""
    name = type(e).__name__.lower()
    msg = str(e).lower()
    if isinstance(e, YFRateLimitError) or "too many requests" in msg or "429" in msg:
        return "rate_limit"
    if isinstance(e, SYMBOL_ERRORS):
        return None
    if "currently down" in msg:
        return "down"
    if ("json" in name or "decode" in name or "unauthorized" in msg or "forbidden" in msg
            or "401" in msg or "403" in msg or "crumb" in msg or "blocked" in msg):
        return "blocked"
    if any(k in name for k in ("timeout", "connection", "requestserror", "curl", "ssl", "socket")) or any(
            k in msg for k in ("timed out", "resolve", "connection", "network is unreachable")):
        return "network"
    if isinstance(e, (ValueError, KeyError)):  # bad code / odd payload for one ticker
        return None
    return "error"


def ok() -> None:
    with _lock:
        _state.update(kind=None, detail=None, since=None, fails=0, last_ok=time.time())


def fail(e: Exception) -> str | None:
    """Record a failed upstream call. Returns its kind (None = symbol-level, ignored)."""
    kind = classify(e)
    if kind is None:
        return None
    with _lock:
        if _state["kind"] != kind:
            _state["since"] = time.time()
        _state.update(kind=kind, detail=str(e)[:200], fails=_state["fails"] + 1)
    return kind


def health() -> dict:
    with _lock:
        s = dict(_state)
    failing = s["kind"] is not None and (s["kind"] in IMMEDIATE or s["fails"] >= 2)
    return {"ok": not failing, "kind": s["kind"] if failing else None,
            "since": s["since"] if failing else None, "last_ok": s["last_ok"],
            "detail": s["detail"] if failing else None}
