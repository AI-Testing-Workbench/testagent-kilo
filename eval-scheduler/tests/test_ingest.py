REPORT = {
    "dataset_name": "mmlu",
    "model_name": "ingest-qwen",
    "num": 10,
    "primary_metric_identity": {"name": "accuracy", "aggregation": "mean", "dimensions": {}},
    "metrics": [
        {
            "identity": {"name": "accuracy", "aggregation": "mean", "dimensions": {}},
            "score": 0.8,
            "num": 10,
            "semantics": {"display_multiplier": 100},
        }
    ],
}


def make_job(client, suite="builtin", datasets=None):
    body = {
        "suite": suite,
        "models": [{"id": "ingest-qwen", "name": "ingest-qwen", "provider": "openai"}],
        "mode": "later",
        "cron": "0 0 * * *",
    }
    if datasets:
        body["datasetIds"] = datasets
    res = client.post("/api/v1/eval/jobs", json=body)
    assert res.status_code == 201
    return res.json()["job"]


def put_running(jid, task, suite="builtin", agent=None, mode=None):
    from app.store import put_exec

    put_exec(
        eid="exec-ingest-1",
        jid=jid,
        task=task,
        suite=suite,
        status="running",
        models=[{"id": "ingest-qwen", "name": "ingest-qwen", "provider": "openai"}],
        created="2026-12-06T10:00:00+08:00",
        started="2026-12-06T10:00:00+08:00",
        agent=agent,
        mode=mode,
    )


def test_ingest_writes_dataset_score(client):
    from app import store

    job = make_job(client)
    put_running(job["id"], "task-ingest-1")
    res = client.post(
        "/api/v1/eval/ingest",
        json={"task_id": "task-ingest-1", "status": "completed", "report_list": [REPORT], "cases": []},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["ok"] is True
    assert body["executionId"] == "exec-ingest-1"
    assert body["datasets"] == 1
    assert body["cases"] == 0
    row = store.get_exec("exec-ingest-1")
    assert row["status"] == "done"
    scores = store.list_scores("exec-ingest-1")
    assert len(scores) == 1
    assert scores[0]["dataset_id"] == "mmlu"
    assert scores[0]["score"] == 80.0
    assert scores[0]["n"] == 10
    assert scores[0]["metric"] == "accuracy"
    out = client.get("/api/v1/eval/results", params={"jobId": job["id"]})
    assert out.status_code == 200
    report = out.json()["report"]
    model = next(item for item in report["models"] if item["id"] == "ingest-qwen")
    mmlu = next(item for item in model["datasets"] if item["id"] == "mmlu")
    assert mmlu["score"] == 80.0
    gsm = next(item for item in model["datasets"] if item["id"] == "gsm8k")
    assert gsm["score"] is None


def test_ingest_is_idempotent(client):
    from app import store

    job = make_job(client)
    put_running(job["id"], "task-ingest-2")
    payload = {"task_id": "task-ingest-2", "status": "completed", "report_list": [REPORT], "cases": []}
    assert client.post("/api/v1/eval/ingest", json=payload).status_code == 200
    assert client.post("/api/v1/eval/ingest", json=payload).status_code == 200
    assert len(store.list_scores("exec-ingest-1")) == 1


def test_ingest_unknown_task_404(client):
    res = client.post(
        "/api/v1/eval/ingest",
        json={"task_id": "missing-task", "status": "completed", "report_list": [REPORT]},
    )
    assert res.status_code == 404


def test_ingest_invalid_status_400(client):
    job = make_job(client)
    put_running(job["id"], "task-ingest-bad")
    res = client.post(
        "/api/v1/eval/ingest",
        json={"task_id": "task-ingest-bad", "status": "running", "report_list": []},
    )
    assert res.status_code == 400


def test_ingest_skips_report_without_primary(client):
    from app import store

    job = make_job(client)
    put_running(job["id"], "task-ingest-3")
    report = {**REPORT, "primary_metric_identity": None}
    res = client.post(
        "/api/v1/eval/ingest",
        json={"task_id": "task-ingest-3", "status": "completed", "report_list": [report]},
    )
    assert res.status_code == 200
    assert res.json()["datasets"] == 0
    assert store.list_scores("exec-ingest-1") == []


def test_ingest_skips_skillsbench_dataset_row(client):
    from app import store

    job = make_job(client)
    put_running(job["id"], "task-ingest-4")
    report = {**REPORT, "dataset_name": "skillsbench"}
    res = client.post(
        "/api/v1/eval/ingest",
        json={"task_id": "task-ingest-4", "status": "completed", "report_list": [report]},
    )
    assert res.status_code == 200
    assert res.json()["datasets"] == 0
    assert store.list_scores("exec-ingest-1") == []


def test_ingest_error_still_writes(client):
    from app import store

    job = make_job(client)
    put_running(job["id"], "task-ingest-5")
    res = client.post(
        "/api/v1/eval/ingest",
        json={
            "task_id": "task-ingest-5",
            "status": "error",
            "error": "boom",
            "report_list": [REPORT],
        },
    )
    assert res.status_code == 200
    row = store.get_exec("exec-ingest-1")
    assert row["status"] == "failed"
    assert row["error"] == "boom"
    assert len(store.list_scores("exec-ingest-1")) == 1


def test_ingest_cases_for_skillsbench(client):
    from app import store

    job = make_job(client, suite="skillsbench", datasets=["sb-1"])
    put_running(job["id"], "task-ingest-sb", suite="skillsbench", agent="testagent:local", mode="with-skill")
    res = client.post(
        "/api/v1/eval/ingest",
        json={
            "task_id": "task-ingest-sb",
            "status": "completed",
            "report_list": [{**REPORT, "dataset_name": "skillsbench"}],
            "cases": [
                {"model_id": "ingest-qwen", "model_name": "ingest-qwen", "case_id": "se-login", "score": 78.0},
                {"model_id": "ingest-qwen", "model_name": "ingest-qwen", "case_id": "media-copy", "score": 0},
                {"model_id": "ingest-qwen", "model_name": "ingest-qwen", "case_id": "math-opt", "score": None},
            ],
        },
    )
    assert res.status_code == 200
    assert res.json()["datasets"] == 0
    assert res.json()["cases"] == 2
    rows = store.list_cases("exec-ingest-1")
    packed = {row["case_id"]: row["score"] for row in rows}
    assert packed["se-login"] == 78.0
    assert packed["media-copy"] == 0.0
    assert "math-opt" not in packed
    out = client.get(
        "/api/v1/eval/agent/compare",
        params={"view": "models", "agentId": "testagent:local", "suiteId": "with-skill"},
    )
    assert out.status_code == 200
    model = next(item for item in out.json()["report"]["rows"] if item["id"] == "ingest-qwen")
    assert model["domains"]["software-engineering"] == 78.0
    assert model["domains"]["media-content-production"] == 0.0
    assert model["domains"]["cybersecurity"] is None
