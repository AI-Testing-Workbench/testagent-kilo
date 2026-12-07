from app import store
from app.schemas import JobCreate, ModelRef
from app.services import evalscope, scheduler


def test_eval_model_crud_hides_key(client):
    created = client.post(
        "/api/v1/eval/models",
        json={"name": "local qwen", "modelId": "qwen3", "apiUrl": "http://llm.test/v1", "apiKey": "sk-local"},
    )
    assert created.status_code == 201
    assert "sk-local" not in created.text
    item = created.json()["item"]
    assert item["name"] == "local qwen"
    assert item["modelId"] == "qwen3"
    assert item["apiUrl"] == "http://llm.test/v1"
    assert item["hasKey"] is True
    assert "apiKey" not in item
    listed = client.get("/api/v1/eval/models")
    assert listed.status_code == 200
    assert "sk-local" not in listed.text
    row = next(x for x in listed.json()["items"] if x["id"] == item["id"])
    assert row["hasKey"] is True
    assert store.secret_of(item["id"]) == "sk-local"


def test_eval_model_update_keeps_key(client):
    created = client.post(
        "/api/v1/eval/models",
        json={"name": "keep", "modelId": "qwen3", "apiUrl": "http://llm.test/v1", "apiKey": "sk-keep"},
    )
    cid = created.json()["item"]["id"]
    updated = client.put(
        f"/api/v1/eval/models/{cid}",
        json={"name": "keep-2", "modelId": "qwen3", "apiUrl": "http://llm.test/v1"},
    )
    assert updated.status_code == 200
    assert updated.json()["item"]["name"] == "keep-2"
    assert updated.json()["item"]["hasKey"] is True
    assert "sk-keep" not in updated.text
    assert store.secret_of(cid) == "sk-keep"


def test_eval_model_delete(client):
    created = client.post(
        "/api/v1/eval/models",
        json={"name": "gone", "modelId": "qwen3", "apiUrl": "http://llm.test/v1"},
    )
    cid = created.json()["item"]["id"]
    deleted = client.delete(f"/api/v1/eval/models/{cid}")
    assert deleted.status_code == 200
    missing = client.get("/api/v1/eval/models")
    assert all(row["id"] != cid for row in missing.json()["items"])


def test_create_job_from_eval_model_snapshots_key(client, monkeypatch):
    monkeypatch.setenv("EVAL_MODEL_API_URL", "http://env.test/v1")
    monkeypatch.setenv("EVAL_MODEL_API_KEY", "sk-env")
    from app.config import settings

    settings.cache_clear()
    created = client.post(
        "/api/v1/eval/models",
        json={"name": "flash", "modelId": "deepseek-v4-flash", "apiUrl": "http://llm.test/v1", "apiKey": "sk-job"},
    )
    cid = created.json()["item"]["id"]
    res = client.post(
        "/api/v1/eval/jobs",
        json={"suite": "builtin", "evalModelIds": [cid], "mode": "later", "cron": "0 0 * * *"},
    )
    assert res.status_code == 201
    assert "sk-job" not in res.text
    job = store.get_job(res.json()["job"]["id"])
    assert job is not None
    assert job.models[0].id == "deepseek-v4-flash"
    assert job.models[0].apiUrl == "http://llm.test/v1"
    assert job.models[0].apiKey == "sk-job"
    body = evalscope.body_of(job, job.models[0])
    assert body["api_url"] == "http://llm.test/v1"
    assert body["api_key"] == "sk-job"
    assert body["model"] == "deepseek-v4-flash"
    settings.cache_clear()


def test_create_job_unknown_eval_model(client):
    res = client.post(
        "/api/v1/eval/jobs",
        json={"suite": "builtin", "evalModelIds": ["mdl-missing"], "mode": "later", "cron": "0 0 * * *"},
    )
    assert res.status_code == 400
    assert "not found" in res.json()["message"]


def test_body_of_prefers_model_key(db, monkeypatch):
    monkeypatch.setenv("EVAL_MODEL_API_URL", "http://env.test/v1")
    monkeypatch.setenv("EVAL_MODEL_API_KEY", "sk-env")
    monkeypatch.setenv("EVAL_PUBLIC_URL", "http://127.0.0.1:8090")
    from app.config import settings

    settings.cache_clear()
    packed = ModelRef(
        id="qwen3",
        name="qwen3",
        provider="openai",
        apiUrl="http://llm.test/v1",
        apiKey="sk-model",
    )
    job = scheduler.create_job(JobCreate(suite="builtin", models=[packed], mode="later", cron="0 0 * * *"))
    body = evalscope.body_of(job, packed)
    assert body["api_url"] == "http://llm.test/v1"
    assert body["api_key"] == "sk-model"
    settings.cache_clear()
