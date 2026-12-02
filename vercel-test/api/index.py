"""Vercel smoke test: can this server reach Yahoo Finance through yfinance?

Deployed on its own (Root Directory = vercel-test). Open /api and read the JSON:
every check reports ok/fail, the failure kind (rate_limit, blocked, down, network,
error), the row count and how long it took. Nothing here touches the real app.
"""

import json
import os
import time
import traceback
from http.server import BaseHTTPRequestHandler

T0 = time.perf_counter()
import yfinance as yf  # noqa: E402  (import time is part of the cold start we want to see)
from yfinance.exceptions import YFRateLimitError  # noqa: E402

IMPORT_MS = round((time.perf_counter() - T0) * 1000)

# Only /tmp is writable on Vercel; yfinance keeps a timezone/cookie cache on disk.
yf.set_tz_cache_location("/tmp/yf-cache")
yf.config.debug.hide_exceptions = False


def classify(e: Exception) -> str:
    name, msg = type(e).__name__.lower(), str(e).lower()
    if isinstance(e, YFRateLimitError) or "too many requests" in msg or "429" in msg:
        return "rate_limit"
    if "currently down" in msg:
        return "down"
    if ("json" in name or "decode" in name or "unauthorized" in msg or "forbidden" in msg
            or "401" in msg or "403" in msg or "crumb" in msg):
        return "blocked"
    if any(k in name for k in ("timeout", "connection", "requestserror", "curl", "ssl")) or any(
            k in msg for k in ("timed out", "resolve", "connection")):
        return "network"
    return "error"


def check(label, fn):
    t = time.perf_counter()
    try:
        n = fn()
        return {"check": label, "ok": n > 0, "rows": n, "ms": round((time.perf_counter() - t) * 1000),
                **({} if n > 0 else {"kind": "empty", "note": "Yahoo yanıt verdi ama veri boş"})}
    except Exception as e:
        return {"check": label, "ok": False, "kind": classify(e), "ms": round((time.perf_counter() - t) * 1000),
                "error": f"{type(e).__name__}: {str(e)[:300]}",
                "trace": traceback.format_exc().splitlines()[-3:]}


def hist(ticker, period, interval):
    return lambda: len(yf.Ticker(ticker).history(period=period, interval=interval, auto_adjust=True))


def run() -> dict:
    checks = [
        check("BIST günlük (THYAO.IS)", hist("THYAO.IS", "5d", "1d")),
        check("BIST 100 endeksi (XU100.IS)", hist("XU100.IS", "5d", "1d")),
        check("NASDAQ günlük (AAPL)", hist("AAPL", "5d", "1d")),
        check("Döviz (USDTRY=X)", hist("USDTRY=X", "5d", "1d")),
        check("Altın vadeli (GC=F)", hist("GC=F", "5d", "1d")),
        check("Dakikalık (AAPL 1m)", hist("AAPL", "1d", "1m")),
        check("10 yıllık geçmiş (THYAO.IS)", hist("THYAO.IS", "10y", "1d")),
        check("Sembol listesi (yf.screen, BIST)",
              lambda: len(yf.screen(yf.EquityQuery("eq", ["exchange", "IST"]), size=25).get("quotes") or [])),
        check("Haberler (AAPL)", lambda: len(yf.Ticker("AAPL").news or [])),
    ]
    passed = sum(c["ok"] for c in checks)
    kinds = sorted({c.get("kind") for c in checks if not c["ok"]} - {None})
    if passed == len(checks):
        verdict = "UYGUN: Yahoo bu sunucudan sorunsuz yanıt veriyor."
    elif passed == 0:
        verdict = f"UYGUN DEĞİL: Yahoo'ya hiç ulaşılamadı ({', '.join(kinds)})."
    else:
        verdict = f"KISMEN: {passed}/{len(checks)} kontrol geçti ({', '.join(kinds)}). Birkaç kez yenileyip tekrar bakın."
    return {
        "verdict": verdict,
        "passed": f"{passed}/{len(checks)}",
        "region": os.environ.get("VERCEL_REGION", "local"),
        "yfinance": yf.__version__,
        "import_ms": IMPORT_MS,
        "total_ms": round((time.perf_counter() - T0) * 1000),
        "checks": checks,
    }


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        body = json.dumps(run(), ensure_ascii=False, indent=2).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":  # local run: python vercel-test/api/index.py
    print(json.dumps(run(), ensure_ascii=False, indent=2))
