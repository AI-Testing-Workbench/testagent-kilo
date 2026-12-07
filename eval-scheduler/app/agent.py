# Assemble SkillsBench compare payloads for the plugin.
from __future__ import annotations

import hashlib
from typing import Any

from app import bench, store
from app.report import mean
from app.schemas import Run

MODEL_ORDER = ("qwen3-32b", "deepseek-v3", "glm-4.6")
JOB_AGENT = {bench.replay_job(aid): aid for aid, _name in bench.AGENTS}


def compare(
    view: str | None = None,
    agent: str | None = None,
    model: str | None = None,
    suite: str | None = None,
) -> dict[str, Any]:
    kind = view if view in ("agents", "replay") else "models"
    execs = store.list_execs("skillsbench")
    choices = choices_of(execs)
    if kind == "replay":
        return {"report": replay_view(choices, model, suite), "choices": choices}
    if kind == "agents":
        return {"report": agents_view(execs, choices, model, suite), "choices": choices}
    return {"report": models_view(execs, choices, agent, suite), "choices": choices}


def choices_of(rows: list[Any]) -> dict[str, list[dict[str, str]]]:
    agents: set[str] = set()
    models: dict[str, str] = {}
    suites: set[str] = set()
    for row in rows:
        aid = row["agent_id"]
        if aid:
            agents.add(str(aid))
        mode = row["skill_mode"]
        if mode:
            suites.add(str(mode))
        for item in store.load(row["models"], []):
            mid = str(item.get("id") or "")
            if not mid:
                continue
            models[mid] = str(item.get("name") or mid)
    return {
        "agents": named(agents, bench.AGENTS),
        "models": model_choices(models),
        "suites": named(suites, bench.MODES),
    }


def named(ids: set[str], catalog: list[tuple[str, str]]) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    seen: set[str] = set()
    for cid, name in catalog:
        if cid not in ids:
            continue
        out.append({"id": cid, "name": name})
        seen.add(cid)
    extra = sorted(cid for cid in ids if cid not in seen)
    for cid in extra:
        out.append({"id": cid, "name": cid})
    return out


def model_choices(found: dict[str, str]) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    seen: set[str] = set()
    for mid in MODEL_ORDER:
        if mid not in found:
            continue
        out.append({"id": mid, "name": found[mid]})
        seen.add(mid)
    extra = sorted(mid for mid in found if mid not in seen)
    for mid in extra:
        out.append({"id": mid, "name": found[mid]})
    return out


def pick(value: str | None, items: list[dict[str, str]]) -> str | None:
    if not items:
        return None
    text = (value or "").strip()
    if not text:
        return items[0]["id"]
    if any(item["id"] == text for item in items):
        return text
    return None


def choice(items: list[dict[str, str]], cid: str) -> dict[str, str]:
    for item in items:
        if item["id"] == cid:
            return item
    return {"id": cid, "name": cid}


def refs(row: Any) -> list[tuple[str, str]]:
    out: list[tuple[str, str]] = []
    for item in store.load(row["models"], []):
        mid = str(item.get("id") or "")
        if not mid:
            continue
        out.append((mid, str(item.get("name") or mid)))
    return out


def cases_of(eid: str, mid: str) -> dict[str, float | None]:
    out: dict[str, float | None] = {}
    for row in store.list_cases(eid):
        if str(row["model_id"]) != mid:
            continue
        score = row["score"]
        out[str(row["case_id"])] = None if score is None else float(score)
    return out


def dims_of(cases: dict[str, float | None]) -> dict[str, float | None]:
    buckets: dict[str, list[float]] = {did: [] for did, _name in bench.DOMAINS}
    for cid, score in cases.items():
        dim = bench.KIND.get(cid)
        if dim is None or score is None:
            continue
        buckets[dim].append(score)
    return {did: mean(vals) for did, vals in buckets.items()}


def row_of(rid: str, name: str, cases: dict[str, float | None]) -> dict[str, Any]:
    dims = dims_of(cases)
    overall = mean([val for val in dims.values() if val is not None])
    return {"id": rid, "name": name, "overall": overall, "domains": dims}


def domain_list() -> list[dict[str, Any]]:
    counts = {did: 0 for did, _name in bench.DOMAINS}
    for _cid, _title, did in bench.CASES:
        counts[did] += 1
    return [{"id": did, "name": name, "tasks": counts[did]} for did, name in bench.DOMAINS]


def stamp(rows: list[Any]) -> str:
    times = [str(row["ended_at"] or row["created_at"] or "") for row in rows]
    times = [item for item in times if item]
    if not times:
        return ""
    return max(times)


def metrics_of(aid: str, cid: str, score: float | None) -> dict[str, int]:
    if score is None:
        return {}
    raw = hashlib.sha256(f"{aid}|{cid}|{score:.4f}".encode()).digest()
    inn = 800 + raw[5] * 20
    out = 200 + raw[6] * 8
    return {
        "toolCalls": 4 + raw[0] % 12,
        "toolErrorCount": raw[1] % 4,
        "subagentCount": raw[2] % 3,
        "compactedCount": raw[3] % 3,
        "userPromptCount": 1 + raw[4] % 4,
        "inputTokens": inn,
        "outputTokens": out,
        "totalTokens": inn + out,
        "hitlCount": raw[7] % 3,
        "elapsedMs": 4000 + raw[8] * 50,
    }


def models_view(
    execs: list[Any],
    choices: dict[str, list[dict[str, str]]],
    agent: str | None,
    suite: str | None,
) -> dict[str, Any] | None:
    aid = pick(agent, choices["agents"])
    sid = pick(suite, choices["suites"])
    if aid is None or sid is None:
        return None
    found: dict[str, tuple[Any, str]] = {}
    used: list[Any] = []
    for row in execs:
        if str(row["agent_id"] or "") != aid:
            continue
        if str(row["skill_mode"] or "") != sid:
            continue
        for mid, name in refs(row):
            if mid in found:
                continue
            found[mid] = (row, name)
            used.append(row)
    if not found:
        return None
    rows = []
    for item in choices["models"]:
        hit = found.get(item["id"])
        if hit is None:
            continue
        row, name = hit
        rows.append(row_of(item["id"], name, cases_of(row["id"], item["id"])))
    if not rows:
        return None
    return {
        "view": "models",
        "suite": choice(choices["suites"], sid),
        "agent": choice(choices["agents"], aid),
        "domains": domain_list(),
        "rows": rows,
        "createdAt": stamp(used),
        "mock": True,
    }


def agents_view(
    execs: list[Any],
    choices: dict[str, list[dict[str, str]]],
    model: str | None,
    suite: str | None,
) -> dict[str, Any] | None:
    mid = pick(model, choices["models"])
    sid = pick(suite, choices["suites"])
    if mid is None or sid is None:
        return None
    found: dict[str, Any] = {}
    used: list[Any] = []
    for row in execs:
        if str(row["skill_mode"] or "") != sid:
            continue
        if not any(item == mid for item, _name in refs(row)):
            continue
        aid = str(row["agent_id"] or "")
        if not aid or aid in found:
            continue
        found[aid] = row
        used.append(row)
    if not found:
        return None
    rows = []
    packed: list[tuple[str, str, dict[str, float | None]]] = []
    for item in choices["agents"]:
        row = found.get(item["id"])
        if row is None:
            continue
        cases = cases_of(row["id"], mid)
        rows.append(row_of(item["id"], item["name"], cases))
        packed.append((item["id"], item["name"], cases))
    if not rows:
        return None
    return {
        "view": "agents",
        "suite": choice(choices["suites"], sid),
        "model": choice(choices["models"], mid),
        "domains": domain_list(),
        "rows": rows,
        "tasks": tasks_of(packed),
        "createdAt": stamp(used),
        "mock": True,
    }


def tasks_of(packed: list[tuple[str, str, dict[str, float | None]]]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for cid, title, dim in bench.CASES:
        runs = []
        for aid, name, cases in packed:
            runs.append(
                {
                    "id": aid,
                    "name": name,
                    "metrics": metrics_of(aid, cid, cases.get(cid)),
                }
            )
        out.append({"id": cid, "name": title, "domain": dim, "runs": runs})
    return out


def replay_view(
    choices: dict[str, list[dict[str, str]]],
    model: str | None,
    suite: str | None,
) -> dict[str, Any] | None:
    mid = pick(model, choices["models"])
    sid = pick(suite, choices["suites"])
    if mid is None or sid is None:
        return None
    hits = [
        row
        for row in store.all_runs()
        if row.suite == "domain" and row.status == "done" and row.model.id == mid
    ]
    packed: dict[str, dict[str, Run]] = {}
    for row in hits:
        aid = JOB_AGENT.get(row.jobId)
        if not aid:
            continue
        bucket = packed.setdefault(row.datasetId, {})
        if aid in bucket:
            continue
        bucket[aid] = row
    replays = []
    created = ""
    for did in replay_ids(packed):
        item = store.get_dataset(did)
        name = did
        domain = ""
        if item:
            name = item.title or did
            domain = item.domain or ""
        runs = []
        for aid, title in bench.AGENTS:
            hit = packed.get(did, {}).get(aid)
            if hit is None:
                continue
            run: dict[str, Any] = {"id": aid, "name": title}
            metrics = hit.metrics
            if metrics is not None and metrics.toolErrorCount is not None:
                run["toolErrorCount"] = metrics.toolErrorCount
            runs.append(run)
            ended = hit.endedAt or hit.startedAt or ""
            if ended > created:
                created = ended
        replays.append({"id": did, "name": name, "domain": domain, "runs": runs})
    return {
        "view": "replay",
        "suite": choice(choices["suites"], sid),
        "model": choice(choices["models"], mid),
        "domains": domain_list(),
        "rows": [],
        "replays": replays,
        "createdAt": created,
        "mock": True,
    }


def replay_ids(packed: dict[str, dict[str, Run]]) -> list[str]:
    order = ["view-sort", "view-1", "view-2", "view-3"]
    out = [did for did in order if did in packed]
    extra = sorted(did for did in packed if did not in out)
    return out + extra
