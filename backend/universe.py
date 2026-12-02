"""Extended symbol universe: every BIST and NASDAQ stock, beside the curated catalog.

Fetched from Yahoo's screener, cached in SQLite (`universe` table) and refreshed
weekly in the background. The curated `catalog.SYMBOLS` always wins: its entries
keep their Turkish names, and a code it already has is never added twice.
"""

import logging
import time

import yfinance as yf

from . import cache, catalog, source

log = logging.getLogger("piyasa.universe")

MAX_AGE = 7 * 24 * 3600
PAGE = 250
# Yahoo exchange code -> (market, currency, suffix to strip from the ticker)
EXCHANGES = {
    "IST": ("bist", "TRY", ".IS"),
    "NMS": ("nasdaq", "USD", ""),   # Global Select
    "NGM": ("nasdaq", "USD", ""),   # Global Market
    "NCM": ("nasdaq", "USD", ""),   # Capital Market
}


def _fetch_exchange(exchange: str) -> list[tuple]:
    market, currency, suffix = EXCHANGES[exchange]
    rows, offset, total = [], 0, None
    query = yf.EquityQuery("eq", ["exchange", exchange])
    while total is None or offset < total:
        r = yf.screen(query, size=PAGE, offset=offset, sortField="ticker", sortAsc=True)
        quotes = r.get("quotes") or []
        total = r.get("total") or 0
        if not quotes:
            break
        for q in quotes:
            ticker = q.get("symbol") or ""
            if q.get("quoteType") != "EQUITY" or not ticker:
                continue
            code = ticker[: -len(suffix)] if suffix and ticker.endswith(suffix) else ticker
            if not code.replace(".", "").replace("-", "").isalnum():
                continue
            name = (q.get("longName") or q.get("shortName") or code).strip()
            rows.append((code.upper(), name, market, ticker, currency))
        offset += len(quotes)
    return rows


def refresh() -> int:
    """Download the full lists and replace the cached universe. Returns the row count."""
    rows: dict[str, tuple] = {}
    for ex in EXCHANGES:
        try:
            for row in _fetch_exchange(ex):
                rows.setdefault(row[0], row)
            source.ok()
        except Exception as e:  # one failing exchange shouldn't drop the rest
            source.fail(e)
            log.warning("universe fetch %s failed: %s", ex, e)
    if not rows:
        return 0
    cache.replace_universe(list(rows.values()))
    load()
    log.info("universe refreshed: %d symbols", len(rows))
    return len(rows)


def load() -> int:
    """Register the cached universe with the catalog."""
    extra = [catalog.Symbol(code, name, market, ticker, currency)
             for code, name, market, ticker, currency in cache.get_universe()]
    catalog.set_extra(extra)
    return len(extra)


def is_stale() -> bool:
    t = cache.universe_updated()
    return t is None or time.time() - t > MAX_AGE
