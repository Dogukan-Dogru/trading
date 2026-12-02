"""Portfolio valuation in TL and USD.

Each position (lot) stores quantity and unit cost in the symbol's native
currency plus the purchase date. The cost is converted at the USD/TRY rate of
that date, so P&L can be shown both in TL and in USD terms; for TL assets the
USD figure strips out the lira's depreciation.
"""

from datetime import date as Date, datetime, timezone

import pandas as pd

from . import catalog, data


def _fx_series() -> pd.DataFrame:
    return data.candles_frame("USDTRY", "1d")


def _fx_at(fx: pd.DataFrame, day: str) -> float | None:
    """USD/TRY close on or before the given date (falls back to the first rate)."""
    if fx.empty:
        return None
    ts = int(datetime.fromisoformat(day).replace(tzinfo=timezone.utc).timestamp())
    before = fx[fx["ts"] <= ts]
    row = before.iloc[-1] if len(before) else fx.iloc[0]
    return float(row["close"])


def _to(ccy: str, amount: float, fx: float, target: str) -> float:
    if ccy == target:
        return amount
    if ccy == "USD" and target == "TRY":
        return amount * fx
    if ccy == "TRY" and target == "USD":
        return amount / fx
    raise ValueError(f"unsupported currency {ccy}")


def validate(symbol: str, qty, cost, day: str | None, note: str) -> tuple:
    sym = catalog.get(symbol)
    qty, cost = float(qty), float(cost)
    if qty <= 0 or cost <= 0:
        raise ValueError("Adet ve maliyet sıfırdan büyük olmalı")
    day = day or Date.today().isoformat()
    d = Date.fromisoformat(day)
    if d > Date.today():
        raise ValueError("Alış tarihi gelecekte olamaz")
    return sym.symbol, qty, cost, d.isoformat(), (note or "").strip()[:200]


def summary(store) -> dict:
    positions = store.positions()
    fx_df = _fx_series()
    fx_now = float(fx_df.iloc[-1]["close"]) if not fx_df.empty else None
    lots, by_symbol = [], {}
    tot = {k: 0.0 for k in ("value_try", "value_usd", "cost_try", "cost_usd", "day_try", "day_usd")}

    for p in positions:
        sym = catalog.get(p["symbol"])
        q = data.quote(sym.symbol)
        fx_buy = _fx_at(fx_df, p["date"])
        lot = p | {"name": sym.name, "market": sym.market, "currency": sym.currency,
                   "precision": sym.precision, "last": q["last"], "change_pct": q["change_pct"]}
        if q["last"] is None or fx_now is None or fx_buy is None:
            lots.append(lot | {"error": "fiyat yok"})
            continue
        ccy = sym.currency
        value = p["qty"] * q["last"]
        cost = p["qty"] * p["cost"]
        day = p["qty"] * (q["change"] or 0)
        lot.update({
            "value": value, "cost_total": cost, "pnl": value - cost,
            "pnl_pct": (value / cost - 1) * 100,
            "value_try": _to(ccy, value, fx_now, "TRY"),
            "value_usd": _to(ccy, value, fx_now, "USD"),
            "cost_try": _to(ccy, cost, fx_buy, "TRY"),
            "cost_usd": _to(ccy, cost, fx_buy, "USD"),
            "day_try": _to(ccy, day, fx_now, "TRY"),
            "day_usd": _to(ccy, day, fx_now, "USD"),
            "fx_buy": fx_buy,
        })
        for cur in ("try", "usd"):
            lot[f"pnl_{cur}"] = lot[f"value_{cur}"] - lot[f"cost_{cur}"]
            lot[f"pnl_{cur}_pct"] = (lot[f"value_{cur}"] / lot[f"cost_{cur}"] - 1) * 100
        lots.append(lot)
        for k in tot:
            tot[k] += lot[k]

        # aggregate lots of the same symbol (weighted average cost)
        agg = by_symbol.setdefault(sym.symbol, {
            "symbol": sym.symbol, "name": sym.name, "market": sym.market, "currency": ccy,
            "precision": sym.precision, "last": q["last"], "change_pct": q["change_pct"],
            "qty": 0.0, "cost_total": 0.0, "value": 0.0,
            "value_try": 0.0, "value_usd": 0.0, "cost_try": 0.0, "cost_usd": 0.0, "day_try": 0.0, "day_usd": 0.0,
            "lots": 0,
        })
        agg["lots"] += 1
        for k in ("qty", "cost_total", "value", "value_try", "value_usd", "cost_try", "cost_usd", "day_try", "day_usd"):
            agg[k] += lot[k]

    holdings = []
    for agg in by_symbol.values():
        agg["avg_cost"] = agg["cost_total"] / agg["qty"]
        agg["pnl"] = agg["value"] - agg["cost_total"]
        agg["pnl_pct"] = (agg["value"] / agg["cost_total"] - 1) * 100
        for cur in ("try", "usd"):
            agg[f"pnl_{cur}"] = agg[f"value_{cur}"] - agg[f"cost_{cur}"]
            agg[f"pnl_{cur}_pct"] = (agg[f"value_{cur}"] / agg[f"cost_{cur}"] - 1) * 100
        agg["weight"] = agg["value_try"] / tot["value_try"] * 100 if tot["value_try"] else 0
        holdings.append(agg)
    holdings.sort(key=lambda h: -h["value_try"])

    alloc: dict[str, float] = {}
    for h in holdings:
        alloc[h["market"]] = alloc.get(h["market"], 0) + h["weight"]

    totals = tot | {"fx": fx_now}
    for cur in ("try", "usd"):
        c = tot[f"cost_{cur}"]
        totals[f"pnl_{cur}"] = tot[f"value_{cur}"] - c
        totals[f"pnl_{cur}_pct"] = (tot[f"value_{cur}"] / c - 1) * 100 if c else None
        prev = tot[f"value_{cur}"] - tot[f"day_{cur}"]
        totals[f"day_{cur}_pct"] = tot[f"day_{cur}"] / prev * 100 if prev else None

    return {"totals": totals, "holdings": holdings, "lots": lots, "allocation": alloc}

