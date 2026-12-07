import pytest
from app.seed import ROWS


def test_list_view(client):
    res = client.get("/api/v1/eval/datasets", params={"kind": "view"})
    assert res.status_code == 200
    ids = [row["id"] for row in res.json()["items"]]
    assert "view-1" in ids
    assert "review-1" not in ids
    row = next(item for item in res.json()["items"] if item["id"] == "view-1")
    assert row["sandboxId"]
    assert row["snapshot"]
    assert row["hasProviders"] is False
    assert row["providerIds"] == []


def test_dataset_list_hides_provider_keys(client):
    from app import store

    store.put_pack(
        "view-1",
        {"openai": {"name": "openai", "models": {"qwen": {"name": "Qwen"}}}},
        {"openai": "sk-secret"},
    )
    res = client.get("/api/v1/eval/datasets", params={"kind": "view"})
    assert res.status_code == 200
    assert "sk-secret" not in res.text
    row = next(item for item in res.json()["items"] if item["id"] == "view-1")
    assert row["hasProviders"] is True
    assert "openai" in row["providerIds"]
    assert "keys" not in row
    assert "provider_pack" not in row


def test_reject_dataset(client):
    res = client.delete("/api/v1/eval/datasets/view-3")
    assert res.status_code == 200
    ids = [row["id"] for row in client.get("/api/v1/eval/datasets").json()["items"]]
    assert "view-3" not in ids


def test_create_domain_job_requires_snapshot(client):
    res = client.post(
        "/api/v1/eval/jobs",
        json={
            "suite": "domain",
            "datasetIds": ["view-no-snap"],
            "models": [{"id": "qwen", "name": "Qwen", "provider": "openai"}],
            "mode": "later",
            "cron": "0 0 * * *",
        },
    )
    assert res.status_code == 400
    assert res.json()["message"]


def test_create_and_list_job(client):
    res = client.post(
        "/api/v1/eval/jobs",
        json={
            "suite": "domain",
            "datasetIds": ["view-1"],
            "models": [{"id": "qwen", "name": "Qwen", "provider": "openai"}],
            "mode": "later",
            "cron": "0 0 * * *",
        },
    )
    assert res.status_code == 201
    job = res.json()["job"]
    assert job["suite"] == "domain"
    assert job["cron"] == "0 0 * * *"
    assert job["play"] == "call"
    listed = client.get("/api/v1/eval/jobs").json()["items"]
    assert any(item["id"] == job["id"] for item in listed)


def test_create_domain_job_with_node_play(client):
    res = client.post(
        "/api/v1/eval/jobs",
        json={
            "suite": "domain",
            "datasetIds": ["view-1"],
            "models": [{"id": "qwen", "name": "Qwen", "provider": "openai"}],
            "mode": "later",
            "cron": "0 0 * * *",
            "play": "node",
        },
    )
    assert res.status_code == 201
    job = res.json()["job"]
    assert job["play"] == "node"
    stored = client.get(f"/api/v1/eval/jobs/{job['id']}").json()["job"]
    assert stored["play"] == "node"


def test_list_runs_after_job_finishes(client):
    from app.schemas import Metrics, ModelRef, Run
    from app.store import put_run

    res = client.post(
        "/api/v1/eval/jobs",
        json={
            "suite": "domain",
            "datasetIds": ["view-1"],
            "models": [{"id": "qwen", "name": "Qwen", "provider": "openai"}],
            "mode": "later",
            "cron": "0 0 * * *",
        },
    )
    job = res.json()["job"]
    put_run(
        Run(
            id="run-listed",
            jobId=job["id"],
            datasetId="view-1",
            model=ModelRef(id="qwen", name="Qwen", provider="openai"),
            suite="domain",
            status="done",
            startedAt="2026-12-02T10:00:00+08:00",
            endedAt="2026-12-02T10:05:00+08:00",
            metrics=Metrics(toolCalls=3, toolErrorCount=1),
        )
    )
    empty_job = client.post(
        "/api/v1/eval/jobs",
        json={
            "suite": "domain",
            "datasetIds": ["view-2"],
            "models": [{"id": "qwen", "name": "Qwen", "provider": "openai"}],
            "mode": "later",
            "cron": "0 0 * * *",
        },
    )
    assert empty_job.status_code == 201
    items = client.get("/api/v1/eval/runs").json()["items"]
    row = next(item for item in items if item["id"] == "run-listed")
    assert row["id"] == "run-listed"
    assert row["jobId"] == job["id"]
    assert row["datasetId"] == "view-1"
    assert row["datasetName"] == "根据需求文档生成登录模块测试用例"
    assert row["datasetKind"] == "domain"
    assert row["status"] == "done"
    assert row["metrics"]["toolErrorCount"] == 1
    assert all(item["jobId"] != empty_job.json()["job"]["id"] for item in items)


def test_list_runs_default_page(client):
    from app.store import all_runs

    body = client.get("/api/v1/eval/runs").json()
    rows = all_runs()
    assert body["page"] == 1
    assert body["limit"] == 20
    assert body["kind"] is None
    assert body["total"] == len(rows)
    assert len(body["items"]) == min(20, len(rows))
    assert body["items"][0]["id"] == rows[0].id


def test_list_runs_pages_by_kind(client):
    from app.schemas import ModelRef, Run
    from app.store import put_run

    model = ModelRef(id="qwen", name="Qwen", provider="openai")
    domain = client.post(
        "/api/v1/eval/jobs",
        json={
            "suite": "domain",
            "datasetIds": ["view-1"],
            "models": [{"id": "qwen", "name": "Qwen", "provider": "openai"}],
            "mode": "later",
            "cron": "0 0 * * *",
        },
    ).json()["job"]
    skills = client.post(
        "/api/v1/eval/jobs",
        json={
            "suite": "skillsbench",
            "datasetIds": ["sb-1"],
            "models": [{"id": "qwen", "name": "Qwen", "provider": "openai"}],
            "mode": "later",
            "cron": "0 0 * * *",
        },
    ).json()["job"]
    builtin = client.post(
        "/api/v1/eval/jobs",
        json={
            "suite": "builtin",
            "models": [{"id": "qwen", "name": "Qwen", "provider": "openai"}],
            "mode": "later",
            "cron": "0 0 * * *",
        },
    ).json()["job"]
    for i, stamp in enumerate(("2026-12-04T12:00:03+08:00", "2026-12-04T12:00:02+08:00", "2026-12-04T12:00:01+08:00")):
        put_run(
            Run(
                id=f"run-page-{i}",
                jobId=domain["id"],
                datasetId="view-1",
                model=model,
                suite="domain",
                status="done",
                startedAt=stamp,
                endedAt=stamp,
            )
        )
    put_run(
        Run(
            id="run-kind-sb",
            jobId=skills["id"],
            datasetId="sb-1",
            model=model,
            suite="skillsbench",
            status="done",
            startedAt="2026-12-04T13:00:00+08:00",
            endedAt="2026-12-04T13:00:00+08:00",
        )
    )
    put_run(
        Run(
            id="run-kind-es",
            jobId=builtin["id"],
            datasetId="es-1",
            model=model,
            suite="builtin",
            status="done",
            startedAt="2026-12-04T14:00:00+08:00",
            endedAt="2026-12-04T14:00:00+08:00",
        )
    )
    put_run(
        Run(
            id="run-kind-es-orphan",
            jobId=builtin["id"],
            datasetId="missing-es",
            model=model,
            suite="builtin",
            status="done",
            startedAt="2026-12-04T14:00:01+08:00",
            endedAt="2026-12-04T14:00:01+08:00",
        )
    )
    page1 = client.get("/api/v1/eval/runs", params={"kind": "domain", "page": 1, "limit": 2}).json()
    page2 = client.get("/api/v1/eval/runs", params={"kind": "domain", "page": 2, "limit": 2}).json()
    assert page1["kind"] == "domain"
    assert page1["page"] == 1
    assert page1["limit"] == 2
    assert page1["total"] == page2["total"]
    assert page1["total"] >= 3
    assert [row["id"] for row in page1["items"]] == ["run-page-0", "run-page-1"]
    assert page2["items"][0]["id"] == "run-page-2"
    assert all(row["datasetKind"] == "domain" for row in page1["items"] + page2["items"])
    skills_body = client.get("/api/v1/eval/runs", params={"kind": "skillsbench"}).json()
    assert [row["id"] for row in skills_body["items"]] == ["run-kind-sb"]
    assert skills_body["items"][0]["datasetKind"] == "skillsbench"
    evalscope = client.get("/api/v1/eval/runs", params={"kind": "evalscope"}).json()
    assert [row["id"] for row in evalscope["items"]] == ["run-kind-es-orphan", "run-kind-es"]
    assert {row["datasetKind"] for row in evalscope["items"]} == {"evalscope"}


def test_list_runs_rejects_unknown_kind(client):
    res = client.get("/api/v1/eval/runs", params={"kind": "trace"})
    assert res.status_code == 422


def test_builtin_run_starts(client, monkeypatch):
    from app.services import scheduler

    seen = []
    monkeypatch.setattr(scheduler, "spawn", lambda job: seen.append(job.id))
    res = client.post(
        "/api/v1/eval/jobs",
        json={
            "suite": "builtin",
            "models": [{"id": "qwen", "name": "Qwen", "provider": "openai"}],
            "mode": "later",
            "cron": "0 0 * * *",
        },
    )
    assert res.status_code == 201
    jid = res.json()["job"]["id"]
    run = client.post(f"/api/v1/eval/jobs/{jid}/run")
    assert run.status_code == 200
    assert run.json()["job"]["status"] == "running"
    assert seen == [jid]


def test_seed_has_domain_fields():
    row = next(item for item in ROWS if item.id == "view-1")
    assert row.sandboxId
    assert row.sessionId
    assert row.snapshot
    assert row.prompt


def test_seed_has_live_sort_trace():
    row = next(item for item in ROWS if item.id == "view-sort")
    assert row.sandboxId == "363d611a-ea53-4894-bada-bde3a66a8f7d"
    assert row.sessionId == "ses_dc4b5b746ffeKKxBOW9cf3JHBj"
    assert row.messageId == "msg_23b4a85a5001woA6GhO22AFik0"
    assert row.userId == "mock-841jjc"
    assert row.prompt == "生成排序算法"
    assert row.tab == "view"
    assert row.status == "active"
    assert row.snapshot == "19b5371eb0d8e0487260baa5ff874c61e3b7dd1e"
    assert row.directory == "/app/biaobai"


def test_seed_overwrites_existing_snapshot(db):
    from app import store
    from app.seed import ROWS, seed

    row = next(item for item in ROWS if item.id == "view-sort")
    store.put_dataset(row.model_copy(update={"snapshot": None}))
    assert store.get_dataset("view-sort").snapshot is None
    seed()
    assert store.get_dataset("view-sort").snapshot == row.snapshot


def test_tick_spawns_builtin(client, monkeypatch):
    from app import store
    from app.services import scheduler

    seen = []
    monkeypatch.setattr(scheduler, "spawn", lambda job: seen.append(job.id))
    res = client.post(
        "/api/v1/eval/jobs",
        json={
            "suite": "builtin",
            "models": [{"id": "qwen", "name": "Qwen", "provider": "openai"}],
            "mode": "later",
            "cron": "0 0 * * *",
        },
    )
    jid = res.json()["job"]["id"]
    store.set_job(jid, next_run_at="2020-01-01T00:00:00+08:00")
    scheduler.tick()
    assert seen == [jid]
    job = store.get_job(jid)
    assert job.status == "scheduled"
    assert job.schedule.cron == "0 0 * * *"


def test_tick_spawns_skillsbench(client, monkeypatch):
    from app import store
    from app.services import scheduler

    seen = []
    monkeypatch.setattr(scheduler, "spawn", lambda job: seen.append(job.id))
    res = client.post(
        "/api/v1/eval/jobs",
        json={
            "suite": "skillsbench",
            "datasetIds": ["sb-1"],
            "models": [{"id": "qwen", "name": "Qwen", "provider": "openai"}],
            "mode": "later",
            "at": "2020-01-01T00:00:00+08:00",
        },
    )
    jid = res.json()["job"]["id"]
    store.set_job(jid, next_run_at="2020-01-01T00:00:00+08:00")
    scheduler.tick()
    assert seen == [jid]
    job = store.get_job(jid)
    assert job.status == "scheduled"


def test_now_domain_job_marks_running(client, monkeypatch):
    from app.services import scheduler

    seen = []
    monkeypatch.setattr(scheduler, "spawn", lambda job: seen.append(job.id))
    res = client.post(
        "/api/v1/eval/jobs",
        json={
            "suite": "domain",
            "datasetIds": ["view-1"],
            "models": [{"id": "qwen", "name": "Qwen", "provider": "openai"}],
            "mode": "now",
        },
    )
    assert res.status_code == 201
    job = res.json()["job"]
    assert job["status"] == "running"
    assert seen == [job["id"]]


def test_later_domain_job_does_not_spawn(client, monkeypatch):
    from app.services import scheduler

    seen = []
    monkeypatch.setattr(scheduler, "spawn", lambda job: seen.append(job.id))
    res = client.post(
        "/api/v1/eval/jobs",
        json={
            "suite": "domain",
            "datasetIds": ["view-1"],
            "models": [{"id": "qwen", "name": "Qwen", "provider": "openai"}],
            "mode": "later",
            "cron": "0 0 * * *",
        },
    )
    assert res.status_code == 201
    assert res.json()["job"]["status"] == "scheduled"
    assert seen == []


def test_now_builtin_job_marks_running(client, monkeypatch):
    from app.services import scheduler

    seen = []
    monkeypatch.setattr(scheduler, "spawn", lambda job: seen.append(job.id))
    res = client.post(
        "/api/v1/eval/jobs",
        json={
            "suite": "builtin",
            "models": [{"id": "qwen", "name": "Qwen", "provider": "openai"}],
            "mode": "now",
        },
    )
    assert res.status_code == 201
    job = res.json()["job"]
    assert job["status"] == "running"
    assert seen == [job["id"]]


def test_domain_results_empty(client):
    res = client.post(
        "/api/v1/eval/jobs",
        json={
            "suite": "domain",
            "datasetIds": ["view-1"],
            "models": [{"id": "qwen", "name": "Qwen", "provider": "openai"}],
            "mode": "later",
            "cron": "0 0 * * *",
        },
    )
    jid = res.json()["job"]["id"]
    out = client.get("/api/v1/eval/results", params={"jobId": jid})
    assert out.status_code == 200
    body = out.json()
    assert body["jobId"] == jid
    assert body["suite"] == "domain"
    assert body["runs"] == []


def test_builtin_results_empty_job(client):
    res = client.post(
        "/api/v1/eval/jobs",
        json={
            "suite": "builtin",
            "models": [{"id": "qwen", "name": "Qwen", "provider": "openai"}],
            "mode": "later",
            "cron": "0 0 * * *",
        },
    )
    jid = res.json()["job"]["id"]
    out = client.get("/api/v1/eval/results", params={"jobId": jid})
    assert out.status_code == 200
    body = out.json()
    assert body["jobId"] == jid
    assert body["suite"] == "builtin"
    assert body["report"] is None


def test_builtin_results_latest(client):
    out = client.get("/api/v1/eval/results")
    assert out.status_code == 200
    report = out.json()["report"]
    assert report["suite"] == "builtin"
    assert report["jobId"] == "job-builtin-demo"
    assert [row["id"] for row in report["models"]] == ["qwen3-32b", "deepseek-v3", "glm-4.6"]


def test_builtin_results_job_filter(client):
    hit = client.get("/api/v1/eval/results", params={"jobId": "job-builtin-demo"})
    assert hit.status_code == 200
    assert hit.json()["report"]["jobId"] == "job-builtin-demo"
    miss = client.get("/api/v1/eval/results", params={"jobId": "nope"})
    assert miss.status_code == 404


def test_builtin_results_null_not_zero(client):
    report = client.get("/api/v1/eval/results").json()["report"]
    qwen = next(row for row in report["models"] if row["id"] == "qwen3-32b")
    aime = next(row for row in qwen["datasets"] if row["id"] == "aime26")
    assert aime["score"] is None
    assert aime["n"] == 0
    assert qwen["dimensions"]["math"] == 64.0
    deep = next(row for row in report["models"] if row["id"] == "deepseek-v3")
    assert deep["dimensions"]["instruction"] is None
    ifeval = next(row for row in deep["datasets"] if row["id"] == "ifeval")
    assert ifeval["score"] is None
    assert ifeval["n"] == 0


def test_builtin_results_overall_mean(client):
    report = client.get("/api/v1/eval/results").json()["report"]
    qwen = next(row for row in report["models"] if row["id"] == "qwen3-32b")
    deep = next(row for row in report["models"] if row["id"] == "deepseek-v3")
    glm = next(row for row in report["models"] if row["id"] == "glm-4.6")
    assert qwen["overall"] == 71.0
    assert deep["overall"] == pytest.approx(79.5)
    assert glm["overall"] == pytest.approx(72.6)
    dims = [val for val in deep["dimensions"].values() if val is not None]
    assert deep["overall"] == pytest.approx(sum(dims) / len(dims))


def test_skillsbench_results_stub(client):
    res = client.post(
        "/api/v1/eval/jobs",
        json={
            "suite": "skillsbench",
            "datasetIds": ["sb-1"],
            "models": [{"id": "qwen", "name": "Qwen", "provider": "openai"}],
            "mode": "later",
            "cron": "0 0 * * *",
        },
    )
    jid = res.json()["job"]["id"]
    out = client.get("/api/v1/eval/results", params={"jobId": jid})
    assert out.status_code == 501
    assert out.json()["ok"] is False


def test_job_logs_missing(client):
    out = client.get("/api/v1/eval/jobs/nope/logs")
    assert out.status_code == 404


def test_job_logs_text(client):
    from app.trace import Trace

    res = client.post(
        "/api/v1/eval/jobs",
        json={
            "suite": "domain",
            "datasetIds": ["view-1"],
            "models": [{"id": "qwen", "name": "Qwen", "provider": "openai"}],
            "mode": "later",
            "cron": "0 0 * * *",
        },
    )
    jid = res.json()["job"]["id"]
    empty = client.get(f"/api/v1/eval/jobs/{jid}/logs")
    assert empty.status_code == 200
    assert empty.json()["text"] == ""
    Trace(jid, "run-1").info("clone start")
    Trace(jid, "run-1").error("materialize failed: 500 boom")
    body = client.get(f"/api/v1/eval/jobs/{jid}/logs").json()["text"]
    assert "clone start" in body
    assert "materialize failed: 500 boom" in body


def test_job_status_uses_latest_run_only():
    from app.schemas import ModelRef, Run
    from app.services.scheduler import job_status

    model = ModelRef(id="qwen", name="Qwen", provider="openai")
    old = Run(
        id="run-old",
        jobId="job-1",
        datasetId="view-1",
        model=model,
        suite="domain",
        status="failed",
        startedAt="2026-12-01T11:00:00+08:00",
        error="timeout",
    )
    new = Run(
        id="run-new",
        jobId="job-1",
        datasetId="view-1",
        model=model,
        suite="domain",
        status="done",
        startedAt="2026-12-01T17:32:00+08:00",
    )
    assert job_status([old, new], scheduled=False) == "done"
    assert job_status([new, old], scheduled=False) == "done"


def test_job_status_keeps_latest_failure():
    from app.schemas import ModelRef, Run
    from app.services.scheduler import job_status

    model = ModelRef(id="qwen", name="Qwen", provider="openai")
    old = Run(
        id="run-old",
        jobId="job-1",
        datasetId="view-1",
        model=model,
        suite="domain",
        status="done",
        startedAt="2026-12-01T11:00:00+08:00",
    )
    new = Run(
        id="run-new",
        jobId="job-1",
        datasetId="view-1",
        model=model,
        suite="domain",
        status="failed",
        startedAt="2026-12-01T17:32:00+08:00",
        error="timeout",
    )
    assert job_status([old, new], scheduled=False) == "failed"
