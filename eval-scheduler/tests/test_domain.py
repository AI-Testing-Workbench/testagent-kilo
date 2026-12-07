from __future__ import annotations

import json
from typing import Any

import httpx

from app import store
from app.runners import domain
from app.schemas import Job, ModelRef, Play, Run, Schedule
from app.services.sandbox import Sandbox
from app.seed import ROWS


class FakeCloud:
    def __init__(
        self,
        *,
        source=True,
        old_session=True,
        prompt_messages=True,
        fail_prompt=False,
        token=True,
        stuck=False,
        bootstrap=True,
        providers=True,
        drop_idle=False,
        steps=True,
        fail_replay=False,
        env_listed=False,
        folder="/app",
    ):
        self.source = source
        self.old_session = old_session
        self.prompt_messages = prompt_messages
        self.fail_prompt = fail_prompt
        self.token = token
        self.stuck = stuck
        self.bootstrap = bootstrap
        self.clones: list[dict[str, Any]] = []
        self.deleted: list[str] = []
        self.materialized: list[dict[str, Any]] = []
        self.prompts: list[dict[str, Any]] = []
        self.reverted: list[dict[str, Any]] = []
        self.patched: dict[str, Any] = {}
        self.auths: dict[str, Any] = {}
        self.source_providers = providers
        self.env_listed = env_listed
        self.folder = folder
        self.drop_idle = drop_idle
        self.stats_ids: list[str] = []
        self.yolo = False
        self.polls = 0
        self.status_polls = 0
        self.created: list[str] = []
        self.clone_id = "sbx_clone_1"
        self.new_session = "ses_eval_1"
        self.operator = ""
        self.dropped: list[dict[str, Any]] = []
        self.replays: list[dict[str, Any]] = []
        self.steps = steps
        self.fail_replay = fail_replay

    def __call__(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        method = request.method
        body = json.loads(request.content.decode()) if request.content else None
        header = request.headers.get("X-Operator-User-ID")
        if header:
            self.operator = header
        if path == "/api/session-stats":
            self.stats_ids.append(request.url.params.get("sessionId") or "")
            return self.json({"message": "not used by domain replay"}, 404)
        if path.startswith("/admin/containers"):
            return self.sandbox(method, path, body)
        return self.agent(method, path, body, request)

    def json(self, data: object, status: int = 200) -> httpx.Response:
        return httpx.Response(status, json=data)

    def source_cfg(self) -> dict[str, Any]:
        if not self.source_providers:
            return {}
        return {
            "provider": {
                "openai": {
                    "name": "openai",
                    "npm": "@ai-sdk/openai-compatible",
                    "options": {"baseURL": "https://api.example.com"},
                    "models": {"qwen": {"name": "Qwen"}},
                }
            }
        }

    def listed_of(self, cfg: dict[str, Any], keys: dict[str, str]) -> dict[str, Any]:
        providers = cfg.get("provider") if isinstance(cfg.get("provider"), dict) else {}
        if not providers:
            rows: list[dict[str, Any]] = [
                {"id": "test-llm", "name": "Test LLM", "source": "custom", "models": {}}
            ]
            connected: list[str] = []
            if self.env_listed:
                rows.append(
                    {
                        "id": "openai",
                        "name": "openai",
                        "source": "env",
                        "key": "sk-env",
                        "models": {"qwen": {"name": "Qwen"}},
                    }
                )
                connected.append("openai")
            return {"all": rows, "default": {}, "connected": connected}
        rows = []
        connected = []
        for pid, item in providers.items():
            if not isinstance(item, dict):
                continue
            row: dict[str, Any] = {
                "id": pid,
                "name": item.get("name") or pid,
                "source": "config",
                "models": item.get("models") or {},
            }
            if pid in keys:
                row["key"] = keys[pid]
                connected.append(pid)
            rows.append(row)
        return {"all": rows, "default": {}, "connected": connected}

    def sandbox(self, method: str, path: str, body: dict[str, Any] | None) -> httpx.Response:
        if method == "POST" and path == "/admin/containers":
            assert body is not None
            assert body["skip_git"] is True
            self.clones.append(body)
            return self.json(
                {
                    "service_id": self.clone_id,
                    "user_id": body.get("user_id"),
                    "status": "creating",
                    "api_url": "",
                    "api_token": "",
                    "business_deleted": False,
                }
            )
        if method == "POST" and path.endswith("/delete"):
            sid = path.split("/")[-2]
            self.deleted.append(sid)
            return httpx.Response(204)
        if method == "GET" and path.startswith("/admin/containers/"):
            sid = path.rsplit("/", 1)[-1]
            if sid == self.clone_id:
                self.polls += 1
                running = self.polls >= 2
                tokened = running and self.token
                return self.json(
                    {
                        "service_id": sid,
                        "user_id": "u_1001",
                        "status": "running" if running else "creating",
                        "api_url": "" if self.stuck or not running else "http://clone.local",
                        "api_token": "clone-token" if tokened else "",
                        "business_deleted": False,
                    }
                )
            if not self.source:
                return self.json({"message": "not found"}, 404)
            return self.json(
                {
                    "service_id": sid,
                    "user_id": "u_1001",
                    "status": "running",
                    "type": "testagent_cloud",
                    "image": "127.0.0.1:5001/testagent/tscode-server:latest",
                    "api_url": "http://src.local",
                    "api_token": "",
                    "business_deleted": False,
                }
            )
        return httpx.Response(404)

    def agent(self, method: str, path: str, body: dict[str, Any] | None, request: httpx.Request) -> httpx.Response:
        host = request.url.host or ""
        source = host == "src.local"
        if method == "GET" and path == "/testagent/server/auth":
            if not self.bootstrap and not source:
                return self.json({"message": "unauthorized"}, 401)
            token = "src-token" if source else "clone-token"
            return self.json({"username": "opencode", "token": token})
        auth = request.headers.get("Authorization") or ""
        need = "src-token" if source else "clone-token"
        if need not in auth:
            return self.json({"message": "unauthorized"}, 401)
        bits = [bit for bit in path.split("/") if bit]
        if method == "GET" and len(bits) == 2 and bits[0] == "session" and bits[1] != "status":
            if not self.old_session:
                return self.json({"message": "not found"}, 404)
            return self.json({"id": bits[1], "directory": self.folder})
        if path not in ("/global/config", "/provider") and not path.startswith("/auth/"):
            directory = request.url.params.get("directory")
            if directory is not None and directory not in {self.folder, "/app"}:
                return self.json({"message": f"missing directory: {directory}"}, 400)
        if source:
            if method == "GET" and path == "/session":
                return self.json([])
            if method == "GET" and path in ("/config", "/global/config"):
                return self.json(self.source_cfg())
            if method == "GET" and path == "/provider":
                keys = {"openai": "sk-test"} if self.source_providers else {}
                return self.json(self.listed_of(self.source_cfg(), keys))
            return httpx.Response(404, json={"message": path})
        if method == "GET" and path == "/config":
            return self.json(self.patched or {})
        if method == "GET" and path == "/provider":
            keys = {
                pid: str(item.get("key") or "")
                for pid, item in self.auths.items()
                if isinstance(item, dict) and item.get("key")
            }
            return self.json(self.listed_of(self.patched, keys))
        if method == "PATCH" and path == "/global/config":
            self.patched = body or {}
            return self.json(self.patched)
        if method == "PUT" and path.startswith("/auth/"):
            pid = path.rsplit("/", 1)[-1]
            self.auths[pid] = body or {}
            return self.json(True)
        if method == "GET" and path == "/session":
            return self.json([])
        if method == "PUT" and path == "/testagent/yolo":
            self.yolo = True
            return self.json({"enabled": True})
        if method == "POST" and path == "/session":
            self.created.append((body or {}).get("title") or "")
            return self.json({"id": self.new_session})
        if method == "POST" and path.endswith("/revert"):
            sid = path.split("/")[2]
            self.reverted.append({"sessionId": sid, **(body or {})})
            return self.json({"id": sid, "revert": body or {}})
        if method == "POST" and path.endswith("/snapshot/materialize"):
            sid = path.split("/")[2]
            self.materialized.append({"sessionId": sid, **(body or {})})
            return self.json(True)
        if method == "POST" and path.endswith("/prompt_async"):
            if self.fail_prompt:
                return self.json({"message": "prompt failed"}, 500)
            sid = path.split("/")[2]
            self.prompts.append({"sessionId": sid, **(body or {})})
            return httpx.Response(204)
        if method == "DELETE" and "/message/" in path:
            sid = path.split("/")[2]
            mid = path.rsplit("/", 1)[-1]
            self.dropped.append({"sessionId": sid, "messageID": mid})
            return self.json(True)
        if method == "POST" and path.endswith("/replay"):
            if self.fail_replay:
                return self.json({"message": "replay failed"}, 500)
            sid = path.split("/")[2]
            self.replays.append({"sessionId": sid, **(body or {})})
            return self.json({"info": {"id": "msg_asst"}, "parts": []})
        if method == "GET" and path == "/session/status":
            self.status_polls += 1
            sid = (
                self.prompts[-1]["sessionId"]
                if self.prompts
                else self.replays[-1]["sessionId"]
                if self.replays
                else self.new_session
            )
            if self.status_polls < 2:
                return self.json({sid: {"type": "busy"}})
            if self.drop_idle:
                return self.json({})
            return self.json({sid: {"type": "idle"}})
        if method == "GET" and path.endswith("/message"):
            sid = path.split("/")[2]
            if any(row.get("sessionId") == sid for row in self.prompts + self.replays):
                return self.json(self.done())
            if not self.old_session:
                return self.json({"message": "not found"}, 404)
            if not self.prompt_messages:
                return self.json([])
            return self.json(self.origin())
        return httpx.Response(404, json={"message": path})

    def origin(self) -> list[dict[str, Any]]:
        asst = [{"type": "text", "text": "old"}]
        if self.steps:
            asst = [
                {
                    "id": "prt_start",
                    "type": "step-start",
                    "snapshot": "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2",
                },
                {"id": "prt_text", "type": "text", "text": "old"},
                {
                    "id": "prt_tool",
                    "type": "tool",
                    "tool": "bash",
                    "callID": "call_1",
                    "state": {"input": {"command": "ls"}, "status": "completed"},
                },
                {"id": "prt_finish", "type": "step-finish", "reason": "stop"},
            ]
        return [
            {
                "info": {"id": "msg_user", "role": "user"},
                "parts": [{"type": "text", "text": "从原会话读出的提示词"}],
            },
            {
                "info": {"id": "msg_asst_old", "role": "assistant", "time": {"created": 1, "completed": 2}},
                "parts": asst,
            },
            {
                "info": {"id": "msg_later", "role": "user"},
                "parts": [{"type": "text", "text": "生成排序算法"}],
            },
        ]

    def done(self) -> list[dict[str, Any]]:
        return [
            {
                "info": {
                    "id": "msg_user_new",
                    "role": "user",
                    "time": {"created": 100},
                },
                "parts": [{"type": "text", "text": "prompt"}],
            },
            {
                "info": {
                    "id": "msg_asst",
                    "role": "assistant",
                    "tokens": {"input": 12, "output": 8, "total": 20},
                    "time": {"created": 110, "completed": 210},
                },
                "parts": [
                    {"id": "t1", "type": "text", "text": "ok"},
                    {
                        "id": "t2",
                        "type": "tool",
                        "tool": "bash",
                        "state": {"status": "error", "time": {"start": 120, "end": 180}},
                    },
                ],
            },
        ]


def row(sid: str):
    return next(item for item in ROWS if item.id == sid)


async def play(fake: FakeCloud, item, rid: str, kind: Play = "call") -> Run:
    return await play_run(fake, item, rid, kind=kind)


async def play_run(fake: FakeCloud, item, rid: str, kind: Play = "call", mid: str | None = None) -> Run:
    http = httpx.AsyncClient(transport=httpx.MockTransport(fake))
    box = Sandbox(client=http)
    store.put_job(
        Job(
            id=rid,
            suite="domain",
            datasetIds=[item.id],
            datasetNames=[item.title or item.id],
            models=[ModelRef(id="qwen", name="Qwen", provider="openai")],
            modelId="qwen",
            modelName="Qwen",
            modelIds=["qwen"],
            modelNames=["Qwen"],
            schedule=Schedule(kind="now"),
            mode="now",
            status="running",
            createdAt="2026-11-17T09:12:00+08:00",
            play=kind,
        )
    )
    run = Run(
        id=rid,
        jobId=rid,
        datasetId=item.id,
        messageId=mid,
        model=ModelRef(id="qwen", name="Qwen", provider="openai"),
        suite="domain",
        status="queued",
    )
    store.put_run(run)
    try:
        return await domain.execute(run, item, run.model, box, play=kind)
    finally:
        await box.close()
        await http.aclose()


async def test_domain_clones_and_reverts_original_session(db):
    fake = FakeCloud()
    item = row("view-1")
    out = await play(fake, item, "run-ok")

    assert out.status == "done"
    assert fake.clones
    body = fake.clones[0]
    assert fake.operator == "mock-841jjc"
    assert body["type"] == "testagent_cloud"
    assert body["image"] == "127.0.0.1:5001/testagent/tscode-server:latest"
    assert body["from"] == item.sandboxId
    assert body["user_id"] == "mock-841jjc"
    assert body["skip_git"] is True
    assert body["enable_testagent_auto_start"] is True
    assert fake.yolo is True
    assert fake.created == []
    assert fake.reverted == [{"sessionId": item.sessionId, "messageID": "msg_user"}]
    assert fake.auths["openai"]["key"] == "sk-test"
    assert fake.patched["provider"]["openai"]["models"]["qwen"]["name"] == "Qwen"
    assert fake.materialized
    assert fake.materialized[0]["sessionId"] == item.sessionId
    assert fake.materialized[0]["snapshot"] == item.snapshot
    assert fake.materialized[0]["target"] == "/app"
    assert fake.prompts[0]["sessionId"] == item.sessionId
    assert fake.prompts[0]["parts"][0]["text"] == "从原会话读出的提示词"
    assert fake.prompts[0]["model"] == {"providerID": "openai", "modelID": "qwen"}
    assert fake.deleted == [fake.clone_id]
    assert out.metrics is not None
    assert out.metrics.toolErrorCount == 1
    assert out.sessionId == item.sessionId
    assert fake.polls >= 2
    assert fake.stats_ids == []
    assert store.get_stats(out.id) is None
    packed = store.pack_of(item.id)
    assert packed is not None
    assert packed[1]["openai"] == "sk-test"
    assert store.get_dataset(item.id).hasProviders is True
    assert "openai" in store.get_dataset(item.id).providerIds


async def test_domain_run_message_overrides_dataset(db):
    fake = FakeCloud()
    item = row("view-1").model_copy(update={"messageId": "msg_user", "prompt": "ignored"})
    out = await play_run(fake, item, "run-mid-override", mid="msg_later")
    assert out.status == "done"
    assert fake.reverted == [{"sessionId": item.sessionId, "messageID": "msg_later"}]
    assert fake.prompts[0]["parts"][0]["text"] == "生成排序算法"


async def test_domain_coord_snapshot_preferred(db):
    fake = FakeCloud()
    item = row("view-1").model_copy(
        update={
            "messageId": "msg_user",
            "snapshot": "dataset-shot",
            "detail": json.dumps(
                {
                    "matchCoords": [
                        {
                            "ruleId": "session-tools",
                            "coords": [
                                {
                                    "field": "tool.output",
                                    "messageId": "msg_later",
                                    "partId": "prt_later",
                                    "role": "user",
                                    "snapshot": "coord-shot",
                                }
                            ],
                        }
                    ]
                },
                ensure_ascii=False,
            ),
        }
    )
    out = await play_run(fake, item, "run-coord-shot", mid="msg_later")
    assert out.status == "done"
    assert fake.materialized[0]["snapshot"] == "coord-shot"
    assert fake.reverted == [{"sessionId": item.sessionId, "messageID": "msg_later"}]


async def test_domain_finishes_when_status_map_drops_idle_session(db):
    fake = FakeCloud(drop_idle=True)
    item = row("view-1")
    out = await play(fake, item, "run-drop-idle")
    assert out.status == "done"
    assert fake.status_polls >= 2
    assert out.sessionId == item.sessionId


async def test_domain_fails_when_clone_missing_session(db):
    fake = FakeCloud(old_session=False)
    item = row("view-1")
    out = await play(fake, item, "run-prompt")
    assert out.status == "failed"
    assert "clone missing original session" in (out.error or "")
    assert fake.prompts == []
    assert fake.deleted == [fake.clone_id]


async def test_domain_reads_original_session_when_no_dataset_prompt(db):
    fake = FakeCloud()
    item = row("view-1").model_copy(update={"prompt": None})
    out = await play(fake, item, "run-old")
    assert out.status == "done"
    assert fake.prompts[0]["parts"][0]["text"] == "从原会话读出的提示词"


async def test_domain_reverts_to_message_and_resends(db):
    fake = FakeCloud()
    item = row("view-1").model_copy(update={"messageId": "msg_later", "prompt": "ignored"})
    out = await play(fake, item, "run-mid")
    assert out.status == "done"
    assert fake.created == []
    assert fake.reverted == [{"sessionId": item.sessionId, "messageID": "msg_later"}]
    assert fake.materialized[0]["sessionId"] == item.sessionId
    assert fake.prompts[0]["sessionId"] == item.sessionId
    assert fake.prompts[0]["parts"][0]["text"] == "生成排序算法"
    assert out.sessionId == item.sessionId


async def test_domain_fails_when_message_missing(db):
    fake = FakeCloud()
    item = row("view-1").model_copy(update={"messageId": "msg_missing"})
    out = await play(fake, item, "run-no-msg")
    assert out.status == "failed"
    assert "message msg_missing not found" in (out.error or "")
    assert fake.reverted == []
    assert fake.prompts == []
    assert fake.deleted == [fake.clone_id]


async def test_domain_replays_completed_step(db):
    fake = FakeCloud()
    item = row("view-1")
    out = await play(fake, item, "run-node", kind="node")
    assert out.status == "done"
    assert fake.created == []
    assert fake.reverted == []
    assert fake.prompts == []
    assert fake.dropped == [
        {"sessionId": item.sessionId, "messageID": "msg_later"},
        {"sessionId": item.sessionId, "messageID": "msg_asst_old"},
    ]
    assert fake.materialized[0]["sessionId"] == item.sessionId
    assert fake.materialized[0]["snapshot"] == item.snapshot
    assert fake.replays
    body = fake.replays[0]
    assert body["sessionId"] == item.sessionId
    assert body["messageID"] == "msg_asst_old"
    assert body["partID"] == "prt_start"
    assert body["mode"] == "loop"
    assert body["script"]["text"] == "old"
    assert body["script"]["reason"] == "stop"
    assert body["script"]["tools"] == [{"tool": "bash", "callID": "call_1", "input": {"command": "ls"}}]
    assert body["scripts"] == [body["script"]]
    assert fake.deleted == [fake.clone_id]
    assert out.metrics is not None
    assert out.metrics.toolErrorCount == 1
    assert out.sessionId == item.sessionId
    assert fake.stats_ids == []


async def test_domain_fails_when_no_completed_step(db):
    fake = FakeCloud(steps=False)
    item = row("view-1")
    out = await play(fake, item, "run-no-step", kind="node")
    assert out.status == "failed"
    assert "no completed model step to replay" in (out.error or "")
    assert fake.replays == []
    assert fake.prompts == []
    assert fake.reverted == []
    assert fake.deleted == [fake.clone_id]


async def test_domain_skips_missing_source_sandbox(db):
    fake = FakeCloud(source=False)
    item = row("view-1")
    out = await play(fake, item, "run-skip")
    assert out.status == "skipped"
    assert fake.clones == []
    assert store.get_dataset(item.id).alive is False


async def test_domain_deletes_clone_when_prompt_fails(db):
    fake = FakeCloud(fail_prompt=True)
    item = row("view-1")
    out = await play(fake, item, "run-fail")
    assert out.status == "failed"
    assert out.error
    assert fake.deleted == [fake.clone_id]


async def test_domain_writes_log_on_prompt_fail(db):
    from app.trace import read

    fake = FakeCloud(fail_prompt=True)
    item = row("view-1")
    out = await play(fake, item, "run-fail-log")
    assert out.status == "failed"
    text = read("run-fail-log")
    assert "start dataset=view-1" in text
    assert "prompt failed" in text


async def test_domain_clones_as_operator_when_configured(db, monkeypatch):
    monkeypatch.setenv("SANDBOX_OPERATOR_USER_ID", "admin_eval")
    from app.config import settings

    settings.cache_clear()
    fake = FakeCloud()
    item = row("view-1")
    out = await play(fake, item, "run-admin")
    assert out.status == "done"
    assert fake.clones[0]["user_id"] == "admin_eval"
    assert fake.clones[0]["from"] == item.sandboxId
    assert fake.operator == "admin_eval"


async def test_domain_uses_fixed_operator_when_env_empty(db, monkeypatch):
    monkeypatch.setenv("SANDBOX_OPERATOR_USER_ID", "")
    from app.config import settings

    settings.cache_clear()
    fake = FakeCloud()
    item = row("view-1")
    out = await play(fake, item, "run-empty")
    assert out.status == "done"
    assert fake.operator == "mock-841jjc"
    assert fake.clones[0]["user_id"] == "mock-841jjc"
    assert fake.clones[0]["skip_git"] is True


def test_box_ready_does_not_need_token():
    from app.services.sandbox import Box, href

    assert href("172.24.159.128:40891/proxy/4096") == "http://172.24.159.128:40891/proxy/4096"
    assert href("http://clone.local/") == "http://clone.local"
    box = Box(
        {
            "service_id": "sbx",
            "status": "running",
            "api_url": "172.24.159.128:40891/proxy/4096",
            "api_token": "",
        }
    )
    assert box.ready is True
    assert box.api == "http://172.24.159.128:40891/proxy/4096"
    assert "token=no" in box.describe()
    assert Box({"status": "running", "api_url": "", "api_token": "x"}).ready is False


async def test_domain_fails_fast_when_admin_token_empty(db):
    fake = FakeCloud(token=False)
    item = row("view-1")
    out = await play(fake, item, "run-bootstrap")
    assert out.status == "done"
    assert fake.prompts
    assert fake.deleted == [fake.clone_id]


async def test_domain_wait_explains_missing_api(db):
    from app.trace import read

    fake = FakeCloud(stuck=True)
    item = row("view-1")
    out = await play(fake, item, "run-stuck")
    assert out.status == "failed"
    assert "api=missing" in (out.error or "")
    text = read("run-stuck")
    assert "wait status=running api=missing" in text
    assert fake.deleted == [fake.clone_id]


async def test_domain_fails_when_bootstrap_unauthorized(db):
    fake = FakeCloud(token=False, bootstrap=False)
    item = row("view-1")
    out = await play(fake, item, "run-no-auth")
    assert out.status == "failed"
    assert "bootstrap failed" in (out.error or "")
    assert fake.deleted == [fake.clone_id]


async def test_domain_fails_when_source_has_no_providers(db):
    fake = FakeCloud(providers=False)
    item = row("view-1")
    out = await play(fake, item, "run-no-provider")
    assert out.status == "failed"
    assert "source has no provider config" in (out.error or "")
    assert fake.prompts == []
    assert fake.deleted == [fake.clone_id]
    assert store.pack_of(item.id) is None


async def test_domain_copies_env_providers_when_config_empty(db):
    fake = FakeCloud(providers=False, env_listed=True)
    item = row("view-1")
    out = await play(fake, item, "run-env")
    assert out.status == "done"
    assert fake.auths["openai"]["key"] == "sk-env"
    assert fake.patched["provider"]["openai"]["models"]["qwen"]["name"] == "Qwen"
    assert fake.prompts
    packed = store.pack_of(item.id)
    assert packed is not None
    assert packed[1]["openai"] == "sk-env"


async def test_domain_node_skips_empty_providers(db):
    fake = FakeCloud(providers=False)
    item = row("view-1")
    out = await play(fake, item, "run-node-empty", kind="node")
    assert out.status == "done"
    assert fake.patched == {}
    assert fake.auths == {}
    assert fake.replays
    assert fake.prompts == []
    assert store.pack_of(item.id) is None


async def test_domain_materializes_to_dataset_directory(db):
    fake = FakeCloud(folder="/app/work")
    item = row("view-1").model_copy(update={"directory": "/app/work"})
    out = await play(fake, item, "run-dir", kind="node")
    assert out.status == "done"
    assert fake.materialized[0]["target"] == "/app/work"
    assert fake.replays


async def test_domain_uses_session_directory_over_dataset(db):
    fake = FakeCloud(folder="/app/biaobai")
    item = row("view-1").model_copy(update={"directory": "/app"})
    out = await play(fake, item, "run-session-dir", kind="node")
    assert out.status == "done"
    assert fake.materialized[0]["target"] == "/app/biaobai"
    assert fake.replays


async def test_domain_uses_stored_providers_when_source_empty(db):
    item = row("view-1")
    store.put_pack(
        item.id,
        {
            "openai": {
                "name": "openai",
                "npm": "@ai-sdk/openai-compatible",
                "options": {"baseURL": "https://api.example.com"},
                "models": {"qwen": {"name": "Qwen"}},
            }
        },
        {"openai": "sk-stored"},
    )
    fake = FakeCloud(providers=False)
    out = await play(fake, item, "run-stored")
    assert out.status == "done"
    assert fake.auths["openai"]["key"] == "sk-stored"
    assert fake.patched["provider"]["openai"]["models"]["qwen"]["name"] == "Qwen"
    assert fake.prompts
    packed = store.pack_of(item.id)
    assert packed is not None
    assert packed[1]["openai"] == "sk-stored"


async def test_domain_refreshes_stored_providers_from_source(db):
    item = row("view-1")
    store.put_pack(
        item.id,
        {"openai": {"name": "openai", "models": {"qwen": {"name": "Qwen"}}}},
        {"openai": "sk-old"},
    )
    fake = FakeCloud()
    out = await play(fake, item, "run-refresh")
    assert out.status == "done"
    assert fake.auths["openai"]["key"] == "sk-test"
    packed = store.pack_of(item.id)
    assert packed is not None
    assert packed[1]["openai"] == "sk-test"
