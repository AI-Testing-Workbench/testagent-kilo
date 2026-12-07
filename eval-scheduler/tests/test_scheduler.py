from __future__ import annotations

import asyncio

from app import clock, store
from app.schemas import JobCreate, ModelRef


def body(ids: list[str], *, cron: str | None = None, at: str | None = None) -> JobCreate:
    return JobCreate(
        suite="domain",
        datasetIds=ids,
        models=[ModelRef(id="qwen", name="Qwen", provider="openai")],
        mode="later",
        cron=cron,
        at=at,
    )


async def wait_job(jid: str, scheduler, timeout: float = 4.0):
    loop = asyncio.get_running_loop()
    end = loop.time() + timeout
    while loop.time() < end:
        if jid in scheduler._running:
            await asyncio.sleep(0.01)
            continue
        job = store.get_job(jid)
        runs = store.list_runs(jid)
        if job and runs and job.status not in ("pending", "running"):
            return job
        await asyncio.sleep(0.01)
    raise AssertionError(f"job {jid} stuck status={store.get_job(jid)} runs={store.list_runs(jid)}")


async def fake_done(run, item, model, box, play="call"):
    run.status = "done"
    run.endedAt = clock.iso()
    store.put_run(run)
    return run


def pool(monkeypatch, n: int, fake):
    monkeypatch.setenv("EVAL_CONCURRENCY", str(n))
    from app.config import settings
    from app.runners import domain
    from app.services import collect
    from app.services import scheduler

    settings.cache_clear()
    monkeypatch.setattr(collect, "listed", lambda status=None, client=None: [])
    monkeypatch.setattr(domain, "execute", fake)
    scheduler.reset()
    scheduler.boot()
    assert scheduler.size() == n
    return scheduler


async def test_tick_runs_due_domain_job(db, monkeypatch):
    scheduler = pool(monkeypatch, 1, fake_done)
    try:
        job = scheduler.create_job(body(["view-1"], cron="0 0 * * *"))
        store.set_job(job.id, next_run_at="2020-01-01T00:00:00+08:00")
        scheduler.tick()
        out = await wait_job(job.id, scheduler)
        assert out.status == "scheduled"
        assert out.error is None
        runs = store.list_runs(job.id)
        assert len(runs) == 1
        assert runs[0].status == "done"
        assert runs[0].datasetId == "view-1"
        row = store.db().execute("SELECT next_run_at FROM jobs WHERE id=?", (job.id,)).fetchone()
        assert row["next_run_at"] > clock.iso()
    finally:
        await scheduler.shutdown()


async def test_cron_waits_until_runs_finish_before_next(db, monkeypatch):
    gate = asyncio.Event()

    async def fake(run, item, model, box, play="call"):
        await gate.wait()
        return await fake_done(run, item, model, box, play)

    scheduler = pool(monkeypatch, 1, fake)
    try:
        job = scheduler.create_job(body(["view-1"], cron="* * * * *"))
        store.set_job(job.id, next_run_at="2020-01-01T00:00:00+08:00")
        scheduler.tick()
        scheduler.tick()
        for _ in range(100):
            current = store.get_job(job.id)
            if current and current.status == "running":
                break
            await asyncio.sleep(0.01)
        assert job.id in scheduler._running
        assert store.get_job(job.id).status == "running"
        assert len(store.list_runs(job.id)) == 1
        gate.set()
        out = await wait_job(job.id, scheduler)
        assert out.status == "scheduled"
        assert len(store.list_runs(job.id)) == 1
        row = store.db().execute("SELECT next_run_at FROM jobs WHERE id=?", (job.id,)).fetchone()
        assert clock.parse(row["next_run_at"]) > clock.now()
    finally:
        gate.set()
        await scheduler.shutdown()


async def test_at_domain_job_finishes_once(db, monkeypatch):
    scheduler = pool(monkeypatch, 1, fake_done)
    try:
        job = scheduler.create_job(body(["view-1"], at="2020-01-01T00:00:00+08:00"))
        scheduler.tick()
        out = await wait_job(job.id, scheduler)
        assert out.status == "done"
        runs = store.list_runs(job.id)
        assert len(runs) == 1
        assert runs[0].status == "done"
        scheduler.tick()
        await asyncio.sleep(0.05)
        assert len(store.list_runs(job.id)) == 1
        assert store.get_job(job.id).status == "done"
    finally:
        await scheduler.shutdown()


async def test_domain_pool_caps_concurrent_runs(db, monkeypatch):
    lock = asyncio.Lock()
    active = 0
    peak = 0

    async def fake(run, item, model, box, play="call"):
        nonlocal active, peak
        async with lock:
            active += 1
            peak = max(peak, active)
        try:
            await asyncio.sleep(0.08)
            return await fake_done(run, item, model, box, play)
        finally:
            async with lock:
                active -= 1

    scheduler = pool(monkeypatch, 2, fake)
    try:
        job = scheduler.create_job(body(["view-1", "view-2", "view-3"], cron="0 0 * * *"))
        await scheduler.execute(job)
        assert peak <= 2
        assert peak == 2
        rows = store.list_runs(job.id)
        assert len(rows) == 3
        assert {item.datasetId for item in rows} == {"view-1", "view-2", "view-3"}
        assert all(item.status == "done" for item in rows)
        assert store.get_job(job.id).status == "scheduled"
    finally:
        await scheduler.shutdown()


async def test_worker_marks_live_run_failed(db, monkeypatch):
    async def fake(run, item, model, box, play="call"):
        run.status = "running"
        store.put_run(run)
        raise RuntimeError("boom")

    scheduler = pool(monkeypatch, 1, fake)
    try:
        job = scheduler.create_job(body(["view-1"], at="2020-01-01T00:00:00+08:00"))
        scheduler.tick()
        out = await wait_job(job.id, scheduler)
        assert out.status == "failed"
        runs = store.list_runs(job.id)
        assert len(runs) == 1
        assert runs[0].status == "failed"
        assert runs[0].error == "worker crashed"
    finally:
        await scheduler.shutdown()


def test_ensure_runs_expands_message_ids(db, monkeypatch):
    from app.services import collect
    from app.services import scheduler

    monkeypatch.setattr(collect, "listed", lambda status=None, client=None: [])

    row = store.get_dataset("view-1")
    assert row is not None
    store.put_dataset(row.model_copy(update={"messageIds": ["msg_a", "msg_b"]}))
    job = scheduler.create_job(
        JobCreate(
            suite="domain",
            datasetIds=["view-1"],
            models=[
                ModelRef(id="qwen", name="Qwen", provider="openai"),
                ModelRef(id="gpt", name="GPT", provider="openai"),
            ],
            mode="later",
            at="2020-01-01T00:00:00+08:00",
        )
    )
    rows = scheduler.ensure_runs(job)
    assert len(rows) == 4
    assert {(item.messageId, item.model.id) for item in rows} == {
        ("msg_a", "qwen"),
        ("msg_a", "gpt"),
        ("msg_b", "qwen"),
        ("msg_b", "gpt"),
    }


def test_create_job_loads_active_collection(db, monkeypatch):
    from app.schemas import Dataset
    from app.services import collect
    from app.services import scheduler

    item = Dataset(
        id="col-scan",
        kind="domain",
        tab="view",
        status="active",
        sandboxId="sb-1",
        userId="u-1",
        sessionId="ses-1",
        messageIds=["msg_a", "msg_b"],
        snapshot="snap",
        title="scan",
        createdAt="2020-01-01T00:00:00+08:00",
    )
    monkeypatch.setattr(collect, "listed", lambda status=None, client=None: [item] if status == "active" else [])
    job = scheduler.create_job(
        JobCreate(
            datasetIds=["col-scan"],
            models=[ModelRef(id="qwen", name="Qwen", provider="openai")],
            mode="later",
            at="2020-01-01T00:00:00+08:00",
        )
    )
    assert job.suite == "domain"
    saved = store.get_dataset("col-scan")
    assert saved is not None
    assert saved.messageIds == ["msg_a", "msg_b"]


def test_create_job_refreshes_collection_directory(db, monkeypatch):
    from app.schemas import Dataset
    from app.services import collect
    from app.services import scheduler

    stale = Dataset(
        id="col-scan",
        kind="domain",
        tab="view",
        status="active",
        sandboxId="sb-1",
        userId="u-1",
        sessionId="ses-1",
        messageIds=["msg_a"],
        snapshot="snap",
        directory="/app",
        title="scan",
        createdAt="2020-01-01T00:00:00+08:00",
    )
    store.put_dataset(stale)
    fresh = stale.model_copy(update={"directory": "/app/biaobai"})
    monkeypatch.setattr(collect, "listed", lambda status=None, client=None: [fresh] if status == "active" else [])
    job = scheduler.create_job(
        JobCreate(
            datasetIds=["col-scan"],
            models=[ModelRef(id="qwen", name="Qwen", provider="openai")],
            mode="later",
            at="2020-01-01T00:00:00+08:00",
        )
    )
    assert job.suite == "domain"
    saved = store.get_dataset("col-scan")
    assert saved is not None
    assert saved.directory == "/app/biaobai"
