"""SQLite storage for OHLCV candles, series metadata and the watchlist.

All candle timestamps are UTC epoch seconds. Daily-and-above bars are stored
at 00:00 UTC of their trading date.
"""

import json
import sqlite3
import threading
import time
from pathlib import Path

DB_PATH = Path(__file__).resolve().parent.parent / "data" / "market.db"

_local = threading.local()
_write_lock = threading.Lock()

SCHEMA = """
CREATE TABLE IF NOT EXISTS universe (
    symbol   TEXT PRIMARY KEY,
    name     TEXT NOT NULL,
    market   TEXT NOT NULL,
    ticker   TEXT NOT NULL,
    currency TEXT NOT NULL,
    updated  REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS candles (
    symbol   TEXT    NOT NULL,
    interval TEXT    NOT NULL,
    ts       INTEGER NOT NULL,
    open     REAL, high REAL, low REAL, close REAL, volume REAL,
    PRIMARY KEY (symbol, interval, ts)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS series_meta (
    symbol     TEXT NOT NULL,
    interval   TEXT NOT NULL,
    last_fetch REAL NOT NULL,
    PRIMARY KEY (symbol, interval)
);

CREATE TABLE IF NOT EXISTS watchlist (
    symbol   TEXT PRIMARY KEY,
    position INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS drawings (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    symbol  TEXT NOT NULL,
    unit    TEXT NOT NULL,
    data    TEXT NOT NULL,
    created REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS drawings_symbol ON drawings(symbol, unit);

CREATE TABLE IF NOT EXISTS positions (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    symbol  TEXT NOT NULL,
    qty     REAL NOT NULL,
    cost    REAL NOT NULL,          -- unit cost in the symbol's native currency
    date    TEXT NOT NULL,          -- purchase date, YYYY-MM-DD
    note    TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS events (
    id    INTEGER PRIMARY KEY AUTOINCREMENT,
    date  TEXT NOT NULL,            -- YYYY-MM-DD
    title TEXT NOT NULL,
    note  TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS alerts (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    symbol       TEXT NOT NULL,
    kind         TEXT NOT NULL,
    params       TEXT NOT NULL,
    note         TEXT NOT NULL DEFAULT '',
    active       INTEGER NOT NULL DEFAULT 1,
    created      REAL NOT NULL,
    triggered_at REAL,
    last_state   INTEGER,
    last_value   REAL
);
"""


def conn() -> sqlite3.Connection:
    c = getattr(_local, "conn", None)
    if c is None:
        DB_PATH.parent.mkdir(parents=True, exist_ok=True)
        c = sqlite3.connect(DB_PATH, timeout=30)
        c.execute("PRAGMA journal_mode=WAL")
        c.execute("PRAGMA synchronous=NORMAL")
        _local.conn = c
    return c


def init(default_watchlist: list[str]) -> None:
    c = conn()
    with _write_lock:
        c.executescript(SCHEMA)
        if c.execute("SELECT COUNT(*) FROM watchlist").fetchone()[0] == 0:
            c.executemany(
                "INSERT INTO watchlist(symbol, position) VALUES (?, ?)",
                [(s, i) for i, s in enumerate(default_watchlist)],
            )
        c.commit()


# --- extended symbol universe ----------------------------------------------

def replace_universe(rows: list[tuple]) -> None:
    now = time.time()
    c = conn()
    with _write_lock:
        c.execute("DELETE FROM universe")
        c.executemany("INSERT INTO universe(symbol, name, market, ticker, currency, updated) VALUES (?,?,?,?,?,?)",
                      [(*r, now) for r in rows])
        c.commit()


def get_universe() -> list[tuple]:
    return conn().execute("SELECT symbol, name, market, ticker, currency FROM universe").fetchall()


def universe_updated() -> float | None:
    return conn().execute("SELECT MIN(updated) FROM universe").fetchone()[0]


# --- candles ---------------------------------------------------------------

def upsert_candles(symbol: str, interval: str, rows: list[tuple]) -> None:
    """rows: (ts, open, high, low, close, volume)"""
    if not rows:
        return
    c = conn()
    with _write_lock:
        c.executemany(
            "INSERT OR REPLACE INTO candles(symbol, interval, ts, open, high, low, close, volume) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            [(symbol, interval, *r) for r in rows],
        )
        c.commit()


def get_candles(symbol: str, interval: str, since: int | None = None) -> list[tuple]:
    q = "SELECT ts, open, high, low, close, volume FROM candles WHERE symbol=? AND interval=?"
    args: list = [symbol, interval]
    if since is not None:
        q += " AND ts >= ?"
        args.append(since)
    q += " ORDER BY ts"
    return conn().execute(q, args).fetchall()


def last_candles(symbol: str, interval: str, n: int) -> list[tuple]:
    rows = conn().execute(
        "SELECT ts, open, high, low, close, volume FROM candles "
        "WHERE symbol=? AND interval=? ORDER BY ts DESC LIMIT ?",
        (symbol, interval, n),
    ).fetchall()
    rows.reverse()
    return rows


# --- series metadata -------------------------------------------------------

def get_last_fetch(symbol: str, interval: str) -> float | None:
    r = conn().execute(
        "SELECT last_fetch FROM series_meta WHERE symbol=? AND interval=?", (symbol, interval)
    ).fetchone()
    return r[0] if r else None


def set_last_fetch(symbol: str, interval: str, t: float | None = None) -> None:
    c = conn()
    with _write_lock:
        c.execute(
            "INSERT OR REPLACE INTO series_meta(symbol, interval, last_fetch) VALUES (?, ?, ?)",
            (symbol, interval, t if t is not None else time.time()),
        )
        c.commit()


# --- watchlist -------------------------------------------------------------

def get_watchlist() -> list[str]:
    return [r[0] for r in conn().execute("SELECT symbol FROM watchlist ORDER BY position")]


def add_to_watchlist(symbol: str) -> None:
    c = conn()
    with _write_lock:
        pos = c.execute("SELECT COALESCE(MAX(position), -1) + 1 FROM watchlist").fetchone()[0]
        c.execute("INSERT OR IGNORE INTO watchlist(symbol, position) VALUES (?, ?)", (symbol, pos))
        c.commit()


def remove_from_watchlist(symbol: str) -> None:
    c = conn()
    with _write_lock:
        c.execute("DELETE FROM watchlist WHERE symbol=?", (symbol,))
        c.commit()


# --- settings (JSON values) ------------------------------------------------

def get_setting(key: str, default=None):
    r = conn().execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
    return json.loads(r[0]) if r else default


def set_setting(key: str, value) -> None:
    c = conn()
    with _write_lock:
        c.execute("INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)", (key, json.dumps(value)))
        c.commit()


# --- drawings --------------------------------------------------------------

def _drawing(r) -> dict:
    return {"id": r[0], "symbol": r[1], "unit": r[2], **json.loads(r[3])}


def get_drawings(symbol: str, unit: str) -> list[dict]:
    rows = conn().execute(
        "SELECT id, symbol, unit, data FROM drawings WHERE symbol=? AND unit=? ORDER BY id",
        (symbol, unit),
    ).fetchall()
    return [_drawing(r) for r in rows]


def add_drawing(symbol: str, unit: str, data: dict) -> dict:
    c = conn()
    with _write_lock:
        cur = c.execute(
            "INSERT INTO drawings(symbol, unit, data, created) VALUES (?, ?, ?, ?)",
            (symbol, unit, json.dumps(data), time.time()),
        )
        c.commit()
    return {"id": cur.lastrowid, "symbol": symbol, "unit": unit, **data}


def update_drawing(drawing_id: int, data: dict) -> bool:
    c = conn()
    with _write_lock:
        n = c.execute("UPDATE drawings SET data=? WHERE id=?", (json.dumps(data), drawing_id)).rowcount
        c.commit()
    return n > 0


def delete_drawings(symbol: str | None = None, unit: str | None = None, drawing_id: int | None = None) -> int:
    c = conn()
    with _write_lock:
        if drawing_id is not None:
            n = c.execute("DELETE FROM drawings WHERE id=?", (drawing_id,)).rowcount
        else:
            n = c.execute("DELETE FROM drawings WHERE symbol=? AND unit=?", (symbol, unit)).rowcount
        c.commit()
    return n


# --- alerts ----------------------------------------------------------------

ALERT_COLS = ["id", "symbol", "kind", "params", "note", "active", "created",
              "triggered_at", "last_state", "last_value"]


def _alert(r) -> dict:
    a = dict(zip(ALERT_COLS, r))
    a["params"] = json.loads(a["params"])
    a["active"] = bool(a["active"])
    return a


def get_alerts(active_only: bool = False) -> list[dict]:
    q = f"SELECT {', '.join(ALERT_COLS)} FROM alerts"
    if active_only:
        q += " WHERE active=1"
    return [_alert(r) for r in conn().execute(q + " ORDER BY id DESC")]


def get_alert(alert_id: int) -> dict | None:
    r = conn().execute(f"SELECT {', '.join(ALERT_COLS)} FROM alerts WHERE id=?", (alert_id,)).fetchone()
    return _alert(r) if r else None


def add_alert(symbol: str, kind: str, params: dict, note: str) -> int:
    c = conn()
    with _write_lock:
        cur = c.execute(
            "INSERT INTO alerts(symbol, kind, params, note, created) VALUES (?, ?, ?, ?, ?)",
            (symbol, kind, json.dumps(params), note, time.time()),
        )
        c.commit()
    return cur.lastrowid


def update_alert(alert_id: int, **fields) -> None:
    if not fields:
        return
    if "params" in fields:
        fields["params"] = json.dumps(fields["params"])
    sets = ", ".join(f"{k}=?" for k in fields)
    c = conn()
    with _write_lock:
        c.execute(f"UPDATE alerts SET {sets} WHERE id=?", (*fields.values(), alert_id))
        c.commit()


def delete_alert(alert_id: int) -> None:
    c = conn()
    with _write_lock:
        c.execute("DELETE FROM alerts WHERE id=?", (alert_id,))
        c.commit()


# --- portfolio positions ---------------------------------------------------

POS_COLS = ["id", "symbol", "qty", "cost", "date", "note"]


def get_positions() -> list[dict]:
    return [dict(zip(POS_COLS, r)) for r in
            conn().execute(f"SELECT {', '.join(POS_COLS)} FROM positions ORDER BY symbol, date")]


def add_position(symbol: str, qty: float, cost: float, date: str, note: str) -> int:
    c = conn()
    with _write_lock:
        cur = c.execute("INSERT INTO positions(symbol, qty, cost, date, note) VALUES (?, ?, ?, ?, ?)",
                        (symbol, qty, cost, date, note))
        c.commit()
    return cur.lastrowid


def update_position(pid: int, symbol: str, qty: float, cost: float, date: str, note: str) -> bool:
    c = conn()
    with _write_lock:
        n = c.execute("UPDATE positions SET symbol=?, qty=?, cost=?, date=?, note=? WHERE id=?",
                      (symbol, qty, cost, date, note, pid)).rowcount
        c.commit()
    return n > 0


def delete_position(pid: int) -> None:
    c = conn()
    with _write_lock:
        c.execute("DELETE FROM positions WHERE id=?", (pid,))
        c.commit()


# --- manual calendar events --------------------------------------------------

def get_events() -> list[dict]:
    return [dict(zip(["id", "date", "title", "note"], r)) for r in
            conn().execute("SELECT id, date, title, note FROM events ORDER BY date")]


def add_event(date: str, title: str, note: str) -> int:
    c = conn()
    with _write_lock:
        cur = c.execute("INSERT INTO events(date, title, note) VALUES (?, ?, ?)", (date, title, note))
        c.commit()
    return cur.lastrowid


def delete_event(eid: int) -> None:
    c = conn()
    with _write_lock:
        c.execute("DELETE FROM events WHERE id=?", (eid,))
        c.commit()
