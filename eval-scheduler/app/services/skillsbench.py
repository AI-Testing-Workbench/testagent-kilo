from __future__ import annotations

from pathlib import Path
from typing import Any

import httpx

from app.clock import iso
from app.config import settings
from app.schemas import Dataset
from app.services.sandbox import href


def rec(value: object) -> dict[str, Any] | None:
    return value if isinstance(value, dict) else None


def arr(value: object) -> list[Any]:
    return value if isinstance(value, list) else []


def text(value: object) -> str:
    if isinstance(value, str):
        return value.strip()
    if value is None:
        return ""
    return str(value).strip()


DOMAINS = {
    "software-engineering": "软件工程",
    "industrial-physical-systems": "工业与物理系统",
    "natural-science": "自然科学",
    "office-white-collar": "办公白领",
    "finance-economics": "金融经济",
    "mathematics-or-formal-reasoning": "数学与形式推理",
    "cybersecurity": "网络安全",
    "media-content-production": "媒体内容",
}


def parts(value: object) -> str | None:
    if isinstance(value, list):
        bits = [text(item) for item in value if text(item)]
        return "、".join(bits) or None
    return text(value) or None


def domain_of(value: object) -> str | None:
    raw = text(value)
    if not raw:
        return None
    return DOMAINS.get(raw, raw)


def grab(block: str, key: str) -> str:
    prefix = key + ":"
    for line in block.split("\n"):
        stripped = line.strip()
        if stripped.startswith(prefix):
            return stripped.split(":", 1)[1].strip().strip("'\"")
    return ""


def grabs(block: str, key: str) -> list[str]:
    out: list[str] = []
    take = False
    for line in block.split("\n"):
        stripped = line.strip()
        if stripped.startswith(key + ":"):
            take = True
            rest = stripped.split(":", 1)[1].strip().strip("'\"")
            if rest:
                out.append(rest)
            continue
        if take:
            if stripped.startswith("- "):
                out.append(stripped[2:].strip().strip("'\""))
                continue
            if stripped:
                break
    return [item for item in out if item]


def split(raw: str) -> tuple[str, str]:
    src = raw.replace("\r\n", "\n")
    if not src.startswith("---\n"):
        return "", src.strip()
    stop = src.find("\n---\n", 4)
    if stop < 0:
        return "", src.strip()
    return src[4:stop], src[stop + 5 :].strip()


def meta(sid: str) -> dict[str, Any] | None:
    root = text(settings().skills)
    if not root:
        return None
    path = Path(root) / sid / "task.md"
    if not path.is_file():
        return None
    try:
        raw = path.read_text(encoding="utf-8")
    except OSError:
        return None
    block, body = split(raw)
    skill = "、".join(grabs(block, "skill_type")) or grab(block, "subcategory")
    return {
        "id": sid,
        "title": sid,
        "domain": grab(block, "category") or None,
        "skill": skill or None,
        "detail": body or None,
    }


def row_of(value: object) -> dict[str, Any] | None:
    found = rec(value)
    if found is not None:
        sid = text(found.get("id") or found.get("name"))
        if not sid:
            return None
        return found
    sid = text(value)
    if not sid:
        return None
    return {"id": sid, "title": sid}


def fill(row: dict[str, Any]) -> dict[str, Any]:
    if text(row.get("domain")) or text(row.get("skill")) or text(row.get("detail")):
        return row
    sid = text(row.get("id") or row.get("name"))
    extra = meta(sid) if sid else None
    if extra is None:
        return row
    extra.update({key: item for key, item in row.items() if item not in (None, "")})
    return extra


def as_dataset(value: object) -> Dataset | None:
    row = row_of(value)
    if row is None:
        return None
    sid = text(row.get("id") or row.get("name"))
    if not sid:
        return None
    skill = parts(row.get("skill") or row.get("skill_type")) or text(row.get("subcategory")) or None
    detail = text(row.get("detail") or row.get("instruction")) or None
    return Dataset(
        id=sid,
        kind="skillsbench",
        tab="skillsbench",
        status="active",
        title=text(row.get("title")) or sid,
        domain=domain_of(row.get("domain") or row.get("category")),
        skillName=skill,
        skillContent=detail,
        detail=detail,
        createdAt=iso(),
    )


def ready() -> tuple[str, str] | None:
    base = href(settings().evalscope)
    folder = text(settings().skills)
    if not base or not folder:
        return None
    return base, folder


def folder() -> str:
    return text(settings().skills)


def scan(root: str) -> list[Any]:
    path = Path(root)
    if not path.is_dir():
        raise RuntimeError(f"skillsbench tasks_dir missing: {root}")
    out: list[Any] = []
    for child in sorted(path.iterdir(), key=lambda item: item.name):
        if not child.is_dir():
            continue
        if not (child / "task.md").is_file():
            continue
        out.append(meta(child.name) or {"id": child.name, "title": child.name})
    if not out:
        raise RuntimeError(f"skillsbench tasks_dir empty: {root}")
    return out


def pull(base: str, tasks: str, client: httpx.Client | None = None) -> list[Any] | None:
    own = client is None
    http = client or httpx.Client(timeout=20.0)
    try:
        res = http.get(f"{base}/api/v1/eval/skillsbench/tasks", params={"tasks_dir": tasks})
        if res.status_code >= 400:
            return None
        ctype = (res.headers.get("content-type") or "").lower()
        if "json" not in ctype:
            return None
        try:
            body = rec(res.json()) or {}
        except ValueError:
            return None
        return [item for item in arr(body.get("tasks")) if rec(item) or text(item)]
    except httpx.HTTPError:
        return None
    finally:
        if own:
            http.close()


def fetch(client: httpx.Client | None = None) -> list[Any]:
    pair = ready()
    tasks = folder()
    if pair is not None:
        rows = pull(pair[0], pair[1], client)
        if rows is not None:
            return rows
    if tasks:
        return scan(tasks)
    return []


def listed(client: httpx.Client | None = None) -> list[Dataset] | None:
    if ready() is None and not folder():
        return None
    out: list[Dataset] = []
    for raw in fetch(client):
        row = row_of(raw)
        item = as_dataset(fill(row) if row else None)
        if item is None:
            continue
        out.append(item)
    return out


def one(sid: str, client: httpx.Client | None = None) -> Dataset | None:
    rows = listed(client)
    if rows is None:
        return None
    for item in rows:
        if item.id == sid:
            return item
    return None
