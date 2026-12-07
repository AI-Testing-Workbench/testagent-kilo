from pathlib import Path

import pytest


def prepare(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("EVAL_DB", str(tmp_path / "eval.db"))
    monkeypatch.setenv("EVAL_LOG_DIR", str(tmp_path / "logs"))
    monkeypatch.setenv("EVAL_LOOP", "0")
    monkeypatch.setenv("EVAL_POLL_SEC", "0.01")
    monkeypatch.setenv("EVAL_CLONE_TIMEOUT_SEC", "2")
    monkeypatch.setenv("EVAL_READY_TIMEOUT_SEC", "2")
    monkeypatch.setenv("EVAL_RUN_TIMEOUT_SEC", "2")
    monkeypatch.setenv("SANDBOX_BASE_URL", "http://sandbox.test")
    monkeypatch.setenv("MANAGE_BASE_URL", "")
    monkeypatch.setenv("EVALSCOPE_BASE_URL", "")
    monkeypatch.setenv("SKILLSBENCH_TASKS_DIR", "")
    monkeypatch.setenv("EVAL_METRICS_WAIT_SEC", "0")
    monkeypatch.setenv("EVAL_METRICS_TRIES", "1")
    from app.config import settings
    settings.cache_clear()
    from app.db import connect
    from app.seed import seed
    from app.store import reset
    from app.services import scheduler
    scheduler.reset()
    reset(connect(settings().db))
    seed()


@pytest.fixture
def db(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    prepare(tmp_path, monkeypatch)
    yield
    from app.config import settings
    from app.services import scheduler
    scheduler.reset()
    settings.cache_clear()


@pytest.fixture
def client(db):
    from fastapi.testclient import TestClient
    from app.main import app

    with TestClient(app) as test:
        yield test
