"""Alert engine: price crossings, daily % change, RSI levels, EMA crossings.

Crossing alerts fire only when the condition flips from false to true after
the alert was created. Threshold alerts fire as soon as the condition holds.
Every alert is one-shot: it deactivates after firing and can be re-armed.
"""

import logging
import time

from . import catalog, data, indicators, notifier
from .store import Admin

log = logging.getLogger("alerts")

# kind -> (label, crossing?, required params)
KINDS = {
    "price_cross_up":   ("Fiyat yukarı keser", True,  ["level"]),
    "price_cross_down": ("Fiyat aşağı keser",  True,  ["level"]),
    "change_above":     ("Günlük değişim ≥ %", False, ["pct"]),
    "change_below":     ("Günlük değişim ≤ %", False, ["pct"]),
    "rsi_below":        ("RSI altına düşer",   False, ["level", "period", "interval"]),
    "rsi_above":        ("RSI üstüne çıkar",   False, ["level", "period", "interval"]),
    "ema_cross_up":     ("Fiyat EMA'yı yukarı keser", True, ["period", "interval"]),
    "ema_cross_down":   ("Fiyat EMA'yı aşağı keser",  True, ["period", "interval"]),
}


def fmt(v: float, p: int = 2) -> str:
    s = f"{v:,.{p}f}"
    return s.replace(",", "§").replace(".", ",").replace("§", ".")


def validate(symbol: str, kind: str, params: dict) -> dict:
    sym = catalog.get(symbol)
    if kind not in KINDS:
        raise ValueError(f"Bilinmeyen alarm türü: {kind}")
    out = {}
    for p in KINDS[kind][2]:
        if p == "interval":
            iv = params.get("interval", "1d")
            if iv not in data.INTERVALS:
                raise ValueError(f"Geçersiz zaman dilimi: {iv}")
            out[p] = iv
        elif p == "period":
            out[p] = int(params.get("period", 14 if kind.startswith("rsi") else 200))
            if not 2 <= out[p] <= 500:
                raise ValueError("Periyot 2–500 arasında olmalı")
        else:
            if params.get(p) in (None, ""):
                raise ValueError(f"'{p}' değeri gerekli")
            out[p] = float(params[p])
    return out | {"_symbol": sym.symbol}


def evaluate(alert: dict) -> tuple[bool, float, str] | None:
    """Return (condition, observed value, description) or None if no data."""
    sym, kind, p = alert["symbol"], alert["kind"], alert["params"]
    prec = catalog.get(sym).precision
    if kind.startswith("price") or kind.startswith("change"):
        q = data.quote(sym)
        if q["last"] is None:
            return None
        if kind == "price_cross_up":
            return q["last"] >= p["level"], q["last"], f"Fiyat {fmt(p['level'], prec)} seviyesini yukarı kesti"
        if kind == "price_cross_down":
            return q["last"] <= p["level"], q["last"], f"Fiyat {fmt(p['level'], prec)} seviyesini aşağı kesti"
        if q["change_pct"] is None:
            return None
        if kind == "change_above":
            return q["change_pct"] >= p["pct"], q["change_pct"], f"Günlük değişim %{fmt(q['change_pct'])} (eşik %{fmt(p['pct'])})"
        return q["change_pct"] <= p["pct"], q["change_pct"], f"Günlük değişim %{fmt(q['change_pct'])} (eşik %{fmt(p['pct'])})"

    df = data.candles_frame(sym, p["interval"])
    if len(df) < p["period"] + 2:
        return None
    close = df["close"]
    if kind.startswith("rsi"):
        r = indicators.rsi(close, p["period"]).iloc[-1]
        if r != r:  # NaN
            return None
        cond = r <= p["level"] if kind == "rsi_below" else r >= p["level"]
        word = "altına düştü" if kind == "rsi_below" else "üstüne çıktı"
        return cond, float(r), f"RSI({p['period']}, {p['interval']}) {fmt(r, 1)} — {fmt(p['level'], 0)} {word}"
    e = indicators.ema(close, p["period"]).iloc[-1]
    if e != e:
        return None
    last = float(close.iloc[-1])
    cond = last > e if kind == "ema_cross_up" else last < e
    word = "yukarı" if kind == "ema_cross_up" else "aşağı"
    return cond, last, f"Fiyat EMA({p['period']}, {p['interval']}) {fmt(e, prec)} seviyesini {word} kesti"


def create(store, symbol: str, kind: str, params: dict, note: str = "") -> dict:
    clean = validate(symbol, kind, params)
    sym = clean.pop("_symbol")
    a = store.add_alert(sym, kind, clean, note.strip()[:200])
    # Record the starting state so crossing alerts don't fire immediately.
    try:
        res = evaluate(a)
        if res and KINDS[kind][1]:
            store.update_alert(a["id"], last_state=int(res[0]), last_value=res[1])
    except Exception:
        log.exception("initial evaluation failed for alert %s", a["id"])
    return store.alert(a["id"])


def rearm(store, alert_id: int) -> dict | None:
    a = store.alert(alert_id)
    if not a:
        return None
    store.update_alert(alert_id, active=True, triggered_at=None, last_state=None)
    try:
        res = evaluate(store.alert(alert_id))
        if res and KINDS[a["kind"]][1]:
            store.update_alert(alert_id, last_state=int(res[0]), last_value=res[1])
    except Exception:
        log.exception("evaluation failed for alert %s", alert_id)
    return store.alert(alert_id)


def message(alert: dict, desc: str, value: float) -> str:
    sym = catalog.get(alert["symbol"])
    q_last = data.quote(sym.symbol)["last"]
    lines = [f"🔔 {sym.symbol} — {sym.name}", desc]
    if q_last is not None:
        lines.append(f"Son fiyat: {fmt(q_last, sym.precision)} {sym.currency}")
    if alert["note"]:
        lines.append(f"Not: {alert['note']}")
    return "\n".join(lines)


class _UserSink:
    """The two Admin methods check_all needs, limited to one signed-in user's store."""

    def __init__(self, st):
        self.st = st

    def update_alert(self, aid, **f):
        self.st.update_alert(aid, **f)

    def telegram_chats(self) -> dict[str, str]:
        chat = self.st.get_setting("telegram_chat_id")
        return {self.st.user_id: str(chat)} if chat else {}


def check_user(st, active: list[dict]) -> list[dict]:
    """Evaluate one user's active alerts with their own store (RLS applies)."""
    return check_all(_UserSink(st), [a | {"user_id": st.user_id} for a in active])


def check_all(admin: Admin, active: list[dict]) -> list[dict]:
    """Evaluate active alerts of all users; returns the fired ones (with message, user_id)."""
    fired = []
    chats = None
    for a in active:
        try:
            res = evaluate(a)
        except Exception:
            log.exception("evaluate alert %s failed", a["id"])
            continue
        if res is None:
            continue
        cond, value, desc = res
        crossing = KINDS[a["kind"]][1]
        fire = cond and (not crossing or a["last_state"] == 0)
        if crossing and a["last_state"] is None:
            fire = False  # no baseline yet; establish it first
        if fire:
            text = message(a, desc, value)
            if chats is None:
                chats = admin.telegram_chats() if notifier.telegram_configured() else {}
            chat = chats.get(a["user_id"])
            ok, info = notifier.send_telegram(text, chat) if chat else (False, "telegram kapalı")
            now = time.time()
            admin.update_alert(a["id"], active=False, triggered_at=now, last_state=int(cond), last_value=value)
            log.info("alert %s fired (%s); telegram: %s", a["id"], desc, info)
            fired.append(a | {"active": False, "triggered_at": now, "last_state": int(cond), "last_value": value,
                              "message": text, "telegram": ok})
        elif a["last_state"] != int(cond) or a["last_value"] != value:
            admin.update_alert(a["id"], last_state=int(cond), last_value=value)
    return fired
