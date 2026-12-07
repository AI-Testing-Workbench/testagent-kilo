from __future__ import annotations

import httpx

from app.services.evalscope import as_dataset, fetch


ROW = {
    "name": "gsm8k",
    "pretty_name": "GSM8K",
    "tags": ["Math", "Reasoning"],
    "category": "llm",
    "subset_list": ["main"],
    "total_samples": 1319,
    "few_shot_num": 4,
    "dataset_id": "AI-ModelScope/gsm8k",
    "paper_url": "https://arxiv.org/abs/2110.14168",
    "metrics": ["accuracy"],
    "meta": {},
    "description": {
        "zh": {"full": "小学应用题，关注分步推理是否稳定。", "sections": {"overview": "数学"}},
        "en": {"full": "Grade school math word problems.", "sections": {}},
    },
}


def test_as_dataset_maps_benchmark():
    item = as_dataset(ROW)
    assert item is not None
    assert item.id == "gsm8k"
    assert item.kind == "evalscope"
    assert item.tab == "evalscope"
    assert item.status == "active"
    assert item.title == "GSM8K"
    assert item.domain == "main"
    assert item.scale == "1,319 题"
    assert item.detail == "小学应用题，关注分步推理是否稳定。"


def test_as_dataset_falls_back_to_english_and_tags():
    item = as_dataset(
        {
            **ROW,
            "name": "mmlu",
            "pretty_name": "",
            "subset_list": [],
            "total_samples": 0,
            "description": {"en": {"full": "Multidisciplinary multiple choice.", "sections": {}}},
        }
    )
    assert item is not None
    assert item.id == "mmlu"
    assert item.title == "mmlu"
    assert item.domain == "Math、Reasoning"
    assert item.scale is None
    assert item.detail == "Multidisciplinary multiple choice."


def test_as_dataset_skips_nameless_rows():
    assert as_dataset({**ROW, "name": ""}) is None


def test_list_evalscope_falls_back_to_seed(client):
    res = client.get("/api/v1/eval/datasets", params={"kind": "evalscope"})
    assert res.status_code == 200
    ids = [row["id"] for row in res.json()["items"]]
    assert ids == ["es-1", "es-2", "es-3"]


def test_list_evalscope_uses_remote_catalog(client, monkeypatch):
    monkeypatch.setenv("EVALSCOPE_BASE_URL", "http://evalscope.test")
    from app.config import settings

    settings.cache_clear()
    monkeypatch.setattr("app.services.evalscope.fetch", lambda client=None: [ROW])
    res = client.get("/api/v1/eval/datasets", params={"kind": "evalscope"})
    assert res.status_code == 200
    items = res.json()["items"]
    assert [row["id"] for row in items] == ["gsm8k"]
    assert items[0]["title"] == "GSM8K"
    assert items[0]["scale"] == "1,319 题"
    settings.cache_clear()


def test_list_evalscope_hides_rejected(client, monkeypatch):
    monkeypatch.setenv("EVALSCOPE_BASE_URL", "http://evalscope.test")
    from app.config import settings

    settings.cache_clear()
    monkeypatch.setattr("app.services.evalscope.fetch", lambda client=None: [ROW])
    assert client.delete("/api/v1/eval/datasets/gsm8k").status_code == 200
    ids = [row["id"] for row in client.get("/api/v1/eval/datasets", params={"kind": "evalscope"}).json()["items"]]
    assert "gsm8k" not in ids
    settings.cache_clear()


def test_list_evalscope_down_returns_502(client, monkeypatch):
    monkeypatch.setenv("EVALSCOPE_BASE_URL", "http://evalscope.test")
    from app.config import settings

    settings.cache_clear()

    def boom(client=None):
        raise RuntimeError("evalscope down")

    monkeypatch.setattr("app.services.evalscope.fetch", boom)
    res = client.get("/api/v1/eval/datasets", params={"kind": "evalscope"})
    assert res.status_code == 502
    settings.cache_clear()


def test_create_job_resolves_remote_evalscope(client, monkeypatch):
    monkeypatch.setenv("EVALSCOPE_BASE_URL", "http://evalscope.test")
    from app.config import settings

    settings.cache_clear()
    monkeypatch.setattr("app.services.evalscope.fetch", lambda client=None: [ROW])
    res = client.post(
        "/api/v1/eval/jobs",
        json={
            "datasetIds": ["gsm8k"],
            "models": [{"id": "qwen", "name": "Qwen", "provider": "openai"}],
            "mode": "later",
            "cron": "0 0 * * *",
        },
    )
    assert res.status_code == 201
    job = res.json()["job"]
    assert job["suite"] == "builtin"
    assert job["datasetIds"] == ["gsm8k"]
    assert job["datasetNames"] == ["GSM8K"]
    settings.cache_clear()


def test_fetch_reads_text_benchmarks(db, monkeypatch):
    monkeypatch.setenv("EVALSCOPE_BASE_URL", "http://evalscope.test")
    from app.config import settings

    settings.cache_clear()

    def handler(request: httpx.Request) -> httpx.Response:
        assert str(request.url).startswith("http://evalscope.test/api/v1/eval/benchmarks")
        assert request.url.params.get("type") == "text"
        return httpx.Response(200, json={"text": [ROW]})

    with httpx.Client(transport=httpx.MockTransport(handler)) as http:
        rows = fetch(http)
    assert [row["name"] for row in rows] == ["gsm8k"]
    settings.cache_clear()


def test_create_job_uses_seed_evalscope(client):
    res = client.post(
        "/api/v1/eval/jobs",
        json={
            "datasetIds": ["es-1"],
            "models": [{"id": "qwen", "name": "Qwen", "provider": "openai"}],
            "mode": "later",
            "cron": "0 0 * * *",
        },
    )
    assert res.status_code == 201
    job = res.json()["job"]
    assert job["suite"] == "builtin"
    assert job["datasetIds"] == ["es-1"]


def test_create_job_fetches_catalog_once(client, monkeypatch):
    monkeypatch.setenv("EVALSCOPE_BASE_URL", "http://evalscope.test")
    from app.config import settings

    settings.cache_clear()
    calls = {"n": 0}

    def fake(client=None):
        calls["n"] += 1
        return [ROW, {**ROW, "name": "mmlu", "pretty_name": "MMLU"}]

    monkeypatch.setattr("app.services.evalscope.fetch", fake)
    res = client.post(
        "/api/v1/eval/jobs",
        json={
            "datasetIds": ["gsm8k", "mmlu"],
            "models": [{"id": "qwen", "name": "Qwen", "provider": "openai"}],
            "mode": "later",
            "cron": "0 0 * * *",
        },
    )
    assert res.status_code == 201
    job = res.json()["job"]
    assert calls["n"] == 1
    assert job["suite"] == "builtin"
    assert job["datasetIds"] == ["gsm8k", "mmlu"]
    assert job["datasetNames"] == ["GSM8K", "MMLU"]
    settings.cache_clear()


def test_create_job_rejects_hidden_evalscope(client, monkeypatch):
    monkeypatch.setenv("EVALSCOPE_BASE_URL", "http://evalscope.test")
    from app.config import settings

    settings.cache_clear()
    monkeypatch.setattr("app.services.evalscope.fetch", lambda client=None: [ROW])
    assert client.delete("/api/v1/eval/datasets/gsm8k").status_code == 200
    res = client.post(
        "/api/v1/eval/jobs",
        json={
            "datasetIds": ["gsm8k"],
            "models": [{"id": "qwen", "name": "Qwen", "provider": "openai"}],
            "mode": "later",
            "cron": "0 0 * * *",
        },
    )
    assert res.status_code == 400
    settings.cache_clear()


def test_create_domain_job_skips_evalscope(client, monkeypatch):
    monkeypatch.setenv("EVALSCOPE_BASE_URL", "http://evalscope.test")
    from app.config import settings

    settings.cache_clear()

    def boom(client=None):
        raise RuntimeError("should not fetch evalscope")

    monkeypatch.setattr("app.services.evalscope.fetch", boom)
    res = client.post(
        "/api/v1/eval/jobs",
        json={
            "datasetIds": ["view-1"],
            "models": [{"id": "qwen", "name": "Qwen", "provider": "openai"}],
            "mode": "later",
            "cron": "0 0 * * *",
        },
    )
    assert res.status_code == 201
    assert res.json()["job"]["suite"] == "domain"
    settings.cache_clear()


def test_explicit_builtin_keeps_whitelist(client, monkeypatch):
    monkeypatch.setenv("EVALSCOPE_BASE_URL", "http://evalscope.test")
    from app.config import settings
    from app.services.scheduler import BUILTIN

    settings.cache_clear()

    def boom(client=None):
        raise RuntimeError("should not fetch evalscope")

    monkeypatch.setattr("app.services.evalscope.fetch", boom)
    res = client.post(
        "/api/v1/eval/jobs",
        json={
            "suite": "builtin",
            "datasetIds": ["gsm8k"],
            "models": [{"id": "qwen", "name": "Qwen", "provider": "openai"}],
            "mode": "later",
            "cron": "0 0 * * *",
        },
    )
    assert res.status_code == 201
    assert res.json()["job"]["datasetIds"] == BUILTIN
    settings.cache_clear()
