"""Market session checks so the worker skips API calls while markets are closed.

Holidays are not modelled yet; on a holiday the worker makes a few useless
calls, which is harmless with Yahoo's delayed feed.
"""

from datetime import datetime, time, timezone
from zoneinfo import ZoneInfo

IST = ZoneInfo("Europe/Istanbul")
NY = ZoneInfo("America/New_York")

# A little slack after the close so the final (delayed ~15 min) bars arrive.
SESSIONS = {
    "bist": (IST, time(9, 55), time(18, 40)),
    "nasdaq": (NY, time(4, 0), time(20, 30)),   # incl. pre/after-hours
}


def is_open(market: str, now: datetime | None = None) -> bool:
    now = now or datetime.now(timezone.utc)
    if market in SESSIONS:
        tz, start, end = SESSIONS[market]
        local = now.astimezone(tz)
        return local.weekday() < 5 and start <= local.time() <= end
    # FX and metals trade ~24/5: Sunday 22:00 UTC -> Friday 22:00 UTC.
    wd, t = now.weekday(), now.time()
    if wd == 5:
        return False
    if wd == 6:
        return t >= time(21, 30)
    if wd == 4:
        return t <= time(22, 30)
    return True
