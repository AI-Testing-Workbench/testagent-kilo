from __future__ import annotations

from pathlib import Path
from threading import Lock

from app import clock
from app.config import settings

_lock = Lock()


def clip(value: str, limit: int = 8000) -> str:
    if len(value) <= limit:
        return value
    return value[:limit] + "..."


def name(jid: str) -> str:
    out = "".join(ch for ch in jid if ch.isalnum() or ch in "-_")
    return out or "unknown"


def folder() -> Path:
    path = settings().logs
    if not path.is_absolute():
        path = Path.cwd() / path
    path.mkdir(parents=True, exist_ok=True)
    return path


def file(jid: str) -> Path:
    return folder() / f"{name(jid)}.log"


def write(jid: str, level: str, msg: str, rid: str | None = None) -> None:
    stamp = clock.iso()
    body = clip(msg.replace("\r\n", "\n").strip())
    prefix = f"{stamp} [{rid}] {level} " if rid else f"{stamp} {level} "
    line = prefix + body.replace("\n", "\n" + " " * len(prefix)) + "\n"
    target = file(jid)
    with _lock:
        with target.open("a", encoding="utf-8") as fh:
            fh.write(line)
            fh.flush()


def read(jid: str) -> str:
    target = file(jid)
    if not target.is_file():
        return ""
    return target.read_text(encoding="utf-8")


class Trace:
    def __init__(self, jid: str, rid: str | None = None):
        self.jid = jid
        self.rid = rid

    def info(self, msg: str) -> None:
        write(self.jid, "INFO", msg, self.rid)

    def warn(self, msg: str) -> None:
        write(self.jid, "WARN", msg, self.rid)

    def error(self, msg: str) -> None:
        write(self.jid, "ERROR", msg, self.rid)
