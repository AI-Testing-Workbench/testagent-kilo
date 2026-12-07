from __future__ import annotations

import json
from datetime import datetime
from typing import Any

import httpx

from app.clock import iso, parse, zone
from app.config import settings
from app.schemas import Dataset
from app.services.sandbox import href

PAGE = 200
KEEP = ("field", "messageId", "partId", "role", "snapshot", "directory", "start", "end", "line", "column")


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


def rules(row: dict[str, Any]) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for item in arr(row.get("ruleNames")):
        name = text(item)
        if not name or name in seen:
            continue
        seen.add(name)
        out.append(name)
    return out


def named(row: dict[str, Any]) -> dict[str, str]:
    ids = [text(item) for item in arr(row.get("ruleIds")) if text(item)]
    vals = rules(row)
    n = min(len(ids), len(vals))
    return {ids[i]: vals[i] for i in range(n)}


def mid(row: dict[str, Any]) -> str | None:
    ids = mids(row)
    return ids[0] if ids else None


def mids(row: dict[str, Any]) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for group in arr(row.get("matchCoords")):
        item = rec(group) or {}
        for raw in arr(item.get("coords")):
            value = text((rec(raw) or {}).get("messageId"))
            if not value or value in seen:
                continue
            seen.add(value)
            out.append(value)
    return out


def shot(row: dict[str, Any]) -> str | None:
    for group in arr(row.get("matchCoords")):
        item = rec(group) or {}
        for raw in arr(item.get("coords")):
            value = text((rec(raw) or {}).get("snapshot"))
            if value:
                return value
    return None


def folder(row: dict[str, Any]) -> str:
    value = text(row.get("directory"))
    if value:
        return value
    for group in arr(row.get("matchCoords")):
        item = rec(group) or {}
        for raw in arr(item.get("coords")):
            hit = text((rec(raw) or {}).get("directory"))
            if hit:
                return hit
    return "/app"


def stamp(value: object) -> str:
    raw = text(value)
    if not raw:
        return iso()
    if "T" in raw:
        try:
            return iso(parse(raw.replace("Z", "+00:00")))
        except ValueError:
            return iso()
    try:
        dt = datetime.strptime(raw, "%Y-%m-%d %H:%M:%S")
    except ValueError:
        return iso()
    return iso(dt.replace(tzinfo=zone()))


def coords(row: dict[str, Any]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for group in arr(row.get("matchCoords")):
        item = rec(group) or {}
        hits: list[dict[str, Any]] = []
        for raw in arr(item.get("coords")):
            coord = rec(raw) or {}
            hits.append({key: coord.get(key) for key in KEEP})
        out.append({"ruleId": item.get("ruleId"), "coords": hits})
    return out


def brief(row: dict[str, Any]) -> str:
    labels = named(row)
    hits = 0
    lines: list[str] = []
    for group in arr(row.get("matchCoords")):
        item = rec(group) or {}
        rid = text(item.get("ruleId"))
        label = labels.get(rid) or rid or "规则"
        for raw in arr(item.get("coords")):
            coord = rec(raw) or {}
            hits += 1
            role = text(coord.get("role")) or "-"
            field = text(coord.get("field")) or "-"
            line = coord.get("line")
            col = coord.get("column")
            where = f"L{line}:{col}" if line not in (None, "") else "-"
            msg = text(coord.get("messageId")) or "-"
            lines.append(f"- {label} {role} {field} {where} {msg}")
    head = "、".join(rules(row)) or "未命名规则"
    out = [f"命中规则：{head}", f"命中 {hits} 处"]
    out.extend(lines)
    return "\n".join(out)


def as_dataset(row: dict[str, Any]) -> Dataset | None:
    sid = text(row.get("id"))
    session = text(row.get("sessionId"))
    if not sid or not session:
        return None
    names = rules(row)
    state = text(row.get("status")) or "pending"
    if state not in {"pending", "active", "rejected"}:
        state = "pending"
    return Dataset(
        id=sid,
        kind="domain",
        tab="view" if state == "active" else "review",
        status=state,
        sandboxId=text(row.get("sandboxId")) or None,
        userId=text(row.get("userId")) or None,
        sessionId=session,
        messageId=mid(row),
        messageIds=mids(row),
        snapshot=shot(row),
        directory=folder(row),
        title=text(row.get("sessionTitle")) or session,
        skillName="、".join(names) or None,
        skillContent=brief(row),
        detail=json.dumps(
            {
                "ruleIds": arr(row.get("ruleIds")),
                "ruleNames": names,
                "matchCoords": coords(row),
            },
            ensure_ascii=False,
        ),
        createdAt=stamp(row.get("createdAt") or row.get("updatedAt")),
        alive=True,
    )


def payload(data: object) -> dict[str, Any]:
    raw = rec(data) or {}
    code = raw.get("returnCode")
    if code is not None and code != "SUC0000":
        raise RuntimeError(text(raw.get("errorMsg")) or str(code))
    body = rec(raw.get("body"))
    if body is not None:
        return body
    return raw


def fetch(client: httpx.Client | None = None, status: str | None = None) -> list[dict[str, Any]]:
    base = href(settings().manage)
    if not base:
        return []
    own = client is None
    http = client or httpx.Client(timeout=8.0)
    rows: list[dict[str, Any]] = []
    offset = 0
    try:
        while True:
            params: dict[str, Any] = {"limit": PAGE, "offset": offset}
            if status:
                params["status"] = status
            res = http.get(f"{base}/api/v1/collections", params=params)
            if res.status_code >= 400:
                raise RuntimeError(f"collections {res.status_code}")
            body = payload(res.json())
            chunk = [item for item in arr(body.get("collections")) if rec(item)]
            rows.extend(chunk)
            offset += len(chunk)
            total = body.get("total")
            if not chunk:
                break
            if len(chunk) < PAGE:
                break
            if isinstance(total, int) and offset >= total:
                break
            if offset > PAGE * 50:
                break
    finally:
        if own:
            http.close()
    return rows


def listed(status: str | None = None, client: httpx.Client | None = None) -> list[Dataset]:
    out: list[Dataset] = []
    for raw in fetch(client, status):
        item = as_dataset(raw)
        if item is None:
            continue
        out.append(item)
    return out


def review(sid: str, action: str, client: httpx.Client | None = None) -> bool:
    base = href(settings().manage)
    if not base:
        return False
    own = client is None
    http = client or httpx.Client(timeout=8.0)
    try:
        res = http.post(f"{base}/api/v1/collections/{sid}/review", json={"action": action})
        if res.status_code == 404:
            return False
        if res.status_code >= 400:
            raise RuntimeError(f"review {res.status_code}")
        payload(res.json())
        return True
    finally:
        if own:
            http.close()
