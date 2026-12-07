import pytest


def test_compare_default(client):
    out = client.get("/api/v1/eval/agent/compare")
    assert out.status_code == 200
    body = out.json()
    choices = body["choices"]
    assert [row["id"] for row in choices["agents"]] == ["testagent:1.0", "testagent:0.9"]
    assert [row["id"] for row in choices["models"]] == ["qwen3-32b", "deepseek-v3", "glm-4.6"]
    assert [row["id"] for row in choices["suites"]] == ["with-skill", "no-skill"]
    report = body["report"]
    assert report["view"] == "models"
    assert report["mock"] is True
    assert report["agent"]["id"] == "testagent:1.0"
    assert report["suite"]["id"] == "with-skill"
    assert [row["id"] for row in report["rows"]] == ["qwen3-32b", "deepseek-v3", "glm-4.6"]


def test_models_media_null_not_zero(client):
    out = client.get(
        "/api/v1/eval/agent/compare",
        params={"view": "models", "agentId": "testagent:0.9", "suiteId": "with-skill"},
    )
    assert out.status_code == 200
    qwen = next(row for row in out.json()["report"]["rows"] if row["id"] == "qwen3-32b")
    assert qwen["domains"]["media-content-production"] is None
    filled = [val for val in qwen["domains"].values() if val is not None]
    assert len(filled) == 7
    assert qwen["overall"] == pytest.approx(sum(filled) / len(filled))


def test_models_software_mean(client):
    out = client.get(
        "/api/v1/eval/agent/compare",
        params={"view": "models", "agentId": "testagent:1.0", "suiteId": "with-skill"},
    )
    qwen = next(row for row in out.json()["report"]["rows"] if row["id"] == "qwen3-32b")
    assert qwen["domains"]["software-engineering"] == pytest.approx(75.0)


def test_agents_tasks_raw(client):
    out = client.get(
        "/api/v1/eval/agent/compare",
        params={"view": "agents", "modelId": "qwen3-32b", "suiteId": "with-skill"},
    )
    report = out.json()["report"]
    assert [row["id"] for row in report["rows"]] == ["testagent:1.0", "testagent:0.9"]
    software = [row for row in report["tasks"] if row["domain"] == "software-engineering"]
    assert [row["id"] for row in software] == ["se-login", "se-api"]
    for row in software:
        assert [run["id"] for run in row["runs"]] == ["testagent:1.0", "testagent:0.9"]
        assert len(row["runs"]) == 2
    media = next(row for row in report["tasks"] if row["id"] == "media-copy")
    empty = next(run for run in media["runs"] if run["id"] == "testagent:0.9")
    assert empty["metrics"] == {}


def test_replay_tool_errors(client):
    out = client.get(
        "/api/v1/eval/agent/compare",
        params={"view": "replay", "modelId": "qwen3-32b"},
    )
    assert out.status_code == 200
    report = out.json()["report"]
    assert report["view"] == "replay"
    assert report["model"]["id"] == "qwen3-32b"
    replays = report["replays"]
    view1 = next(row for row in replays if row["id"] == "view-1")
    r09 = next(run for run in view1["runs"] if run["id"] == "testagent:0.9")
    r10 = next(run for run in view1["runs"] if run["id"] == "testagent:1.0")
    assert r09["toolErrorCount"] == 3
    assert r10["toolErrorCount"] == 1
    sort = next(row for row in replays if row["id"] == "view-sort")
    r10s = next(run for run in sort["runs"] if run["id"] == "testagent:1.0")
    assert r10s["toolErrorCount"] == 0
    view3 = next(row for row in replays if row["id"] == "view-3")
    r10v3 = next(run for run in view3["runs"] if run["id"] == "testagent:1.0")
    assert "toolErrorCount" not in r10v3


def test_unknown_agent_null_report(client):
    out = client.get("/api/v1/eval/agent/compare", params={"agentId": "missing"})
    assert out.status_code == 200
    body = out.json()
    assert body["report"] is None
    assert [row["id"] for row in body["choices"]["agents"]] == ["testagent:1.0", "testagent:0.9"]


def test_empty_db_null_report(client):
    from app.store import db

    conn = db()
    conn.execute("DELETE FROM eval_case_scores")
    conn.execute("DELETE FROM eval_dataset_scores")
    conn.execute("DELETE FROM eval_executions")
    conn.commit()
    out = client.get("/api/v1/eval/agent/compare")
    assert out.status_code == 200
    body = out.json()
    assert body["report"] is None
    assert body["choices"] == {"agents": [], "models": [], "suites": []}


def test_skillsbench_results_still_stub(client):
    out = client.get("/api/v1/eval/results", params={"jobId": "job-skillsbench-demo"})
    assert out.status_code == 501
    assert out.json()["ok"] is False


def test_invalid_view_defaults_to_models(client):
    out = client.get("/api/v1/eval/agent/compare", params={"view": "nope"})
    assert out.status_code == 200
    assert out.json()["report"]["view"] == "models"
