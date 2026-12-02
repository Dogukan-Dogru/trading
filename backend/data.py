"""Data layer: fetch from Yahoo Finance, cache in SQLite, derive series.

The UI never triggers more upstream calls than the per-interval TTL allows;
everything is served from the local database.
"""

import logging
import threading
import time
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor

import pandas as pd
import yfinance as yf

from . import cache, catalog, market, source

log = logging.getLogger("data")

TROY_OUNCE_G = 31.1035

# Raw intervals fetched from Yahoo.  full = first backfill, inc = refresh window.
RAW_INTERVALS = {
    "1m":  {"src": "1m",  "full": "7d",   "inc": "1d",  "ttl": 60},
    "5m":  {"src": "5m",  "full": "60d",  "inc": "2d",  "ttl": 120},
    "15m": {"src": "15m", "full": "60d",  "inc": "5d",  "ttl": 300},
    "1h":  {"src": "60m", "full": "730d", "inc": "1mo", "ttl": 600},
    "1d":  {"src": "1d",  "full": "10y",  "inc": "5d",  "ttl": 600},
}
# Intervals built by resampling a raw one.
RESAMPLED = {
    "4h":  ("1h", "4h"),
    "1w":  ("1d", "W-MON"),
    "1mo": ("1d", "MS"),
}
INTERVALS = ["1m", "5m", "15m", "1h", "4h", "1d", "1w", "1mo"]
DAILY_PLUS = {"1d", "1w", "1mo"}

# Derived symbol -> (metal symbol, fx symbol, factor)
DERIVED = {
    "GRAMALTIN": ("XAUUSD", "USDTRY", 1 / TROY_OUNCE_G),
    "GRAMGUMUS": ("XAGUSD", "USDTRY", 1 / TROY_OUNCE_G),
}

_locks: dict[tuple, threading.Lock] = defaultdict(threading.Lock)
_locks_guard = threading.Lock()

COLS = ["ts", "open", "high", "low", "close", "volume"]


def _lock(key: tuple) -> threading.Lock:
    with _locks_guard:
        return _locks[key]


# --- upstream --------------------------------------------------------------

def _fetch_yahoo(ticker: str, interval: str, period: str) -> list[tuple]:
    cfg = RAW_INTERVALS[interval]
    df = yf.Ticker(ticker).history(period=period, interval=cfg["src"], auto_adjust=True)
    if df is None or df.empty:
        return []
    df = df.dropna(subset=["Close"])
    rows = []
    for idx, r in df.iterrows():
        if interval in DAILY_PLUS:
            # Trading date in the exchange's own timezone -> 00:00 UTC.
            ts = int(pd.Timestamp(idx.date(), tz="UTC").timestamp())
        else:
            ts = int(idx.tz_convert("UTC").timestamp())
        rows.append((ts, float(r["Open"]), float(r["High"]), float(r["Low"]),
                     float(r["Close"]), float(r.get("Volume", 0) or 0)))
    return rows


def ensure_series(symbol: str, interval: str, max_age: float | None = None) -> None:
    """Make sure a raw series is in the DB and fresh enough. Never raises."""
    sym = catalog.get(symbol)
    if sym.ticker is None:
        return
    cfg = RAW_INTERVALS[interval]
    with _lock((symbol, interval)):
        last = cache.get_last_fetch(symbol, interval)
        now = time.time()
        if last is None:
            period = cfg["full"]
        else:
            age = now - last
            ttl = max_age if max_age is not None else cfg["ttl"]
            open_ = market.is_open(sym.market)
            # Closed market: catch up at most every 6h (e.g. after a weekend).
            if (open_ and age < ttl) or (not open_ and age < 6 * 3600):
                return
            period = cfg["inc"]
        try:
            rows = _fetch_yahoo(sym.ticker, interval, period)
            source.ok()
        except Exception as e:  # network, rate limit, block, or no data for this symbol
            kind = source.fail(e)
            if kind:  # the source itself failed: keep the old bars, retry next cycle
                log.warning("fetch %s %s failed (%s): %s", symbol, interval, kind, e)
                return
            source.ok()  # Yahoo answered; this symbol just has no bars in the window
            rows = []
        cache.upsert_candles(symbol, interval, rows)
        cache.set_last_fetch(symbol, interval, now)
        log.info("fetched %s %s %s: %d bars", symbol, interval, period, len(rows))


# --- assembling series -----------------------------------------------------

def _frame(rows: list[tuple]) -> pd.DataFrame:
    return pd.DataFrame(rows, columns=COLS)


def _raw_frame(symbol: str, interval: str, tail: int | None = None) -> pd.DataFrame:
    """`tail` = only the newest N bars (quotes don't need the whole history)."""
    if symbol in DERIVED:
        return _derived_frame(symbol, interval, tail)
    ensure_series(symbol, interval)
    return _frame(cache.get_candles(symbol, interval, tail))


def _derived_frame(symbol: str, interval: str, tail: int | None = None) -> pd.DataFrame:
    metal, fx, factor = DERIVED[symbol]
    a = _raw_frame(metal, interval, tail)
    b = _raw_frame(fx, interval, tail + 5 if tail else None)  # a little extra so every metal bar has an FX bar
    if a.empty or b.empty:
        return _frame([])
    # Align each metal bar with the latest FX bar at or before it.
    m = pd.merge_asof(a.sort_values("ts"), b.sort_values("ts"), on="ts",
                      suffixes=("", "_fx"), direction="backward").dropna()
    out = pd.DataFrame({"ts": m["ts"]})
    for c in ("open", "high", "low", "close"):
        out[c] = m[c] * m[f"{c}_fx"] * factor
    out["high"] = out[["open", "high", "low", "close"]].max(axis=1)
    out["low"] = out[["open", "high", "low", "close"]].min(axis=1)
    out["volume"] = 0.0
    return out


def _resample(df: pd.DataFrame, rule: str) -> pd.DataFrame:
    if df.empty:
        return df
    s = df.set_index(pd.to_datetime(df["ts"], unit="s", utc=True))
    kw = {"label": "left", "closed": "left"}
    if rule == "4h":
        kw["origin"] = "epoch"
    r = s.resample(rule, **kw).agg(
        {"open": "first", "high": "max", "low": "min", "close": "last", "volume": "sum"}
    ).dropna(subset=["close"])
    r["ts"] = ((r.index - pd.Timestamp(0, tz="UTC")) // pd.Timedelta(seconds=1)).astype(int)
    return r.reset_index(drop=True)[COLS]


# (native currency, target unit) -> (converter symbol, operation)
#   XAU for TRY assets means grams of gold, for USD assets troy ounces.
CONVERSIONS = {
    ("TRY", "USD"): ("USDTRY", "div"),
    ("TRY", "XAU"): ("GRAMALTIN", "div"),
    ("USD", "TRY"): ("USDTRY", "mul"),
    ("USD", "XAU"): ("XAUUSD", "div"),
}
UNIT_LABELS = {"TRY": "TL", "USD": "USD", "XAU": "Altın"}


def units_for(sym: catalog.Symbol) -> list[str]:
    """Units a symbol can be shown in; the first one is its native currency."""
    if sym.symbol in ("USDTRY", "GRAMALTIN", "XAUUSD"):
        return [sym.currency]
    return [sym.currency] + [u for (c, u) in CONVERSIONS if c == sym.currency]


def _convert(df: pd.DataFrame, sym: catalog.Symbol, unit: str, interval: str) -> pd.DataFrame:
    if unit == sym.currency or df.empty:
        return df
    key = (sym.currency, unit)
    if key not in CONVERSIONS:
        raise ValueError(f"{sym.symbol} cannot be shown in {unit}")
    conv_sym, op = CONVERSIONS[key]
    conv = _raw_frame(conv_sym, interval)
    if conv.empty:
        return df.iloc[0:0]
    m = pd.merge_asof(df.sort_values("ts"), conv[["ts", "close"]].rename(columns={"close": "k"}),
                      on="ts", direction="backward")
    # Bars older than the converter's history get the first available rate.
    m["k"] = m["k"].bfill()
    m = m.dropna(subset=["k"])
    out = m[COLS].copy()
    for c in ("open", "high", "low", "close"):
        out[c] = m[c] / m["k"] if op == "div" else m[c] * m["k"]
    return out


def candles_frame(symbol: str, interval: str, unit: str | None = None) -> pd.DataFrame:
    sym = catalog.get(symbol)
    unit = unit or sym.currency
    if interval in RESAMPLED:
        base, rule = RESAMPLED[interval]
        return _resample(_convert(_raw_frame(sym.symbol, base), sym, unit, base), rule)
    if interval not in RAW_INTERVALS:
        raise ValueError(f"Unknown interval: {interval}")
    return _convert(_raw_frame(sym.symbol, interval), sym, unit, interval)


def candles(symbol: str, interval: str, unit: str | None = None) -> list[dict]:
    df = candles_frame(symbol, interval, unit)
    return [
        {"time": int(r.ts), "open": r.open, "high": r.high, "low": r.low,
         "close": r.close, "volume": r.volume}
        for r in df.itertuples(index=False)
    ]


# --- quotes / watchlist ----------------------------------------------------

def quote(symbol: str, spark_n: int = 30) -> dict:
    sym = catalog.get(symbol)
    df = _raw_frame(sym.symbol, "1d", tail=spark_n + 1)
    q = sym.to_dict()
    q.update({"last": None, "change": None, "change_pct": None,
              "high": None, "low": None, "spark": [], "time": None})
    if df.empty:
        return q
    last = df.iloc[-1]
    q.update({"last": last.close, "high": last.high, "low": last.low,
              "time": int(last.ts), "spark": df["close"].tail(spark_n).round(6).tolist()})
    if len(df) > 1:
        prev = df.iloc[-2].close
        q["change"] = last.close - prev
        q["change_pct"] = (last.close / prev - 1) * 100 if prev else None
    return q


def _components(symbols: list[str]) -> set[str]:
    out = set()
    for s in symbols:
        if s in DERIVED:
            out.update(DERIVED[s][:2])
        else:
            out.add(s)
    return out


_pool = ThreadPoolExecutor(max_workers=4, thread_name_prefix="fetch")


def refresh_daily(symbols: list[str], max_age: float = 55) -> None:
    """Refresh the daily bar (which carries the live delayed price) for symbols."""
    cache.prime_last_fetch(sorted(_components(symbols)), "1d")
    list(_pool.map(lambda s: ensure_series(s, "1d", max_age=max_age), _components(symbols)))


def _quote_or_none(s: str) -> dict | None:
    try:
        return quote(s)
    except KeyError:
        return None


def watchlist_snapshot(symbols: list[str]) -> list[dict]:
    """Quotes in list order; unknown codes are skipped. Parallel: on Supabase each is a round trip."""
    return [q for q in _pool.map(_quote_or_none, symbols) if q is not None]
