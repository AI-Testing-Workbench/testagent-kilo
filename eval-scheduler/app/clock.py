from datetime import datetime
from zoneinfo import ZoneInfo

from croniter import croniter

from app.config import settings


def zone() -> ZoneInfo:
    return ZoneInfo(settings().zone)


def now() -> datetime:
    return datetime.now(zone())


def iso(value: datetime | None = None) -> str:
    stamp = value or now()
    if stamp.tzinfo is None:
        stamp = stamp.replace(tzinfo=zone())
    return stamp.astimezone(zone()).isoformat()


def parse(value: str) -> datetime:
    stamp = datetime.fromisoformat(value)
    if stamp.tzinfo is None:
        return stamp.replace(tzinfo=zone())
    return stamp.astimezone(zone())


def due(value: str | None) -> bool:
    if not value:
        return False
    return parse(value) <= now()


def next_cron(expr: str, base: datetime | None = None) -> datetime:
    return croniter(expr, base or now()).get_next(datetime)
