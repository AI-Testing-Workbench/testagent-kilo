import pytest

from app import store
from app.schemas import JobCreate, ModelRef
from app.services import evalscope, scheduler
from tests.test_ingest import REPORT


def model() -> ModelRef:
    return ModelRef(id="ingest-qwen", name="ingest-qwen", provider="openai")


def skill_dir(root) -> str:
    task = root / "skills" / "se-login"
    task.mkdir(parents=True)
    (task / "task.md").write_text("# se-login\n", encoding="utf-8")
    return str(root / "skills")


def test_body_of_builtin(db, monkeypatch):
    monkeypatch.setenv("EVAL_MODEL_API_URL", "http://model.test/v1")
    monkeypatch.setenv("EVAL_MODEL_API_KEY", "sk-test")
    monkeypatch.setenv("EVAL_PUBLIC_URL", "http://127.0.0.1:8090")
    from app.config import settings

    settings.cache_clear()
    job = scheduler.create_job(
        JobCreate(suite="builtin", models=[model()], mode="later", cron="0 0 * * *")
    )
    body = evalscope.body_of(job, model())
    assert body["model"] == "ingest-qwen"
    assert body["api_url"] == "http://model.test/v1"
    assert body["api_key"] == "sk-test"
    assert body["callback_url"] == "http://127.0.0.1:8090/api/v1/eval/ingest"
    assert "mmlu" in body["datasets"]
    settings.cache_clear()


def test_body_of_uses_model_url(db, monkeypatch):
    monkeypatch.setenv("EVAL_MODEL_API_URL", "")
    monkeypatch.setenv("EVAL_PUBLIC_URL", "http://127.0.0.1:8090")
    from app.config import settings

    settings.cache_clear()
    packed = ModelRef(
        id="deepseek-v4-flash",
        name="deepseek-v4-flash",
        provider="deepseek-v4",
        apiUrl="http://llm.test/v1",
    )
    job = scheduler.create_job(
        JobCreate(suite="builtin", models=[packed], mode="later", cron="0 0 * * *")
    )
    stored = store.get_job(job.id)
    assert stored is not None
    body = evalscope.body_of(stored, stored.models[0])
    assert body["api_url"] == "http://llm.test/v1"
    assert "api_key" not in body
    settings.cache_clear()


def test_body_of_missing_url(db, monkeypatch):
    monkeypatch.setenv("EVAL_MODEL_API_URL", "")
    from app.config import settings

    settings.cache_clear()
    job = scheduler.create_job(
        JobCreate(suite="builtin", models=[model()], mode="later", cron="0 0 * * *")
    )
    with pytest.raises(RuntimeError, match="模型 API 地址缺失"):
        evalscope.body_of(job, model())
    settings.cache_clear()


def test_body_of_skillsbench(db, monkeypatch, tmp_path):
    monkeypatch.setenv("EVAL_MODEL_API_URL", "http://model.test/v1")
    monkeypatch.setenv("SKILLSBENCH_TASKS_DIR", skill_dir(tmp_path))
    monkeypatch.setenv("EVAL_AGENT_IMAGE", "testagent:local")
    from app.config import settings

    settings.cache_clear()
    job = scheduler.create_job(
        JobCreate(
            suite="skillsbench",
            datasetIds=["se-login"],
            models=[model()],
            mode="later",
            cron="0 0 * * *",
        )
    )
    body = evalscope.body_of(job, model())
    extra = body["dataset_args"]["skillsbench"]["extra_params"]
    assert body["datasets"] == ["skillsbench"]
    assert extra["task_ids"] == ["se-login"]
    assert extra["skill_mode"] == "with-skill"
    assert extra["agent_cli_source_image"] == "testagent:local"
    settings.cache_clear()


async def test_builtin_execute_ingests(db, monkeypatch):
    monkeypatch.setenv("EVALSCOPE_BASE_URL", "http://evalscope.test")
    monkeypatch.setenv("EVAL_MODEL_API_URL", "http://model.test/v1")
    from app.config import settings
    from app import store
    from app.ingest import apply
    from app.report import build

    settings.cache_clear()

    def fake(task, body):
        apply({"task_id": task, "status": "completed", "report_list": [REPORT], "cases": []})

    monkeypatch.setattr(evalscope, "invoke", fake)
    job = scheduler.create_job(
        JobCreate(suite="builtin", models=[model()], mode="now")
    )
    out = await scheduler.execute(job)
    assert out.status == "done"
    rows = store.job_execs(job.id)
    assert len(rows) == 1
    assert rows[0]["status"] == "done"
    scores = store.list_scores(rows[0]["id"])
    assert scores[0]["dataset_id"] == "mmlu"
    assert scores[0]["score"] == 80.0
    report = build(job.id)
    packed = next(item for item in report["models"] if item["id"] == "ingest-qwen")
    mmlu = next(item for item in packed["datasets"] if item["id"] == "mmlu")
    assert mmlu["score"] == 80.0
    settings.cache_clear()


async def test_skillsbench_execute_ingests(db, monkeypatch, tmp_path):
    monkeypatch.setenv("EVAL_MODEL_API_URL", "http://model.test/v1")
    monkeypatch.setenv("SKILLSBENCH_TASKS_DIR", skill_dir(tmp_path))
    monkeypatch.setenv("EVAL_AGENT_IMAGE", "testagent:local")
    from app.config import settings
    from app import store
    from app.ingest import apply

    settings.cache_clear()

    def fake(task, body):
        apply(
            {
                "task_id": task,
                "status": "completed",
                "report_list": [],
                "cases": [
                    {
                        "model_id": "ingest-qwen",
                        "model_name": "ingest-qwen",
                        "case_id": "se-login",
                        "score": 78.0,
                    }
                ],
            }
        )

    monkeypatch.setattr(evalscope, "invoke", fake)
    job = scheduler.create_job(
        JobCreate(
            suite="skillsbench",
            datasetIds=["se-login"],
            models=[model()],
            mode="now",
        )
    )
    monkeypatch.setenv("EVALSCOPE_BASE_URL", "http://evalscope.test")
    settings.cache_clear()
    out = await scheduler.execute(job)
    assert out.status == "done"
    rows = store.job_execs(job.id)
    assert rows[0]["agent_id"] == "testagent:local"
    assert rows[0]["skill_mode"] == "with-skill"
    cases = store.list_cases(rows[0]["id"])
    assert cases[0]["case_id"] == "se-login"
    assert cases[0]["score"] == 78.0
    settings.cache_clear()
