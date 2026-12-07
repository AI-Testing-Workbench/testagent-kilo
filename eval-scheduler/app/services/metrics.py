from __future__ import annotations

import asyncio
import hashlib
from typing import Any

import httpx

from app import clock, store
from app.config import settings
from app.schemas import Metrics, Run, Stat


class StatsError(Exception):
    pass


LOCAL = ("compactedCount", "userPromptCount", "hitlCount", "completed")


def rec(value: Any) -> dict[str, Any] | None:
    return value if isinstance(value, dict) else None


def num(value: Any) -> int | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if not isinstance(value, int) and not value.is_integer():
        return None
    return int(value)


def seconds(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value)


def mock(sid: str) -> dict[str, Any]:
    raw = hashlib.sha256(sid.encode()).digest()
    inn = 800 + raw[0] * 20
    out = 200 + raw[1] * 8
    return {
        "toolCallCount": 1 + raw[2] % 12,
        "toolErrorCount": raw[3] % 4,
        "subagentCount": raw[4] % 3,
        "inputTokens": inn,
        "outputTokens": out,
        "totalTokens": inn + out,
        "totalDurationSeconds": round(1 + raw[5] / 255 * 30, 3),
    }


def parse(body: dict[str, Any]) -> dict[str, Any]:
    duration = seconds(body.get("totalDurationSeconds"))
    out: dict[str, Any] = {}
    for src, dst in (
        ("toolCallCount", "toolCallCount"),
        ("toolErrorCount", "toolErrorCount"),
        ("subagentCount", "subagentCount"),
        ("inputTokens", "inputTokens"),
        ("outputTokens", "outputTokens"),
        ("totalTokens", "totalTokens"),
    ):
        value = num(body.get(src))
        if value is not None:
            out[dst] = value
    if duration is not None:
        out["totalDurationSeconds"] = duration
    return out


def as_metrics(body: dict[str, Any]) -> Metrics:
    duration = body.get("totalDurationSeconds")
    elapsed = None if not isinstance(duration, (int, float)) else int(round(duration * 1000))
    return Metrics(
        toolCalls=body.get("toolCallCount"),
        toolErrorCount=body.get("toolErrorCount"),
        subagentCount=body.get("subagentCount"),
        inputTokens=body.get("inputTokens"),
        outputTokens=body.get("outputTokens"),
        totalTokens=body.get("totalTokens"),
        elapsedMs=elapsed,
    )


def blend(local: Metrics, remote: Metrics) -> Metrics:
    data = local.model_dump(exclude_none=True)
    extra = remote.model_dump(exclude_none=True)
    for key, value in extra.items():
        if key in LOCAL:
            continue
        data[key] = value
    return Metrics.model_validate(data)


def href(cfg=None) -> str:
    item = cfg or settings()
    base = (item.metrics or "").strip() or f"http://127.0.0.1:{item.port}"
    return base.rstrip("/")


async def fetch(sid: str, client: httpx.AsyncClient | None = None) -> dict[str, Any]:
    cfg = settings()
    url = href(cfg) + "/api/session-stats"
    own = client is None
    http = client or httpx.AsyncClient(timeout=15.0)
    last = "session-stats failed"
    try:
        tries = max(1, cfg.metrics_tries)
        for attempt in range(tries):
            res = None
            try:
                res = await http.get(url, params={"sessionId": sid}, timeout=15.0)
            except httpx.HTTPError as err:
                last = str(err)
            if res is not None and res.status_code < 400:
                try:
                    data = rec(res.json() if res.content else None) or {}
                except ValueError:
                    last = res.text or "invalid json"
                    data = {}
                body = rec(data.get("body")) if data.get("returnCode") == "SUC0000" else None
                if body:
                    return parse(body)
                last = str(data.get("errorMsg") or last)
            elif res is not None:
                last = f"{res.status_code} {res.text}"
            if attempt + 1 < tries:
                await asyncio.sleep(cfg.metrics_wait)
        raise StatsError(last)
    finally:
        if own:
            await http.aclose()


async def record(run: Run, sid: str, client: httpx.AsyncClient | None = None) -> Stat:
    """Persist Testhub stats for a live agent session. Domain replay must not call this."""
    body = await fetch(sid, client)
    item = Stat(
        id=f"stat-{run.id}",
        runId=run.id,
        jobId=run.jobId,
        datasetId=run.datasetId,
        sessionId=sid,
        modelId=run.model.id,
        provider=run.model.provider,
        toolCallCount=body.get("toolCallCount"),
        toolErrorCount=body.get("toolErrorCount"),
        subagentCount=body.get("subagentCount"),
        inputTokens=body.get("inputTokens"),
        outputTokens=body.get("outputTokens"),
        totalTokens=body.get("totalTokens"),
        totalDurationSeconds=body.get("totalDurationSeconds"),
        createdAt=clock.iso(),
    )
    store.put_stats(item)
    return item
