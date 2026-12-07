from __future__ import annotations

from typing import Any

import httpx

from app.clock import iso
from app.config import settings
from app.schemas import Dataset, Job, ModelRef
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


def scale(value: object) -> str | None:
    if not isinstance(value, int) or value <= 0:
        return None
    return f"{value:,} 题"


def domain_of(row: dict[str, Any]) -> str | None:
    subsets = [text(item) for item in arr(row.get("subset_list")) if text(item)]
    if subsets:
        return "、".join(subsets)
    tags = [text(item) for item in arr(row.get("tags")) if text(item)]
    return "、".join(tags) or None


def detail_of(row: dict[str, Any]) -> str | None:
    desc = rec(row.get("description")) or {}
    zh = rec(desc.get("zh")) or {}
    en = rec(desc.get("en")) or {}
    return text(zh.get("full")) or text(en.get("full")) or None


def as_dataset(row: dict[str, Any]) -> Dataset | None:
    sid = text(row.get("name"))
    if not sid:
        return None
    return Dataset(
        id=sid,
        kind="evalscope",
        tab="evalscope",
        status="active",
        title=text(row.get("pretty_name")) or sid,
        domain=domain_of(row),
        scale=scale(row.get("total_samples")),
        detail=detail_of(row),
        createdAt=iso(),
    )


def fetch(client: httpx.Client | None = None) -> list[dict[str, Any]]:
    base = href(settings().evalscope)
    if not base:
        return []
    own = client is None
    http = client or httpx.Client(timeout=20.0)
    try:
        res = http.get(f"{base}/api/v1/eval/benchmarks", params={"type": "text"})
        if res.status_code >= 400:
            raise RuntimeError(f"benchmarks {res.status_code}")
        body = rec(res.json()) or {}
        return [item for item in arr(body.get("text")) if rec(item)]
    finally:
        if own:
            http.close()


def listed(client: httpx.Client | None = None) -> list[Dataset] | None:
    if not href(settings().evalscope):
        return None
    out: list[Dataset] = []
    for raw in fetch(client):
        item = as_dataset(raw)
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


def body_of(job: Job, model: ModelRef) -> dict[str, Any]:
    cfg = settings()
    api = href(model.apiUrl or "") or href(cfg.model_url)
    if not api:
        raise RuntimeError("模型 API 地址缺失：请在评测模型中配置 API URL，或设置 EVAL_MODEL_API_URL")
    callback = href(cfg.public) or "http://127.0.0.1:8090"
    out: dict[str, Any] = {
        "model": model.id,
        "datasets": list(job.datasetIds),
        "api_url": api,
        "alias": model.name,
        "callback_url": f"{callback}/api/v1/eval/ingest",
    }
    key = (model.apiKey or cfg.model_key or "").strip()
    if key:
        out["api_key"] = key
    if job.suite != "skillsbench":
        return out
    folder = (cfg.skills or "").strip()
    if not folder:
        raise RuntimeError("SKILLSBENCH_TASKS_DIR missing")
    extra: dict[str, Any] = {
        "tasks_dir": folder,
        "task_ids": list(job.datasetIds),
        "skill_mode": "with-skill",
    }
    image = (cfg.image or "").strip()
    if image:
        extra["agent_cli_source_image"] = image
    out["datasets"] = ["skillsbench"]
    out["dataset_args"] = {"skillsbench": {"extra_params": extra}}
    return out


def invoke(task: str, body: dict[str, Any], client: httpx.Client | None = None) -> None:
    base = href(settings().evalscope)
    if not base:
        raise RuntimeError("EVALSCOPE_BASE_URL missing")
    own = client is None
    http = client or httpx.Client(timeout=30.0)
    try:
        res = http.post(
            f"{base}/api/v1/eval/invoke/async",
            headers={"EvalScope-Task-Id": task},
            json=body,
        )
        if res.status_code >= 400:
            raise RuntimeError(f"evalscope invoke {res.status_code} {res.text}")
    finally:
        if own:
            http.close()
