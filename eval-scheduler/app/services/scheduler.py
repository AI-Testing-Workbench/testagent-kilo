from __future__ import annotations

import asyncio
import logging
import time
import uuid
from typing import Iterable

from fastapi import HTTPException

from app import clock, store
from app.config import settings
from app.runners import domain, stub
from app.schemas import Dataset, Job, JobCreate, ModelRef, Run, Schedule, Suite
from app.services import collect
from app.services import evalscope
from app.services import skillsbench
from app.services.sandbox import Sandbox, href
from app.trace import Trace

log = logging.getLogger("eval.scheduler")

BUILTIN = [
    "mmlu",
    "gpqa_diamond",
    "super_gpqa",
    "qasc",
    "sciq",
    "ceval",
    "cmmlu",
    "gsm8k",
    "math_500",
    "aime24",
    "aime25",
    "aime26",
    "mgsm",
    "arc",
    "commonsense_qa",
    "piqa",
    "siqa",
    "logi_qa",
    "race",
    "ifeval",
    "ifbench",
    "multi_if",
]

_queue: asyncio.Queue[str] | None = None
_workers: list[asyncio.Task] = []
_tasks: set[asyncio.Task] = set()
_running: set[str] = set()
LIVE = ("queued", "cloning", "restoring", "running")
SUITES = ("domain", "builtin", "skillsbench")


def size() -> int:
    return max(1, settings().concurrency)


def uid(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:12]}"


def split_model(value: str, name: str | None = None) -> ModelRef:
    slash = value.find("/")
    if slash <= 0:
        return ModelRef(id=value, name=name or value, provider=settings().provider)
    return ModelRef(id=value[slash + 1 :], name=name or value[slash + 1 :], provider=value[:slash])


def packed(ids: list[str]) -> list[ModelRef]:
    out: list[ModelRef] = []
    for cid in ids:
        row = store.get_cfg(cid)
        if row is None:
            raise HTTPException(400, {"ok": False, "message": f"eval model not found: {cid}"})
        out.append(
            ModelRef(
                id=row.modelId,
                name=row.name or row.modelId,
                provider=settings().provider,
                apiUrl=row.apiUrl,
                apiKey=store.secret_of(cid),
            )
        )
    return out


def models_of(body: JobCreate) -> list[ModelRef]:
    if body.models:
        out = []
        for item in body.models:
            provider = item.provider or settings().provider
            out.append(
                ModelRef(
                    id=item.id,
                    name=item.name or item.id,
                    provider=provider,
                    apiUrl=item.apiUrl,
                    apiKey=item.apiKey,
                )
            )
        return out
    ids = body.modelIds or ([body.modelId] if body.modelId else [])
    names = body.modelNames
    out = []
    for index, value in enumerate(ids):
        name = names[index] if index < len(names) else None
        out.append(split_model(value, name))
    return out


def schedule_of(body: JobCreate) -> Schedule:
    if body.schedule:
        item = body.schedule
        return Schedule(kind=item.kind, at=item.at, cron=item.cron, zone=item.zone or settings().zone)
    if body.mode == "later":
        if body.cron:
            return Schedule(kind="cron", cron=body.cron, zone=settings().zone)
        if body.at:
            return Schedule(kind="at", at=body.at, zone=settings().zone)
        raise HTTPException(400, {"ok": False, "message": "no schedule"})
    return Schedule(kind="now", zone=settings().zone)


def infer_suite(body: JobCreate, rows: list[Dataset]) -> Suite:
    if body.suite:
        return body.suite
    kinds = {row.kind for row in rows}
    if kinds == {"domain"}:
        return "domain"
    if kinds == {"skillsbench"}:
        return "skillsbench"
    if kinds == {"evalscope"}:
        return "builtin"
    raise HTTPException(400, {"ok": False, "message": "mixed datasets; set suite"})


def ids_of(body: JobCreate, suite: Suite | None) -> list[str]:
    if suite == "builtin":
        return list(BUILTIN)
    values = body.datasetIds or body.datasets
    return list(dict.fromkeys(values))


def title_of(row: Dataset | None, sid: str) -> str:
    if row is None:
        return sid
    return row.title or row.skillName or sid


def resolve(sid: str, cache: dict[str, Dataset] | None = None) -> Dataset | None:
    item = store.get_dataset(sid)
    if item is not None:
        return None if item.status == "rejected" else item
    rows = cache
    if rows is None:
        listed = evalscope.listed()
        extra = skillsbench.listed()
        rows = {}
        if listed:
            rows.update({item.id: item for item in listed})
        if extra:
            rows.update({item.id: item for item in extra})
    found = rows.get(sid)
    if found is None:
        return None
    store.put_dataset(found)
    return found


def overlay(load, ids: list[str], rows: list[Dataset | None]) -> list[Dataset | None]:
    listed = load()
    cache = {item.id: item for item in listed} if listed else {}
    if not cache:
        return rows
    out: list[Dataset | None] = []
    for sid, row in zip(ids, rows):
        hit = cache.get(sid)
        if hit is None:
            out.append(row)
            continue
        store.put_dataset(hit)
        out.append(None if hit.status == "rejected" else hit)
    return out


def pull(load, ids: list[str], rows: list[Dataset | None]) -> list[Dataset | None]:
    listed = load()
    cache = {item.id: item for item in listed} if listed else {}
    if not cache:
        return rows
    return [row if row is not None else resolve(sid, cache) for sid, row in zip(ids, rows)]


def check_domain(rows: Iterable[Dataset]) -> None:
    for row in rows:
        if row.kind != "domain":
            raise HTTPException(400, {"ok": False, "message": f"{row.id} is not a domain dataset"})
        if row.status != "active":
            raise HTTPException(400, {"ok": False, "message": f"{row.id} is not active"})
        if not row.sandboxId or not row.sessionId or not row.userId:
            raise HTTPException(400, {"ok": False, "message": f"{row.id} missing sandbox fields"})
        if not row.snapshot:
            raise HTTPException(400, {"ok": False, "message": f"{row.id} has no snapshot"})


def next_run(job: Job) -> str | None:
    if job.schedule.kind == "cron" and job.schedule.cron:
        return clock.iso(clock.next_cron(job.schedule.cron))
    if job.schedule.kind == "at" and job.schedule.at:
        return clock.iso(clock.parse(job.schedule.at))
    return None


def create_job(body: JobCreate) -> Job:
    models = packed(body.evalModelIds) if body.evalModelIds else models_of(body)
    if not models:
        raise HTTPException(400, {"ok": False, "message": "no model"})
    schedule = schedule_of(body)
    hinted = body.suite
    ids = ids_of(body, hinted)
    if hinted == "builtin":
        suite: Suite = "builtin"
        names = list(BUILTIN)
    else:
        if not ids:
            raise HTTPException(400, {"ok": False, "message": "no datasets"})
        rows: list[Dataset | None] = []
        miss: list[str] = []
        for sid in ids:
            item = store.get_dataset(sid)
            if item is None:
                rows.append(None)
                miss.append(sid)
                continue
            if item.status == "rejected":
                rows.append(None)
                continue
            rows.append(item)
        fail: Exception | None = None
        if hinted in (None, "domain"):
            try:
                rows = overlay(lambda: collect.listed("active"), ids, rows)
            except Exception as err:
                fail = err
            miss = [sid for sid, row in zip(ids, rows) if row is None]
        if miss and hinted is None:
            try:
                rows = pull(evalscope.listed, ids, rows)
            except Exception as err:
                if fail is None:
                    fail = err
            miss = [sid for sid, row in zip(ids, rows) if row is None]
        if miss and hinted in (None, "skillsbench"):
            try:
                rows = pull(skillsbench.listed, ids, rows)
            except Exception as err:
                if fail is None:
                    fail = err
        found = [row for row in rows if row is not None]
        suite = infer_suite(body, found) if hinted is None else hinted
        missing = [sid for sid, row in zip(ids, rows) if row is None]
        if missing:
            if fail is not None:
                raise HTTPException(502, {"ok": False, "message": str(fail)}) from fail
            raise HTTPException(400, {"ok": False, "message": f"dataset not found: {missing[0]}"})
        if suite == "domain":
            check_domain(found)
        names = [title_of(row, sid) for sid, row in zip(ids, rows)]
    status = "pending" if schedule.kind == "now" else "scheduled"
    job = Job(
        id=uid("job"),
        suite=suite,
        datasetIds=ids,
        datasetNames=names,
        models=models,
        modelId=models[0].id,
        modelName="、".join(item.name for item in models),
        modelIds=[item.id for item in models],
        modelNames=[item.name for item in models],
        schedule=schedule,
        mode="now" if schedule.kind == "now" else "later",
        at=schedule.at,
        cron=schedule.cron,
        status=status,
        createdAt=clock.iso(),
        play="call" if suite != "domain" else (body.play or "call"),
    )
    store.put_job(job, next_run(job) if status == "scheduled" else None)
    return job


def ensure_runs(job: Job) -> list[Run]:
    existing = store.list_runs(job.id)
    live = [item for item in existing if item.status in ("queued", "cloning", "restoring", "running")]
    if live:
        return live
    out: list[Run] = []
    for sid in job.datasetIds:
        row = store.get_dataset(sid)
        mids = [mid for mid in (row.messageIds if row else []) if mid] or [None]
        for mid in mids:
            for model in job.models:
                item = Run(
                    id=uid("run"),
                    jobId=job.id,
                    datasetId=sid,
                    messageId=mid,
                    model=model,
                    suite=job.suite,
                    status="queued",
                )
                store.put_run(item)
                out.append(item)
    return out


def slot(run: Run) -> str:
    return f"{run.datasetId}:{run.messageId or ''}:{run.model.provider}/{run.model.id}"


def current_runs(runs: list[Run]) -> list[Run]:
    best: dict[str, Run] = {}
    for item in runs:
        key = slot(item)
        prev = best.get(key)
        if prev and (prev.startedAt or "") > (item.startedAt or ""):
            continue
        best[key] = item
    return list(best.values())


def job_status(runs: list[Run], scheduled: bool) -> str:
    rows = current_runs(runs)
    if any(item.status in ("queued", "cloning", "restoring", "running") for item in rows):
        return "running"
    if scheduled:
        return "scheduled"
    if rows and all(item.status == "skipped" for item in rows):
        return "done"
    if any(item.status == "failed" for item in rows):
        return "failed"
    return "done"


async def one(run: Run, box: Sandbox) -> None:
    current = store.get_run(run.id) or run
    note = Trace(current.jobId, current.id)
    if current.status in ("done", "failed", "skipped"):
        return
    job = store.get_job(current.jobId)
    if job and job.status == "cancelled":
        note.warn("cancelled")
        current.status = "skipped"
        current.error = "cancelled"
        current.endedAt = clock.iso()
        store.put_run(current)
        return
    if current.suite != "domain":
        note.warn(f"{current.suite} execution is not implemented")
        current.status = "skipped"
        current.error = f"{current.suite} execution is not implemented"
        current.endedAt = clock.iso()
        store.put_run(current)
        return
    item = store.get_dataset(current.datasetId)
    if item is None:
        note.warn("dataset not found")
        current.status = "skipped"
        current.error = "dataset not found"
        current.endedAt = clock.iso()
        store.put_run(current)
        return
    await domain.execute(current, item, current.model, box, play=job.play if job else "call")


async def worker() -> None:
    box = Sandbox()
    try:
        queued = _queue
        if queued is None:
            return
        while True:
            rid = await queued.get()
            try:
                run = store.get_run(rid)
                if run is not None:
                    await one(run, box)
            except Exception:
                log.exception("worker failed run=%s", rid)
                row = store.get_run(rid)
                if row is not None and row.status in LIVE:
                    row.status = "failed"
                    row.error = "worker crashed"
                    row.endedAt = clock.iso()
                    store.put_run(row)
            finally:
                queued.task_done()
    finally:
        await box.close()


def boot() -> None:
    global _queue
    if _queue is not None:
        return
    _queue = asyncio.Queue()
    n = size()
    log.info("domain pool size=%s", n)
    for index in range(n):
        task = asyncio.create_task(worker(), name=f"eval-worker-{index}")
        _workers.append(task)
        _tasks.add(task)
        task.add_done_callback(_tasks.discard)


def pool() -> asyncio.Queue[str]:
    boot()
    if _queue is None:
        raise RuntimeError("domain pool missing")
    return _queue


async def settle(jid: str) -> None:
    delay = max(0.01, settings().poll)
    while True:
        rows = store.list_runs(jid)
        if not any(item.status in LIVE for item in rows):
            return
        await asyncio.sleep(delay)


async def execute(job: Job) -> Job:
    _running.add(job.id)
    try:
        if job.suite == "domain":
            return await run_domain(job)
        if job.suite in ("builtin", "skillsbench"):
            return await run_eval(job)
        Trace(job.id).warn(f"{job.suite} execution is not implemented")
        raise stub.StubError(job.suite)
    finally:
        _running.discard(job.id)


async def run_domain(job: Job) -> Job:
    note = Trace(job.id)
    try:
        store.set_job(job.id, status="running", error=None)
        runs = ensure_runs(job)
        note.info(
            f"job start suite={job.suite} datasets={','.join(job.datasetIds)} "
            f"models={','.join(item.id for item in job.models)} runs={len(runs)} pool={size()}"
        )
        queued = pool()
        for item in runs:
            await queued.put(item.id)
        await settle(job.id)
        latest = store.list_runs(job.id)
        cron = job.schedule.kind == "cron"
        status = job_status(latest, scheduled=cron)
        nxt = next_run(job) if cron else None
        updated = store.set_job(job.id, status=status, next_run_at=nxt)
        note.info(f"job end status={status}")
        return updated or job
    except Exception:
        note.error("job crashed")
        if job.schedule.kind == "cron":
            store.set_job(job.id, status="scheduled", error="job crashed", next_run_at=next_run(job))
            raise
        store.set_job(job.id, status="failed", error="job crashed")
        raise


def agent_of(job: Job) -> str | None:
    if job.suite != "skillsbench":
        return None
    return (settings().image or "").strip() or "testagent:local"


def mode_of(job: Job) -> str | None:
    if job.suite != "skillsbench":
        return None
    return "with-skill"


async def wait_eval(ids: list[str]) -> None:
    delay = max(0.01, settings().poll)
    limit = max(0.01, float(settings().run_timeout))
    begin = time.monotonic()
    while True:
        rows = [store.get_exec(eid) for eid in ids]
        live = [row for row in rows if row is not None and row["status"] not in ("done", "failed")]
        if not live:
            return
        if time.monotonic() - begin >= limit:
            stamp = clock.iso()
            for row in live:
                store.set_exec(row["id"], status="failed", error="ingest timeout", ended_at=stamp)
            return
        await asyncio.sleep(delay)


async def run_eval(job: Job) -> Job:
    note = Trace(job.id)
    store.set_job(job.id, status="running", error=None)
    created: list[str] = []
    try:
        note.info(
            f"job start suite={job.suite} datasets={','.join(job.datasetIds)} "
            f"models={','.join(item.id for item in job.models)}"
        )
        if not href(settings().evalscope):
            raise RuntimeError("EVALSCOPE_BASE_URL missing")
        for model in job.models:
            eid = uid("exec")
            task = uid("task")
            stamp = clock.iso()
            store.put_exec(
                eid=eid,
                jid=job.id,
                task=task,
                suite=job.suite,
                status="running",
                models=[model.model_dump()],
                created=stamp,
                started=stamp,
                agent=agent_of(job),
                mode=mode_of(job),
            )
            created.append(eid)
            try:
                evalscope.invoke(task, evalscope.body_of(job, model))
            except Exception as err:
                log.exception("evalscope invoke failed job=%s model=%s", job.id, model.id)
                store.set_exec(eid, status="failed", error=str(err), ended_at=clock.iso())
                note.error(f"invoke failed model={model.id}: {err}")
        await wait_eval(created)
        rows = [store.get_exec(eid) for eid in created]
        cron = job.schedule.kind == "cron"
        failed = [row for row in rows if row is None or row["status"] != "done"]
        status = "scheduled" if cron else ("failed" if failed else "done")
        nxt = next_run(job) if cron else None
        err = None
        if failed:
            bits = [str(row["error"] or "failed") for row in failed if row is not None]
            err = bits[0] if bits else "eval failed"
        updated = store.set_job(job.id, status=status, error=err, next_run_at=nxt)
        note.info(f"job end status={status}")
        return updated or job
    except Exception:
        note.error("job crashed")
        stamp = clock.iso()
        for eid in created:
            row = store.get_exec(eid)
            if row is not None and row["status"] == "running":
                store.set_exec(eid, status="failed", error="job crashed", ended_at=stamp)
        if job.schedule.kind == "cron":
            store.set_job(job.id, status="scheduled", error="job crashed", next_run_at=next_run(job))
            raise
        store.set_job(job.id, status="failed", error="job crashed")
        raise


def spawn(job: Job) -> None:
    if job.id in _running:
        return
    _running.add(job.id)
    task = asyncio.create_task(execute(job), name=f"eval-job-{job.id}")
    _tasks.add(task)

    def done(item: asyncio.Task) -> None:
        _tasks.discard(item)
        _running.discard(job.id)

    task.add_done_callback(done)


def start(job: Job) -> Job:
    if job.suite not in SUITES:
        Trace(job.id).warn(f"{job.suite} execution is not implemented")
        raise HTTPException(501, {"ok": False, "message": f"{job.suite} execution is not implemented"})
    current = store.get_job(job.id) or job
    if current.status == "cancelled":
        raise HTTPException(400, {"ok": False, "message": "job cancelled"})
    if current.id in _running:
        return current
    if current.status in ("pending", "scheduled", "done", "failed"):
        current = store.set_job(current.id, status="running", error=None) or current
    spawn(current)
    return store.get_job(job.id) or current


def skip_due(job: Job) -> None:
    msg = f"{job.suite} execution is not implemented"
    Trace(job.id).warn(msg)
    if job.schedule.kind == "cron":
        store.set_job(job.id, status="scheduled", error=msg, next_run_at=next_run(job))
        return
    store.set_job(job.id, status="failed", error=msg)


def tick() -> None:
    for job in store.due_jobs():
        if job.id in _running:
            continue
        if job.suite not in SUITES:
            skip_due(job)
            continue
        spawn(job)


def reset() -> None:
    global _queue
    for task in list(_tasks):
        task.cancel()
    _workers.clear()
    _tasks.clear()
    _running.clear()
    _queue = None


async def loop() -> None:
    while True:
        try:
            tick()
        except Exception:
            log.exception("scheduler tick failed")
        await asyncio.sleep(max(1, settings().tick))


async def shutdown() -> None:
    tasks = list(_tasks)
    reset()
    if tasks:
        await asyncio.gather(*tasks, return_exceptions=True)
