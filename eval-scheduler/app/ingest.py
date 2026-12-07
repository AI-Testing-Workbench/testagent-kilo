from __future__ import annotations

import logging
import uuid
from typing import Any

from fastapi import HTTPException

from app import clock, store
from app.suite import IDS

log = logging.getLogger("eval.ingest")
OK = {"completed", "error", "stopped"}


def nid(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:12]}"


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


def refs(row: Any) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for item in store.load(row["models"], []):
        found = rec(item)
        if found is None:
            continue
        out.append(found)
    return out


def pick(models: list[dict[str, Any]], name: str, mid: str) -> dict[str, Any] | None:
    if len(models) == 1:
        return models[0]
    if mid:
        for item in models:
            if text(item.get("id")) == mid:
                return item
    if name:
        for item in models:
            if text(item.get("id")) == name or text(item.get("name")) == name:
                return item
    return None


def metric_of(report: dict[str, Any]) -> dict[str, Any] | None:
    ident = report.get("primary_metric_identity")
    if not ident:
        return None
    for item in arr(report.get("metrics")):
        found = rec(item)
        if found is None:
            continue
        if found.get("identity") == ident:
            return found
    return None


def score_of(report: dict[str, Any]) -> tuple[float, int | None, str | None] | None:
    metric = metric_of(report)
    if metric is None:
        return None
    raw = metric.get("score")
    if raw is None:
        return None
    semantics = rec(metric.get("semantics")) or {}
    mult = semantics.get("display_multiplier")
    if mult is None:
        mult = 1.0
    ident = rec(report.get("primary_metric_identity")) or {}
    name = text(ident.get("name")) or None
    n = report.get("num")
    if n is None:
        n = metric.get("num")
    count = None if n is None else int(n)
    return float(raw) * float(mult), count, name


def save_report(row: Any, models: list[dict[str, Any]], report: object) -> bool:
    data = rec(report)
    if data is None:
        return False
    did = text(data.get("dataset_name"))
    if did not in IDS:
        return False
    packed = score_of(data)
    if packed is None:
        return False
    score, n, metric = packed
    model = pick(models, text(data.get("model_name")), "")
    if model is None:
        log.warning("ingest skip dataset=%s model=%s", did, data.get("model_name"))
        return False
    store.put_score(
        sid=nid("ds"),
        eid=row["id"],
        mid=text(model.get("id")),
        name=text(model.get("name")) or text(model.get("id")),
        provider=text(model.get("provider")),
        did=did,
        score=score,
        n=n,
        metric=metric or "accuracy",
    )
    return True


def save_case(row: Any, models: list[dict[str, Any]], item: object) -> bool:
    data = rec(item)
    if data is None:
        return False
    cid = text(data.get("case_id"))
    if not cid:
        return False
    if "score" not in data or data.get("score") is None:
        return False
    model = pick(models, text(data.get("model_name")), text(data.get("model_id")))
    if model is None:
        log.warning("ingest skip case=%s model=%s", cid, data.get("model_id") or data.get("model_name"))
        return False
    store.put_case(
        sid=nid("cs"),
        eid=row["id"],
        mid=text(model.get("id")),
        name=text(model.get("name")) or text(model.get("id")),
        provider=text(model.get("provider")),
        cid=cid,
        score=float(data.get("score")),
    )
    return True


def apply(body: dict[str, Any]) -> dict[str, Any]:
    task = text(body.get("task_id"))
    status = text(body.get("status"))
    if not task:
        raise HTTPException(400, {"ok": False, "message": "task_id is required"})
    if status not in OK:
        raise HTTPException(400, {"ok": False, "message": "invalid status"})
    row = store.by_task(task)
    if row is None:
        raise HTTPException(404, {"ok": False, "message": "execution not found"})
    models = refs(row)
    datasets = 0
    cases = 0
    for report in arr(body.get("report_list")):
        if save_report(row, models, report):
            datasets += 1
    for item in arr(body.get("cases")):
        if save_case(row, models, item):
            cases += 1
    done = "done" if status == "completed" else "failed"
    error = text(body.get("error")) or None
    if status == "completed":
        error = None
    store.set_exec(row["id"], status=done, error=error, ended_at=clock.iso())
    return {
        "ok": True,
        "executionId": row["id"],
        "suite": row["suite"],
        "datasets": datasets,
        "cases": cases,
    }
