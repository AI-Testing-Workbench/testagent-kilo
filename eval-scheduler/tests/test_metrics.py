from app.services.metrics import as_metrics, blend, mock, parse
from app.schemas import Metrics


def test_session_stats_mock(client):
    res = client.get("/api/session-stats", params={"sessionId": "ses_mock_login_cases"})
    assert res.status_code == 200
    data = res.json()
    assert data["returnCode"] == "SUC0000"
    body = data["body"]
    assert body == mock("ses_mock_login_cases")
    assert "toolCallCount" in body
    assert "toolErrorCount" in body
    assert "totalDurationSeconds" in body


def test_session_stats_requires_id(client):
    res = client.get("/api/session-stats")
    assert res.status_code == 200
    data = res.json()
    assert data["returnCode"] == "ERR0001"
    assert data["body"] is None


def test_parse_and_blend():
    body = parse(
        {
            "toolCallCount": 7,
            "toolErrorCount": 2,
            "subagentCount": 1,
            "inputTokens": 100,
            "outputTokens": 40,
            "totalTokens": 140,
            "totalDurationSeconds": 1.5,
        }
    )
    local = Metrics(toolCalls=1, toolErrorCount=1, compactedCount=3, userPromptCount=2, hitlCount=0, completed=True)
    out = blend(local, as_metrics(body))
    assert out.toolCalls == 7
    assert out.toolErrorCount == 2
    assert out.elapsedMs == 1500
    assert out.compactedCount == 3
    assert out.userPromptCount == 2
    assert out.completed is True


async def test_record_writes_session_stats(db, monkeypatch):
    from app.schemas import Job, ModelRef, Run, Schedule
    from app.services import metrics as remote
    from app.store import get_stats, put_job, put_run

    job = Job(
        id="job-stats",
        suite="domain",
        datasetIds=["view-1"],
        datasetNames=["login"],
        models=[ModelRef(id="qwen", name="Qwen", provider="openai")],
        modelId="qwen",
        modelName="Qwen",
        modelIds=["qwen"],
        modelNames=["Qwen"],
        schedule=Schedule(kind="now"),
        mode="now",
        status="running",
        createdAt="2026-12-03T10:00:00+08:00",
    )
    put_job(job)
    run = Run(
        id="run-stats",
        jobId=job.id,
        datasetId="view-1",
        model=ModelRef(id="qwen", name="Qwen", provider="openai"),
        suite="domain",
        status="done",
        sessionId="ses_live",
    )
    put_run(run)

    async def fake(_sid: str, client=None):
        return {
            "toolCallCount": 7,
            "toolErrorCount": 2,
            "subagentCount": 1,
            "inputTokens": 100,
            "outputTokens": 40,
            "totalTokens": 140,
            "totalDurationSeconds": 1.5,
        }

    monkeypatch.setattr(remote, "fetch", fake)
    saved = await remote.record(run, "ses_live")
    row = get_stats(run.id)
    assert saved.toolCallCount == 7
    assert row is not None
    assert row.sessionId == "ses_live"
    assert row.toolErrorCount == 2
    assert row.totalDurationSeconds == 1.5
