from __future__ import annotations

import json
import sqlite3
from threading import Lock

from app import clock
from app.db import connect
from app.schemas import Dataset, Job, Metrics, ModelCfg, ModelRef, Run, Schedule, Stat

_lock = Lock()
_db: sqlite3.Connection | None = None
_defer = False


def db() -> sqlite3.Connection:
    global _db
    if _db is None:
        _db = connect()
    return _db


def reset(conn: sqlite3.Connection) -> None:
    global _db
    _db = conn


def dump(value: object) -> str:
    return json.dumps(value, ensure_ascii=False)


def hold(on: bool) -> None:
    global _defer
    _defer = on
    if not on:
        db().commit()


def save() -> None:
    if not _defer:
        db().commit()


def load(value: str | None, fallback: object):
    if not value:
        return fallback
    return json.loads(value)


def ids_of(value: object) -> list[str]:
    raw = load(value, []) if isinstance(value, str) else value
    if not isinstance(raw, list):
        return []
    return [item for item in raw if isinstance(item, str) and item]


def as_pack(value: object) -> tuple[dict, dict[str, str]] | None:
    data = load(value, None) if isinstance(value, str) else value
    if not isinstance(data, dict):
        return None
    providers = data.get("providers")
    if not isinstance(providers, dict) or not providers:
        return None
    raw = data.get("keys")
    keys: dict[str, str] = {}
    if isinstance(raw, dict):
        for pid, key in raw.items():
            if isinstance(pid, str) and isinstance(key, str) and key:
                keys[pid] = key
    return providers, keys


def dataset_row(row: sqlite3.Row) -> Dataset:
    alive = row["alive"]
    packed = as_pack(row["provider_pack"]) if "provider_pack" in row.keys() else None
    return Dataset(
        id=row["id"],
        kind=row["kind"],
        tab=row["tab"],
        status=row["status"],
        sandboxId=row["sandbox_id"],
        userId=row["user_id"],
        sessionId=row["session_id"],
        messageId=row["message_id"] if "message_id" in row.keys() else None,
        messageIds=ids_of(row["message_ids"] if "message_ids" in row.keys() else None),
        snapshot=row["snapshot"],
        directory=row["directory"],
        skillName=row["skill_name"],
        skillContent=row["skill_content"],
        title=row["title"],
        prompt=row["prompt"],
        domain=row["domain"],
        scale=row["scale"],
        detail=row["detail"],
        alive=None if alive is None else bool(alive),
        hasProviders=bool(packed),
        providerIds=list(packed[0]) if packed else [],
        createdAt=row["created_at"],
    )


def job_row(row: sqlite3.Row) -> Job:
    models = [ModelRef.model_validate(item) for item in load(row["models"], [])]
    names = [item.name or item.id for item in models]
    kind = row["schedule_kind"]
    return Job(
        id=row["id"],
        suite=row["suite"],
        datasetIds=load(row["dataset_ids"], []),
        datasetNames=load(row["dataset_names"], []),
        models=models,
        modelId=models[0].id if models else "",
        modelName="、".join(names),
        modelIds=[item.id for item in models],
        modelNames=names,
        schedule=Schedule(
            kind=kind,
            at=row["schedule_at"],
            cron=row["schedule_cron"],
            zone=row["schedule_zone"],
        ),
        mode="later" if kind != "now" else "now",
        at=row["schedule_at"],
        cron=row["schedule_cron"],
        status=row["status"],
        createdAt=row["created_at"],
        error=row["error"],
        play=row["play"] if "play" in row.keys() and row["play"] in ("call", "node") else "call",
    )


def run_row(row: sqlite3.Row) -> Run:
    raw = load(row["metrics"], None)
    return Run(
        id=row["id"],
        jobId=row["job_id"],
        datasetId=row["dataset_id"],
        messageId=row["message_id"] if "message_id" in row.keys() else None,
        model=ModelRef.model_validate(load(row["model"], {})),
        suite=row["suite"],
        status=row["status"],
        cloneSandboxId=row["clone_sandbox_id"],
        sessionId=row["session_id"],
        startedAt=row["started_at"],
        endedAt=row["ended_at"],
        error=row["error"],
        metrics=Metrics.model_validate(raw) if raw else None,
    )


def list_datasets(kind: str) -> list[Dataset]:
    with _lock:
        if kind == "view":
            rows = db().execute(
                "SELECT * FROM datasets WHERE kind='domain' AND status='active' ORDER BY created_at DESC"
            ).fetchall()
        elif kind == "review":
            rows = db().execute(
                "SELECT * FROM datasets WHERE kind='domain' AND status='pending' ORDER BY created_at DESC"
            ).fetchall()
        else:
            rows = db().execute(
                "SELECT * FROM datasets WHERE kind=? AND status!='rejected' ORDER BY created_at DESC",
                (kind,),
            ).fetchall()
    return [dataset_row(row) for row in rows]


def rejected_ids(kind: str) -> set[str]:
    with _lock:
        rows = db().execute(
            "SELECT id FROM datasets WHERE kind=? AND status='rejected'",
            (kind,),
        ).fetchall()
    return {row["id"] for row in rows}


def get_dataset(sid: str) -> Dataset | None:
    with _lock:
        row = db().execute("SELECT * FROM datasets WHERE id=?", (sid,)).fetchone()
    return dataset_row(row) if row else None


def put_dataset(item: Dataset) -> None:
    with _lock:
        db().execute(
            """
            INSERT INTO datasets (
              id, kind, tab, status, sandbox_id, user_id, session_id, message_id, message_ids, snapshot, directory,
              skill_name, skill_content, title, prompt, domain, scale, detail, alive, created_at
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET
              kind=excluded.kind, tab=excluded.tab, status=excluded.status,
              sandbox_id=excluded.sandbox_id, user_id=excluded.user_id, session_id=excluded.session_id,
              message_id=excluded.message_id, message_ids=excluded.message_ids, snapshot=excluded.snapshot,
              directory=excluded.directory, skill_name=excluded.skill_name,
              skill_content=excluded.skill_content, title=excluded.title,
              prompt=excluded.prompt, domain=excluded.domain, scale=excluded.scale,
              detail=excluded.detail, alive=excluded.alive, created_at=excluded.created_at
            """,
            (
                item.id,
                item.kind,
                item.tab,
                item.status,
                item.sandboxId,
                item.userId,
                item.sessionId,
                item.messageId,
                dump(item.messageIds),
                item.snapshot,
                item.directory,
                item.skillName,
                item.skillContent,
                item.title,
                item.prompt,
                item.domain,
                item.scale,
                item.detail,
                None if item.alive is None else int(item.alive),
                item.createdAt,
            ),
        )
        save()


def count_datasets() -> int:
    with _lock:
        row = db().execute("SELECT COUNT(*) AS n FROM datasets").fetchone()
    return int(row["n"]) if row else 0


def put_pack(sid: str, providers: dict, keys: dict[str, str]) -> None:
    if not providers:
        return
    payload = {"providers": providers, "keys": keys, "capturedAt": clock.iso()}
    with _lock:
        db().execute("UPDATE datasets SET provider_pack=? WHERE id=?", (dump(payload), sid))
        save()


def pack_of(sid: str) -> tuple[dict, dict[str, str]] | None:
    with _lock:
        row = db().execute("SELECT provider_pack FROM datasets WHERE id=?", (sid,)).fetchone()
    if row is None:
        return None
    return as_pack(row["provider_pack"])


def reject_dataset(sid: str) -> Dataset | None:
    item = get_dataset(sid)
    if item is None:
        return None
    item.status = "rejected"
    put_dataset(item)
    return item


def review_dataset(sid: str, action: str) -> Dataset | None:
    item = get_dataset(sid)
    if item is None:
        return None
    if action == "approve":
        item.status = "active"
        item.tab = "view"
    else:
        item.status = "rejected"
    put_dataset(item)
    return item


def mark_alive(sid: str, alive: bool) -> None:
    with _lock:
        db().execute("UPDATE datasets SET alive=? WHERE id=?", (int(alive), sid))
        save()


def put_job(job: Job, next_run: str | None = None) -> None:
    with _lock:
        db().execute(
            """
            INSERT INTO jobs (
              id, suite, dataset_ids, dataset_names, models, schedule_kind, schedule_at,
              schedule_cron, schedule_zone, status, next_run_at, created_at, error, play
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET
              suite=excluded.suite, dataset_ids=excluded.dataset_ids,
              dataset_names=excluded.dataset_names, models=excluded.models,
              schedule_kind=excluded.schedule_kind, schedule_at=excluded.schedule_at,
              schedule_cron=excluded.schedule_cron, schedule_zone=excluded.schedule_zone,
              status=excluded.status, next_run_at=excluded.next_run_at,
              created_at=excluded.created_at, error=excluded.error, play=excluded.play
            """,
            (
                job.id,
                job.suite,
                dump(job.datasetIds),
                dump(job.datasetNames),
                dump([item.model_dump() for item in job.models]),
                job.schedule.kind,
                job.schedule.at,
                job.schedule.cron,
                job.schedule.zone,
                job.status,
                next_run,
                job.createdAt,
                job.error,
                job.play,
            ),
        )
        save()


def set_job(jid: str, **fields: object) -> Job | None:
    if not fields:
        return get_job(jid)
    cols = []
    vals: list[object] = []
    mapping = {
        "status": "status",
        "error": "error",
        "next_run_at": "next_run_at",
    }
    for key, value in fields.items():
        col = mapping.get(key)
        if not col:
            continue
        cols.append(f"{col}=?")
        vals.append(value)
    if not cols:
        return get_job(jid)
    vals.append(jid)
    with _lock:
        db().execute(f"UPDATE jobs SET {', '.join(cols)} WHERE id=?", vals)
        save()
    return get_job(jid)


def get_job(jid: str) -> Job | None:
    with _lock:
        row = db().execute("SELECT * FROM jobs WHERE id=?", (jid,)).fetchone()
    return job_row(row) if row else None


def list_jobs() -> list[Job]:
    with _lock:
        rows = db().execute("SELECT * FROM jobs ORDER BY created_at DESC").fetchall()
    return [job_row(row) for row in rows]


def due_jobs() -> list[Job]:
    stamp = clock.iso()
    with _lock:
        rows = db().execute(
            """
            SELECT * FROM jobs
            WHERE status='scheduled' AND next_run_at IS NOT NULL AND next_run_at<=?
            ORDER BY next_run_at ASC
            """,
            (stamp,),
        ).fetchall()
    return [job_row(row) for row in rows]


def put_run(run: Run) -> None:
    with _lock:
        db().execute(
            """
            INSERT INTO runs (
              id, job_id, dataset_id, message_id, model, suite, status, clone_sandbox_id, session_id,
              started_at, ended_at, error, metrics
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET
              status=excluded.status, clone_sandbox_id=excluded.clone_sandbox_id,
              session_id=excluded.session_id, started_at=excluded.started_at,
              ended_at=excluded.ended_at, error=excluded.error, metrics=excluded.metrics
            """,
            (
                run.id,
                run.jobId,
                run.datasetId,
                run.messageId,
                dump(run.model.model_dump()),
                run.suite,
                run.status,
                run.cloneSandboxId,
                run.sessionId,
                run.startedAt,
                run.endedAt,
                run.error,
                dump(run.metrics.model_dump(exclude_none=True)) if run.metrics else None,
            ),
        )
        save()


def list_runs(jid: str) -> list[Run]:
    with _lock:
        rows = db().execute(
            "SELECT * FROM runs WHERE job_id=? ORDER BY started_at IS NULL, started_at, id",
            (jid,),
        ).fetchall()
    return [run_row(row) for row in rows]


def all_runs() -> list[Run]:
    with _lock:
        rows = db().execute(
            """
            SELECT * FROM runs
            ORDER BY COALESCE(ended_at, started_at, id) DESC, id DESC
            """
        ).fetchall()
        names = {
            row["id"]: row["title"] or row["skill_name"] or row["id"]
            for row in db().execute("SELECT id, title, skill_name FROM datasets").fetchall()
        }
    out: list[Run] = []
    for row in rows:
        item = run_row(row)
        out.append(item.model_copy(update={"datasetName": names.get(item.datasetId) or item.datasetId}))
    return out


KIND_SQL = "COALESCE(datasets.kind, CASE WHEN runs.suite = 'builtin' THEN 'evalscope' ELSE runs.suite END)"


def kind_of(row: sqlite3.Row) -> str | None:
    value = row["dataset_kind"] if "dataset_kind" in row.keys() else None
    if value in ("domain", "skillsbench", "evalscope"):
        return value
    if row["suite"] == "builtin":
        return "evalscope"
    if row["suite"] in ("domain", "skillsbench"):
        return row["suite"]
    return None


def find_runs(kind: str | None = None, page: int = 1, limit: int = 20) -> tuple[list[Run], int]:
    offset = (max(page, 1) - 1) * limit
    where = ""
    args: list[object] = []
    if kind:
        where = f"WHERE {KIND_SQL} = ?"
        args.append(kind)
    with _lock:
        count = db().execute(
            f"""
            SELECT COUNT(*) AS n
            FROM runs
            LEFT JOIN datasets ON datasets.id = runs.dataset_id
            {where}
            """,
            args,
        ).fetchone()
        rows = db().execute(
            f"""
            SELECT runs.*, datasets.kind AS dataset_kind, datasets.title AS dataset_title,
                   datasets.skill_name AS dataset_skill
            FROM runs
            LEFT JOIN datasets ON datasets.id = runs.dataset_id
            {where}
            ORDER BY COALESCE(runs.ended_at, runs.started_at, runs.id) DESC, runs.id DESC
            LIMIT ? OFFSET ?
            """,
            (*args, limit, offset),
        ).fetchall()
    total = int(count["n"]) if count else 0
    items: list[Run] = []
    for row in rows:
        item = run_row(row)
        name = row["dataset_title"] or row["dataset_skill"] or item.datasetId
        items.append(item.model_copy(update={"datasetName": name, "datasetKind": kind_of(row)}))
    return items, total


def get_run(rid: str) -> Run | None:
    with _lock:
        row = db().execute("SELECT * FROM runs WHERE id=?", (rid,)).fetchone()
    return run_row(row) if row else None


def stats_row(row: sqlite3.Row) -> Stat:
    return Stat(
        id=row["id"],
        runId=row["run_id"],
        jobId=row["job_id"],
        datasetId=row["dataset_id"],
        sessionId=row["session_id"],
        modelId=row["model_id"],
        provider=row["provider"],
        toolCallCount=row["tool_call_count"],
        toolErrorCount=row["tool_error_count"],
        subagentCount=row["subagent_count"],
        inputTokens=row["input_tokens"],
        outputTokens=row["output_tokens"],
        totalTokens=row["total_tokens"],
        totalDurationSeconds=row["total_duration_seconds"],
        createdAt=row["created_at"],
    )


def put_stats(item: Stat) -> None:
    with _lock:
        db().execute(
            """
            INSERT INTO session_stats (
              id, run_id, job_id, dataset_id, session_id, model_id, provider,
              tool_call_count, tool_error_count, subagent_count, input_tokens,
              output_tokens, total_tokens, total_duration_seconds, created_at
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(run_id) DO UPDATE SET
              id=excluded.id,
              job_id=excluded.job_id,
              dataset_id=excluded.dataset_id,
              session_id=excluded.session_id,
              model_id=excluded.model_id,
              provider=excluded.provider,
              tool_call_count=excluded.tool_call_count,
              tool_error_count=excluded.tool_error_count,
              subagent_count=excluded.subagent_count,
              input_tokens=excluded.input_tokens,
              output_tokens=excluded.output_tokens,
              total_tokens=excluded.total_tokens,
              total_duration_seconds=excluded.total_duration_seconds,
              created_at=excluded.created_at
            """,
            (
                item.id,
                item.runId,
                item.jobId,
                item.datasetId,
                item.sessionId,
                item.modelId,
                item.provider,
                item.toolCallCount,
                item.toolErrorCount,
                item.subagentCount,
                item.inputTokens,
                item.outputTokens,
                item.totalTokens,
                item.totalDurationSeconds,
                item.createdAt,
            ),
        )
        save()


def get_stats(rid: str) -> Stat | None:
    with _lock:
        row = db().execute("SELECT * FROM session_stats WHERE run_id=?", (rid,)).fetchone()
    return stats_row(row) if row else None


def latest_exec(jid: str | None = None) -> sqlite3.Row | None:
    with _lock:
        row = db().execute(
            """
            SELECT * FROM eval_executions
            WHERE suite='builtin' AND status='done'
              AND (? IS NULL OR job_id=?)
            ORDER BY COALESCE(ended_at, created_at) DESC, id DESC
            LIMIT 1
            """,
            (jid, jid),
        ).fetchone()
    return row


def list_scores(eid: str) -> list[sqlite3.Row]:
    with _lock:
        rows = db().execute(
            "SELECT * FROM eval_dataset_scores WHERE execution_id=? ORDER BY dataset_id",
            (eid,),
        ).fetchall()
    return list(rows)


def put_exec(
    eid: str,
    jid: str,
    task: str,
    suite: str,
    status: str,
    models: list[object],
    created: str,
    started: str | None = None,
    ended: str | None = None,
    agent: str | None = None,
    mode: str | None = None,
    error: str | None = None,
) -> None:
    with _lock:
        db().execute(
            """
            INSERT INTO eval_executions (
              id, job_id, evalscope_task_id, suite, status, agent_id, skill_mode,
              models, started_at, ended_at, error, created_at
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET
              job_id=excluded.job_id,
              evalscope_task_id=excluded.evalscope_task_id,
              suite=excluded.suite,
              status=excluded.status,
              agent_id=excluded.agent_id,
              skill_mode=excluded.skill_mode,
              models=excluded.models,
              started_at=excluded.started_at,
              ended_at=excluded.ended_at,
              error=excluded.error,
              created_at=excluded.created_at
            """,
            (eid, jid, task, suite, status, agent, mode, dump(models), started, ended, error, created),
        )
        save()


def wipe_scores(eid: str) -> None:
    with _lock:
        db().execute("DELETE FROM eval_dataset_scores WHERE execution_id=?", (eid,))
        save()


def put_score(
    sid: str,
    eid: str,
    mid: str,
    name: str,
    provider: str,
    did: str,
    score: float | None,
    n: int | None,
    metric: str | None = "accuracy",
) -> None:
    with _lock:
        db().execute(
            """
            INSERT INTO eval_dataset_scores (
              id, execution_id, model_id, model_name, provider, dataset_id, score, n, metric
            ) VALUES (?,?,?,?,?,?,?,?,?)
            ON CONFLICT(execution_id, provider, model_id, dataset_id) DO UPDATE SET
              id=excluded.id,
              model_name=excluded.model_name,
              score=excluded.score,
              n=excluded.n,
              metric=excluded.metric
            """,
            (sid, eid, mid, name, provider, did, score, n, metric),
        )
        save()


def list_execs(suite: str) -> list[sqlite3.Row]:
    with _lock:
        rows = db().execute(
            """
            SELECT * FROM eval_executions
            WHERE suite=? AND status='done'
            ORDER BY COALESCE(ended_at, created_at) DESC, id DESC
            """,
            (suite,),
        ).fetchall()
    return list(rows)


def by_task(task: str) -> sqlite3.Row | None:
    with _lock:
        row = db().execute(
            "SELECT * FROM eval_executions WHERE evalscope_task_id=?",
            (task,),
        ).fetchone()
    return row


def get_exec(eid: str) -> sqlite3.Row | None:
    with _lock:
        row = db().execute("SELECT * FROM eval_executions WHERE id=?", (eid,)).fetchone()
    return row


def job_execs(jid: str) -> list[sqlite3.Row]:
    with _lock:
        rows = db().execute(
            """
            SELECT * FROM eval_executions
            WHERE job_id=?
            ORDER BY COALESCE(ended_at, created_at) DESC, id DESC
            """,
            (jid,),
        ).fetchall()
    return list(rows)


def set_exec(eid: str, **fields: object) -> sqlite3.Row | None:
    if not fields:
        return get_exec(eid)
    cols = []
    vals: list[object] = []
    mapping = {
        "status": "status",
        "error": "error",
        "ended_at": "ended_at",
        "started_at": "started_at",
    }
    for key, value in fields.items():
        col = mapping.get(key)
        if not col:
            continue
        cols.append(f"{col}=?")
        vals.append(value)
    if not cols:
        return get_exec(eid)
    vals.append(eid)
    with _lock:
        db().execute(f"UPDATE eval_executions SET {', '.join(cols)} WHERE id=?", vals)
        save()
    return get_exec(eid)


def list_cases(eid: str) -> list[sqlite3.Row]:
    with _lock:
        rows = db().execute(
            "SELECT * FROM eval_case_scores WHERE execution_id=? ORDER BY case_id",
            (eid,),
        ).fetchall()
    return list(rows)


def wipe_cases(eid: str) -> None:
    with _lock:
        db().execute("DELETE FROM eval_case_scores WHERE execution_id=?", (eid,))
        save()


def put_case(
    sid: str,
    eid: str,
    mid: str,
    name: str,
    provider: str,
    cid: str,
    score: float | None,
) -> None:
    with _lock:
        db().execute(
            """
            INSERT INTO eval_case_scores (
              id, execution_id, model_id, model_name, provider, case_id, score
            ) VALUES (?,?,?,?,?,?,?)
            ON CONFLICT(execution_id, provider, model_id, case_id) DO UPDATE SET
              id=excluded.id,
              model_name=excluded.model_name,
              score=excluded.score
            """,
            (sid, eid, mid, name, provider, cid, score),
        )
        save()
def cfg_row(row: sqlite3.Row) -> ModelCfg:
    key = row["api_key"]
    return ModelCfg(
        id=row["id"],
        name=row["name"],
        modelId=row["model_id"],
        apiUrl=row["api_url"],
        hasKey=bool(isinstance(key, str) and key),
        createdAt=row["created_at"],
    )


def list_cfgs() -> list[ModelCfg]:
    with _lock:
        rows = db().execute("SELECT * FROM eval_models ORDER BY created_at DESC").fetchall()
    return [cfg_row(row) for row in rows]


def get_cfg(cid: str) -> ModelCfg | None:
    with _lock:
        row = db().execute("SELECT * FROM eval_models WHERE id=?", (cid,)).fetchone()
    return cfg_row(row) if row else None


def secret_of(cid: str) -> str | None:
    with _lock:
        row = db().execute("SELECT api_key FROM eval_models WHERE id=?", (cid,)).fetchone()
    if row is None:
        return None
    key = row["api_key"]
    return key if isinstance(key, str) and key else None


def put_cfg(cid: str, name: str, mid: str, url: str, key: str | None, created: str) -> ModelCfg:
    with _lock:
        db().execute(
            """
            INSERT INTO eval_models (id, name, model_id, api_url, api_key, created_at)
            VALUES (?,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET
              name=excluded.name,
              model_id=excluded.model_id,
              api_url=excluded.api_url,
              api_key=excluded.api_key
            """,
            (cid, name, mid, url, key, created),
        )
        save()
    item = get_cfg(cid)
    if item is None:
        raise RuntimeError("eval model missing after save")
    return item


def drop_cfg(cid: str) -> bool:
    with _lock:
        cur = db().execute("DELETE FROM eval_models WHERE id=?", (cid,))
        save()
    return cur.rowcount > 0
