"""Telegram notifications.

Configure in .env (project root):
    TELEGRAM_BOT_TOKEN=123456:ABC...
    TELEGRAM_CHAT_ID=123456789
"""

import json
import logging
import os
import urllib.parse
import urllib.request
from pathlib import Path

log = logging.getLogger("notifier")

ENV_PATH = Path(__file__).resolve().parent.parent / ".env"


def load_env() -> None:
    """Minimal .env loader (KEY=VALUE lines); real env vars take precedence."""
    if not ENV_PATH.exists():
        return
    for line in ENV_PATH.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


def telegram_configured() -> bool:
    """The bot token is server-wide; each user supplies their own chat id."""
    return bool(os.environ.get("TELEGRAM_BOT_TOKEN"))


def send_telegram(text: str, chat_id: str | None) -> tuple[bool, str]:
    if not telegram_configured():
        return False, "Telegram botu yapılandırılmamış (.env içinde TELEGRAM_BOT_TOKEN gerekli)"
    if not chat_id:
        return False, "Telegram sohbet ID'si girilmemiş"
    token = os.environ["TELEGRAM_BOT_TOKEN"]
    body = urllib.parse.urlencode({"chat_id": chat_id, "text": text}).encode()
    req = urllib.request.Request(f"https://api.telegram.org/bot{token}/sendMessage", data=body)
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            ok = json.load(r).get("ok", False)
            return ok, "gönderildi" if ok else "Telegram isteği reddetti"
    except Exception as e:
        # Never log the URL: it contains the bot token.
        log.warning("telegram send failed: %s", type(e).__name__)
        return False, f"Gönderilemedi: {type(e).__name__}"
