from __future__ import annotations

import httpx

from app.services.skillsbench import as_dataset, fetch


TASKS = ["3d-scan-calc", "citation-check"]


def test_as_dataset_maps_task_id():
    item = as_dataset("3d-scan-calc")
    assert item is not None
    assert item.id == "3d-scan-calc"
    assert item.kind == "skillsbench"
    assert item.tab == "skillsbench"
    assert item.status == "active"
    assert item.title == "3d-scan-calc"
    assert item.domain is None
    assert item.skillName is None


def test_as_dataset_skips_blank():
    assert as_dataset("") is None
    assert as_dataset("  ") is None


ROW = {
    "id": "3d-scan-calc",
    "title": "3d-scan-calc",
    "domain": "industrial-physical-systems",
    "skill": "file-format-knowledge、mathematical-method",
    "detail": "Calculate the mass of a 3D printed part.",
}


def test_as_dataset_maps_task_row():
    item = as_dataset(ROW)
    assert item is not None
    assert item.id == "3d-scan-calc"
    assert item.domain == "工业与物理系统"
    assert item.skillName == "file-format-knowledge、mathematical-method"
    assert item.detail == "Calculate the mass of a 3D printed part."
    assert item.skillContent == item.detail


def test_list_skillsbench_falls_back_to_seed(client):
    res = client.get("/api/v1/eval/datasets", params={"kind": "skillsbench"})
    assert res.status_code == 200
    ids = [row["id"] for row in res.json()["items"]]
    assert ids == ["sb-1", "sb-2", "sb-3"]


def test_list_skillsbench_needs_tasks_dir(client, monkeypatch):
    monkeypatch.setenv("EVALSCOPE_BASE_URL", "http://evalscope.test")
    from app.config import settings

    settings.cache_clear()

    def boom(client=None):
        raise RuntimeError("should not fetch")

    monkeypatch.setattr("app.services.skillsbench.fetch", boom)
    res = client.get("/api/v1/eval/datasets", params={"kind": "skillsbench"})
    assert res.status_code == 200
    ids = [row["id"] for row in res.json()["items"]]
    assert ids == ["sb-1", "sb-2", "sb-3"]
    settings.cache_clear()


def test_list_skillsbench_uses_remote_catalog(client, monkeypatch):
    monkeypatch.setenv("EVALSCOPE_BASE_URL", "http://evalscope.test")
    monkeypatch.setenv("SKILLSBENCH_TASKS_DIR", r"E:\data\skillsbench\tasks")
    from app.config import settings

    settings.cache_clear()
    monkeypatch.setattr("app.services.skillsbench.fetch", lambda client=None: TASKS)
    res = client.get("/api/v1/eval/datasets", params={"kind": "skillsbench"})
    assert res.status_code == 200
    items = res.json()["items"]
    assert [row["id"] for row in items] == TASKS
    assert items[0]["title"] == "3d-scan-calc"
    assert items[0]["kind"] == "skillsbench"
    settings.cache_clear()


def test_list_skillsbench_hides_rejected(client, monkeypatch):
    monkeypatch.setenv("EVALSCOPE_BASE_URL", "http://evalscope.test")
    monkeypatch.setenv("SKILLSBENCH_TASKS_DIR", r"E:\data\skillsbench\tasks")
    from app.config import settings

    settings.cache_clear()
    monkeypatch.setattr("app.services.evalscope.fetch", lambda client=None: [])
    monkeypatch.setattr("app.services.skillsbench.fetch", lambda client=None: TASKS)
    assert client.delete("/api/v1/eval/datasets/3d-scan-calc").status_code == 200
    ids = [row["id"] for row in client.get("/api/v1/eval/datasets", params={"kind": "skillsbench"}).json()["items"]]
    assert "3d-scan-calc" not in ids
    assert "citation-check" in ids
    settings.cache_clear()


def test_list_skillsbench_down_returns_502(client, monkeypatch):
    monkeypatch.setenv("EVALSCOPE_BASE_URL", "http://evalscope.test")
    monkeypatch.setenv("SKILLSBENCH_TASKS_DIR", r"E:\data\skillsbench\tasks")
    from app.config import settings

    settings.cache_clear()

    def boom(client=None):
        raise RuntimeError("skillsbench down")

    monkeypatch.setattr("app.services.skillsbench.fetch", boom)
    res = client.get("/api/v1/eval/datasets", params={"kind": "skillsbench"})
    assert res.status_code == 502
    settings.cache_clear()


def test_create_job_resolves_remote_skillsbench(client, monkeypatch):
    monkeypatch.setenv("EVALSCOPE_BASE_URL", "http://evalscope.test")
    monkeypatch.setenv("SKILLSBENCH_TASKS_DIR", r"E:\data\skillsbench\tasks")
    from app.config import settings

    settings.cache_clear()
    monkeypatch.setattr("app.services.evalscope.fetch", lambda client=None: [])
    monkeypatch.setattr("app.services.skillsbench.fetch", lambda client=None: TASKS)
    res = client.post(
        "/api/v1/eval/jobs",
        json={
            "datasetIds": ["3d-scan-calc"],
            "models": [{"id": "qwen", "name": "Qwen", "provider": "openai"}],
            "mode": "later",
            "cron": "0 0 * * *",
        },
    )
    assert res.status_code == 201
    job = res.json()["job"]
    assert job["suite"] == "skillsbench"
    assert job["datasetIds"] == ["3d-scan-calc"]
    assert job["datasetNames"] == ["3d-scan-calc"]
    settings.cache_clear()


def test_create_job_resolves_suite_skillsbench(client, monkeypatch):
    monkeypatch.setenv("EVALSCOPE_BASE_URL", "http://evalscope.test")
    monkeypatch.setenv("SKILLSBENCH_TASKS_DIR", r"E:\data\skillsbench\tasks")
    from app.config import settings

    settings.cache_clear()

    def boom(client=None):
        raise RuntimeError("should not fetch evalscope")

    monkeypatch.setattr("app.services.evalscope.fetch", boom)
    monkeypatch.setattr("app.services.skillsbench.fetch", lambda client=None: TASKS)
    res = client.post(
        "/api/v1/eval/jobs",
        json={
            "suite": "skillsbench",
            "datasetIds": ["citation-check"],
            "models": [{"id": "qwen", "name": "Qwen", "provider": "openai"}],
            "mode": "later",
            "cron": "0 0 * * *",
        },
    )
    assert res.status_code == 201
    job = res.json()["job"]
    assert job["suite"] == "skillsbench"
    assert job["datasetIds"] == ["citation-check"]
    settings.cache_clear()


def test_fetch_reads_tasks(db, monkeypatch):
    monkeypatch.setenv("EVALSCOPE_BASE_URL", "http://evalscope.test")
    monkeypatch.setenv("SKILLSBENCH_TASKS_DIR", r"E:\data\skillsbench\tasks")
    from app.config import settings

    settings.cache_clear()

    def handler(request: httpx.Request) -> httpx.Response:
        assert str(request.url).startswith("http://evalscope.test/api/v1/eval/skillsbench/tasks")
        assert request.url.params.get("tasks_dir") == r"E:\data\skillsbench\tasks"
        return httpx.Response(
            200,
            json={"tasks_dir": r"E:\data\skillsbench\tasks", "tasks": TASKS, "total": 2},
        )

    with httpx.Client(transport=httpx.MockTransport(handler)) as http:
        rows = fetch(http)
    assert rows == TASKS
    settings.cache_clear()


def test_fetch_falls_back_to_local_when_evalscope_html(db, monkeypatch, tmp_path):
    folder = tmp_path / "citation-check"
    folder.mkdir()
    (folder / "task.md").write_text(
        "---\n"
        "metadata:\n"
        "  category: office-white-collar\n"
        "  skill_type:\n"
        "  - search\n"
        "---\n\n"
        "Check citations.\n",
        encoding="utf-8",
    )
    monkeypatch.setenv("EVALSCOPE_BASE_URL", "http://evalscope.test")
    monkeypatch.setenv("SKILLSBENCH_TASKS_DIR", str(tmp_path))
    from app.config import settings

    settings.cache_clear()

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, headers={"content-type": "text/html; charset=utf-8"}, text="<!doctype html>")

    with httpx.Client(transport=httpx.MockTransport(handler)) as http:
        rows = fetch(http)
    assert rows[0]["id"] == "citation-check"
    assert rows[0]["domain"] == "office-white-collar"
    settings.cache_clear()


def test_list_skillsbench_uses_local_dir_without_evalscope(client, monkeypatch, tmp_path):
    folder = tmp_path / "citation-check"
    folder.mkdir()
    (folder / "task.md").write_text(
        "---\n"
        "metadata:\n"
        "  category: office-white-collar\n"
        "---\n\n"
        "Check citations.\n",
        encoding="utf-8",
    )
    monkeypatch.setenv("EVALSCOPE_BASE_URL", "")
    monkeypatch.setenv("SKILLSBENCH_TASKS_DIR", str(tmp_path))
    from app.config import settings

    settings.cache_clear()
    res = client.get("/api/v1/eval/datasets", params={"kind": "skillsbench"})
    assert res.status_code == 200
    item = res.json()["items"][0]
    assert item["id"] == "citation-check"
    assert item["domain"] == "办公白领"
    settings.cache_clear()


def test_create_job_uses_seed_skillsbench(client):
    res = client.post(
        "/api/v1/eval/jobs",
        json={
            "datasetIds": ["sb-1"],
            "models": [{"id": "qwen", "name": "Qwen", "provider": "openai"}],
            "mode": "later",
            "cron": "0 0 * * *",
        },
    )
    assert res.status_code == 201
    job = res.json()["job"]
    assert job["suite"] == "skillsbench"
    assert job["datasetIds"] == ["sb-1"]


def test_create_job_fetches_catalog_once(client, monkeypatch):
    monkeypatch.setenv("EVALSCOPE_BASE_URL", "http://evalscope.test")
    monkeypatch.setenv("SKILLSBENCH_TASKS_DIR", r"E:\data\skillsbench\tasks")
    from app.config import settings

    settings.cache_clear()
    calls = {"n": 0}

    def fake(client=None):
        calls["n"] += 1
        return TASKS

    monkeypatch.setattr("app.services.evalscope.fetch", lambda client=None: [])
    monkeypatch.setattr("app.services.skillsbench.fetch", fake)
    res = client.post(
        "/api/v1/eval/jobs",
        json={
            "datasetIds": ["3d-scan-calc", "citation-check"],
            "models": [{"id": "qwen", "name": "Qwen", "provider": "openai"}],
            "mode": "later",
            "cron": "0 0 * * *",
        },
    )
    assert res.status_code == 201
    job = res.json()["job"]
    assert calls["n"] == 1
    assert job["suite"] == "skillsbench"
    assert job["datasetIds"] == ["3d-scan-calc", "citation-check"]
    settings.cache_clear()


def test_create_job_rejects_hidden_skillsbench(client, monkeypatch):
    monkeypatch.setenv("EVALSCOPE_BASE_URL", "http://evalscope.test")
    monkeypatch.setenv("SKILLSBENCH_TASKS_DIR", r"E:\data\skillsbench\tasks")
    from app.config import settings

    settings.cache_clear()
    monkeypatch.setattr("app.services.evalscope.fetch", lambda client=None: [])
    monkeypatch.setattr("app.services.skillsbench.fetch", lambda client=None: TASKS)
    assert client.delete("/api/v1/eval/datasets/3d-scan-calc").status_code == 200
    res = client.post(
        "/api/v1/eval/jobs",
        json={
            "datasetIds": ["3d-scan-calc"],
            "models": [{"id": "qwen", "name": "Qwen", "provider": "openai"}],
            "mode": "later",
            "cron": "0 0 * * *",
        },
    )
    assert res.status_code == 400
    settings.cache_clear()


def test_create_domain_job_skips_skillsbench(client, monkeypatch):
    monkeypatch.setenv("EVALSCOPE_BASE_URL", "http://evalscope.test")
    monkeypatch.setenv("SKILLSBENCH_TASKS_DIR", r"E:\data\skillsbench\tasks")
    from app.config import settings

    settings.cache_clear()

    def boom(client=None):
        raise RuntimeError("should not fetch skillsbench")

    monkeypatch.setattr("app.services.skillsbench.fetch", boom)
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


def test_list_skillsbench_uses_task_metadata(client, monkeypatch):
    monkeypatch.setenv("EVALSCOPE_BASE_URL", "http://evalscope.test")
    monkeypatch.setenv("SKILLSBENCH_TASKS_DIR", r"E:\data\skillsbench\tasks")
    from app.config import settings

    settings.cache_clear()
    monkeypatch.setattr("app.services.skillsbench.fetch", lambda client=None: [ROW])
    res = client.get("/api/v1/eval/datasets", params={"kind": "skillsbench"})
    assert res.status_code == 200
    item = res.json()["items"][0]
    assert item["id"] == "3d-scan-calc"
    assert item["domain"] == "工业与物理系统"
    assert item["skillName"] == "file-format-knowledge、mathematical-method"
    assert item["detail"] == "Calculate the mass of a 3D printed part."
    settings.cache_clear()


def test_list_skillsbench_reads_local_task_md(client, monkeypatch, tmp_path):
    folder = tmp_path / "3d-scan-calc"
    folder.mkdir()
    (folder / "task.md").write_text(
        "---\n"
        "metadata:\n"
        "  category: industrial-physical-systems\n"
        "  subcategory: 3d-printing-mass-calculation\n"
        "  skill_type:\n"
        "  - file-format-knowledge\n"
        "  - mathematical-method\n"
        "---\n\n"
        "Calculate the mass of a 3D printed part.\n",
        encoding="utf-8",
    )
    monkeypatch.setenv("EVALSCOPE_BASE_URL", "http://evalscope.test")
    monkeypatch.setenv("SKILLSBENCH_TASKS_DIR", str(tmp_path))
    from app.config import settings

    settings.cache_clear()
    monkeypatch.setattr("app.services.skillsbench.fetch", lambda client=None: ["3d-scan-calc"])
    res = client.get("/api/v1/eval/datasets", params={"kind": "skillsbench"})
    assert res.status_code == 200
    item = res.json()["items"][0]
    assert item["domain"] == "工业与物理系统"
    assert item["skillName"] == "file-format-knowledge、mathematical-method"
    assert "Calculate the mass" in item["detail"]
    settings.cache_clear()
