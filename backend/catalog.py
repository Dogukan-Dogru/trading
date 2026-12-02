"""Symbol catalog: internal symbol -> data source ticker and metadata.

Markets: "bist", "nasdaq", "fx", "metal". Derived symbols have no ticker;
they are computed from other series (see data.DERIVED).
"""

from dataclasses import dataclass, asdict


@dataclass(frozen=True)
class Symbol:
    symbol: str          # internal id used by the API/UI
    name: str
    market: str
    ticker: str | None   # Yahoo Finance ticker; None for derived series
    currency: str
    precision: int = 2

    def to_dict(self) -> dict:
        d = asdict(self)
        d["derived"] = self.ticker is None
        return d


def _bist(code: str, name: str) -> Symbol:
    return Symbol(code, name, "bist", f"{code}.IS", "TRY")


def _us(code: str, name: str, ticker: str | None = None) -> Symbol:
    return Symbol(code, name, "nasdaq", ticker or code, "USD")


SYMBOLS: list[Symbol] = [
    # --- BIST indices ---
    Symbol("XU100", "BIST 100", "bist", "XU100.IS", "TRY"),
    Symbol("XU030", "BIST 30", "bist", "XU030.IS", "TRY"),
    Symbol("XBANK", "BIST Banka", "bist", "XBANK.IS", "TRY"),
    Symbol("XUSIN", "BIST Sınai", "bist", "XUSIN.IS", "TRY"),
    # --- BIST stocks ---
    _bist("THYAO", "Türk Hava Yolları"),
    _bist("ASELS", "Aselsan"),
    _bist("GARAN", "Garanti BBVA"),
    _bist("AKBNK", "Akbank"),
    _bist("ISCTR", "İş Bankası C"),
    _bist("YKBNK", "Yapı Kredi"),
    _bist("BIMAS", "BİM Mağazalar"),
    _bist("KCHOL", "Koç Holding"),
    _bist("SAHOL", "Sabancı Holding"),
    _bist("SISE", "Şişecam"),
    _bist("TUPRS", "Tüpraş"),
    _bist("EREGL", "Ereğli Demir Çelik"),
    _bist("FROTO", "Ford Otosan"),
    _bist("TCELL", "Turkcell"),
    _bist("PGSUS", "Pegasus"),
    # --- US ---
    _us("IXIC", "NASDAQ Composite", "^IXIC"),
    _us("NDX", "NASDAQ 100", "^NDX"),
    _us("QQQ", "Invesco QQQ"),
    _us("SPY", "SPDR S&P 500"),
    _us("AAPL", "Apple"),
    _us("MSFT", "Microsoft"),
    _us("NVDA", "NVIDIA"),
    _us("GOOGL", "Alphabet A"),
    _us("AMZN", "Amazon"),
    _us("META", "Meta Platforms"),
    _us("TSLA", "Tesla"),
    _us("AMD", "AMD"),
    # --- FX ---
    Symbol("USDTRY", "Dolar / TL", "fx", "USDTRY=X", "TRY", 4),
    Symbol("EURTRY", "Euro / TL", "fx", "EURTRY=X", "TRY", 4),
    Symbol("GBPTRY", "Sterlin / TL", "fx", "GBPTRY=X", "TRY", 4),
    Symbol("EURUSD", "Euro / Dolar", "fx", "EURUSD=X", "USD", 5),
    # --- Metals (Yahoo has no free spot feed; COMEX front-month futures) ---
    Symbol("XAUUSD", "Ons Altın (vadeli)", "metal", "GC=F", "USD"),
    Symbol("XAGUSD", "Ons Gümüş (vadeli)", "metal", "SI=F", "USD", 3),
    Symbol("XPTUSD", "Platin (vadeli)", "metal", "PL=F", "USD"),
    # --- Derived ---
    Symbol("GRAMALTIN", "Gram Altın (TL)", "metal", None, "TRY"),
    Symbol("GRAMGUMUS", "Gram Gümüş (TL)", "metal", None, "TRY", 3),
]

BY_SYMBOL: dict[str, Symbol] = {s.symbol: s for s in SYMBOLS}

DEFAULT_WATCHLIST = [
    "XU100", "THYAO", "ASELS", "GARAN",
    "IXIC", "QQQ", "AAPL", "NVDA",
    "USDTRY", "EURTRY", "EURUSD",
    "XAUUSD", "GRAMALTIN", "XAGUSD",
]


# Every other BIST / NASDAQ stock, filled in by universe.load() from the SQLite cache.
EXTRA: dict[str, Symbol] = {}


def set_extra(symbols: list[Symbol]) -> None:
    global EXTRA
    EXTRA = {s.symbol: s for s in symbols if s.symbol not in BY_SYMBOL}


def all_symbols() -> list[Symbol]:
    """The curated list first, then the extended universe sorted by code."""
    return SYMBOLS + sorted(EXTRA.values(), key=lambda s: s.symbol)


def get(symbol: str) -> Symbol:
    key = symbol.upper()
    sym = BY_SYMBOL.get(key) or EXTRA.get(key)
    if sym is None:
        raise KeyError(f"Unknown symbol: {symbol}")
    return sym
