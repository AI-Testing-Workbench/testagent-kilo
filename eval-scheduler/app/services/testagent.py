from __future__ import annotations

import asyncio
import time
from collections.abc import Callable
from typing import Any

import httpx

from app.config import Settings, settings
from app.schemas import Metrics, ModelRef
from app.services.sandbox import href


class AgentError(Exception):
    def __init__(self, message: str, status: int | None = None):
        super().__init__(message)
        self.status = status


def rec(value: Any) -> dict[str, Any] | None:
    return value if isinstance(value, dict) else None


def text_of(part: dict[str, Any]) -> str:
    if part.get("type") != "text":
        return ""
    value = part.get("text")
    return value.strip() if isinstance(value, str) else ""


def info_of(item: Any) -> dict[str, Any] | None:
    obj = rec(item)
    if not obj:
        return None
    return rec(obj.get("info")) or obj


def parts_of(item: Any) -> list[dict[str, Any]]:
    obj = rec(item)
    if not obj:
        return []
    parts = obj.get("parts")
    if not isinstance(parts, list):
        return []
    return [part for part in parts if isinstance(part, dict)]


def first_user(messages: list[Any]) -> str:
    return user_at(messages)


def user_at(messages: list[Any], mid: str | None = None) -> str:
    first = ""
    last = ""
    for item in messages:
        info = info_of(item)
        if not info:
            continue
        role = info.get("role")
        text = ""
        if role == "user":
            parts = parts_of(item)
            if not any(part.get("type") == "compaction" for part in parts):
                text = "\n".join(chunk for chunk in (text_of(part) for part in parts) if chunk)
            if text:
                last = text
                if not first:
                    first = text
        if mid and str(info.get("id") or "") == mid:
            if role == "user" and text:
                return text
            return last
    if mid:
        return ""
    return first


def first_id(messages: list[Any]) -> str:
    for item in messages:
        info = info_of(item)
        if not info or info.get("role") != "user":
            continue
        mid = info.get("id")
        if not isinstance(mid, str) or not mid:
            continue
        if user_at([item]):
            return mid
    return ""


def has_id(messages: list[Any], mid: str) -> bool:
    for item in messages:
        info = info_of(item) or {}
        if str(info.get("id") or "") == mid:
            return True
    return False


def ids_of(messages: list[Any]) -> set[str]:
    out: set[str] = set()
    for item in messages:
        info = info_of(item) or {}
        mid = info.get("id")
        if isinstance(mid, str) and mid:
            out.add(mid)
    return out


def later_of(messages: list[Any], mid: str) -> list[str]:
    ids: list[str] = []
    for item in messages:
        info = info_of(item) or {}
        value = info.get("id")
        if isinstance(value, str) and value:
            ids.append(value)
    if mid not in ids:
        return []
    return ids[ids.index(mid) :]


def draft(parts: list[dict[str, Any]]) -> dict[str, Any]:
    texts: list[str] = []
    thoughts: list[str] = []
    tools: list[dict[str, Any]] = []
    reasons: list[str] = []
    for part in parts:
        kind = part.get("type")
        if kind == "text":
            text = part.get("text")
            if isinstance(text, str) and text:
                texts.append(text)
        if kind == "reasoning":
            text = part.get("text")
            if isinstance(text, str) and text:
                thoughts.append(text)
        if kind == "tool" and part.get("tool"):
            state = rec(part.get("state")) or {}
            raw = rec(state.get("input")) or {}
            call = part.get("callID") or part.get("id") or ""
            tools.append({"tool": part["tool"], "callID": str(call), "input": raw})
        if kind == "step-finish":
            reason = part.get("reason")
            if isinstance(reason, str) and reason:
                reasons.append(reason)
    out: dict[str, Any] = {"tools": tools}
    if texts:
        out["text"] = "".join(texts)
    if thoughts:
        out["reasoning"] = "".join(thoughts)
    if reasons:
        out["reason"] = reasons[0]
    return out


def steps_of(messages: list[Any]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for item in messages:
        info = info_of(item) or {}
        mid = str(info.get("id") or "")
        parts = parts_of(item)
        for index, part in enumerate(parts):
            if part.get("type") != "step-start":
                continue
            pid = str(part.get("id") or "")
            if not mid or not pid:
                continue
            rest = parts[index + 1 :]
            cut = next((pos for pos, row in enumerate(rest) if row.get("type") == "step-start"), len(rest))
            body = rest[:cut]
            if not any(row.get("type") == "step-finish" for row in body):
                continue
            shot = part.get("snapshot")
            out.append(
                {
                    "messageId": mid,
                    "partId": pid,
                    "snapshot": shot if isinstance(shot, str) and shot else None,
                    "script": draft(body),
                }
            )
    return out


def step_of(messages: list[Any], mid: str | None = None, shot: str | None = None) -> dict[str, Any] | None:
    rows = steps_of(messages)
    if not rows:
        return None
    hits = rows
    wanted = (mid or "").strip()
    if wanted:
        role = None
        ids: list[str] = []
        for item in messages:
            info = info_of(item) or {}
            value = str(info.get("id") or "")
            if value:
                ids.append(value)
            if value == wanted:
                role = info.get("role")
        if wanted not in ids:
            return None
        if role == "assistant":
            hits = [row for row in rows if row["messageId"] == wanted]
        if role != "assistant":
            later = set(ids[ids.index(wanted) + 1 :])
            hits = [row for row in rows if row["messageId"] in later]
        if not hits:
            return None
    if shot:
        match = next((row for row in hits if row.get("snapshot") == shot), None)
        if match:
            return match
    return hits[0]


def child_id(part: dict[str, Any]) -> str | None:
    if part.get("type") != "tool" or part.get("tool") != "task":
        return None
    meta = rec(part.get("metadata")) or {}
    sid = meta.get("sessionId")
    if isinstance(sid, str) and sid:
        return sid
    state = rec(part.get("state")) or {}
    nested = rec(state.get("metadata")) or {}
    sid = nested.get("sessionId")
    return sid if isinstance(sid, str) and sid else None


KEEP = ("api", "name", "env", "id", "npm", "whitelist", "blacklist", "options", "models")


def has_model(data: dict[str, Any], model: ModelRef) -> bool:
    rows = data.get("all")
    if not isinstance(rows, list):
        return False
    for row in rows:
        if not isinstance(row, dict):
            continue
        if str(row.get("id") or "") != (model.provider or ""):
            continue
        models = row.get("models")
        if isinstance(models, dict) and model.id in models:
            return True
    return False


def keys_of(listed: dict[str, Any]) -> dict[str, str]:
    out: dict[str, str] = {}
    rows = listed.get("all")
    if not isinstance(rows, list):
        return out
    for row in rows:
        if not isinstance(row, dict):
            continue
        pid = row.get("id")
        key = row.get("key")
        if isinstance(pid, str) and pid and isinstance(key, str) and key:
            out[pid] = key
    return out


def entry_of(row: dict[str, Any]) -> dict[str, Any]:
    item: dict[str, Any] = {}
    for field in KEEP:
        if field not in row:
            continue
        item[field] = row[field]
    opts = rec(item.get("options"))
    if opts:
        item["options"] = {name: value for name, value in opts.items() if name != "apiKey"}
    return item


def from_row(row: dict[str, Any]) -> dict[str, Any]:
    pid = str(row.get("id") or "")
    models_in = rec(row.get("models")) or {}
    models: dict[str, Any] = {}
    for mid, model in models_in.items():
        if not isinstance(model, dict):
            continue
        info: dict[str, Any] = {"name": model.get("name") or mid}
        caps = rec(model.get("capabilities")) or {}
        if caps.get("reasoning"):
            info["reasoning"] = True
        models[mid] = info
    item: dict[str, Any] = {"name": row.get("name") or pid, "models": models}
    opts = rec(row.get("options"))
    if opts:
        item["options"] = {name: value for name, value in opts.items() if name not in ("apiKey", "key")}
    first = rec(next(iter(models_in.values()), None))
    npm = first.get("npm") if first else None
    api = rec(first.get("api") if first else None)
    if not npm and api:
        npm = api.get("npm")
    if isinstance(npm, str) and npm:
        item["npm"] = npm
    return item


def listed_brief(listed: dict[str, Any]) -> str:
    rows = listed.get("all")
    if not isinstance(rows, list) or not rows:
        return "none"
    out: list[str] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        pid = str(row.get("id") or "")
        if not pid:
            continue
        src = str(row.get("source") or "-")
        out.append(f"{pid}:{src}")
    return ",".join(out) or "none"


def pack(cfg: dict[str, Any], listed: dict[str, Any]) -> tuple[dict[str, Any], dict[str, str]]:
    providers = rec(cfg.get("provider")) or {}
    out: dict[str, Any] = {}
    for pid, item in providers.items():
        if pid == "test-llm" or not isinstance(item, dict):
            continue
        out[pid] = entry_of(item)
    if not out:
        rows = listed.get("all")
        if isinstance(rows, list):
            for row in rows:
                if not isinstance(row, dict):
                    continue
                pid = str(row.get("id") or "")
                if not pid or pid == "test-llm":
                    continue
                if row.get("source") not in ("config", "custom", "api", "env"):
                    continue
                out[pid] = from_row(row)
    keys = {pid: key for pid, key in keys_of(listed).items() if pid in out}
    return out, keys


def state_of(part: dict[str, Any]) -> dict[str, Any]:
    state = rec(part.get("state")) or {}
    time = rec(state.get("time")) or {}
    return {
        "status": state.get("status"),
        "start": time.get("start"),
        "end": time.get("end"),
    }


def settled(messages: list[Any]) -> bool:
    last = None
    pending = 0
    for item in messages:
        info = info_of(item) or {}
        if info.get("role") == "assistant":
            last = item
        for part in parts_of(item):
            if part.get("type") != "tool":
                continue
            if state_of(part).get("status") in ("pending", "running"):
                pending += 1
    if pending or not last:
        return False
    stamp = rec((info_of(last) or {}).get("time")) or {}
    return bool(stamp.get("completed"))


def metrics_of(messages: list[Any]) -> Metrics:
    tool_calls = 0
    tool_errors = 0
    subagents = 0
    compacted = 0
    prompts = 0
    questions = 0
    pending = 0
    input_tokens = 0
    output_tokens = 0
    total_tokens = 0
    has_total = False
    started: list[int] = []
    ended: list[int] = []
    seen: set[str] = set()

    for item in messages:
        info = info_of(item) or {}
        mid = str(info.get("id") or "")
        role = info.get("role")
        parts = parts_of(item)
        if role == "user" and not any(part.get("type") == "compaction" for part in parts):
            prompts += 1
        tokens = rec(info.get("tokens")) or {}
        if role == "assistant" and tokens:
            inp = tokens.get("input")
            out = tokens.get("output")
            if isinstance(inp, int):
                input_tokens += inp
            if isinstance(out, int):
                output_tokens += out
            tot = tokens.get("total")
            if isinstance(tot, int):
                total_tokens += tot
                has_total = True
        time = rec(info.get("time")) or {}
        created = time.get("created")
        completed = time.get("completed")
        if isinstance(created, int):
            started.append(created)
        if isinstance(completed, int):
            ended.append(completed)
        for index, part in enumerate(parts):
            key = str(part.get("id") or f"{mid}:{index}")
            if key in seen:
                continue
            seen.add(key)
            if part.get("type") == "compaction":
                compacted += 1
            if part.get("type") != "tool":
                continue
            tool_calls += 1
            status = state_of(part).get("status")
            if status == "error":
                tool_errors += 1
            if status in ("pending", "running"):
                pending += 1
            if part.get("tool") == "task":
                subagents += 1
            if part.get("tool") == "question":
                questions += 1

    elapsed = None
    if started and ended:
        elapsed = max(ended) - min(started)
        if elapsed < 0:
            elapsed = None

    data: dict[str, Any] = {}
    if tool_calls:
        data["toolCalls"] = tool_calls
        data["toolErrorCount"] = tool_errors
    elif tool_errors:
        data["toolErrorCount"] = tool_errors
    if subagents:
        data["subagentCount"] = subagents
    if compacted:
        data["compactedCount"] = compacted
    if prompts:
        data["userPromptCount"] = prompts + questions
    if input_tokens or output_tokens:
        data["inputTokens"] = input_tokens
        data["outputTokens"] = output_tokens
        data["totalTokens"] = total_tokens if has_total else input_tokens + output_tokens
    if elapsed is not None:
        data["elapsedMs"] = elapsed
    data["hitlCount"] = questions
    data["completed"] = pending == 0
    return Metrics.model_validate(data)


class Agent:
    def __init__(
        self,
        api: str,
        token: str,
        cfg: Settings | None = None,
        client: httpx.AsyncClient | None = None,
        directory: str | None = None,
    ):
        self.api = href(api)
        self.token = token
        self.cfg = cfg or settings()
        self.own = client is None
        self.http = client or httpx.AsyncClient(timeout=60.0)
        self.directory = directory or "/app"

    async def close(self) -> None:
        if self.own:
            await self.http.aclose()

    def headers(self) -> dict[str, str]:
        if not self.token:
            return {}
        value = self.token if self.token.lower().startswith("basic ") else f"Basic {self.token}"
        return {"Authorization": value}

    async def request(self, method: str, path: str, **kwargs: Any) -> httpx.Response:
        url = self.api + path
        kwargs.setdefault("headers", {})
        kwargs["headers"] = {**self.headers(), **kwargs["headers"]}
        scoped = kwargs.pop("scoped", True)
        params = dict(kwargs.get("params") or {})
        if scoped and self.directory and "directory" not in params:
            params["directory"] = self.directory
        if params:
            kwargs["params"] = params
        return await self.http.request(method, url, **kwargs)

    async def ready(self, timeout: int | None = None) -> None:
        limit = timeout or self.cfg.ready_timeout
        deadline = time.monotonic() + limit
        last = ""
        while time.monotonic() < deadline:
            if not self.token:
                await self.bootstrap()
            try:
                res = await self.request("GET", "/session")
                if res.status_code == 401:
                    self.token = ""
                    if not await self.bootstrap():
                        raise AgentError("testagent unauthorized: bootstrap failed")
                    last = f"{res.status_code} {res.text}"
                if res.status_code < 400:
                    return
                last = f"{res.status_code} {res.text}"
            except httpx.HTTPError as err:
                last = str(err)
            await asyncio.sleep(self.cfg.poll)
        raise AgentError(f"testagent not ready: {last}")

    async def bootstrap(self) -> bool:
        if not self.api:
            return False
        try:
            res = await self.http.get(self.api + "/testagent/server/auth", timeout=10.0)
            data = res.json()
        except (httpx.HTTPError, ValueError):
            return False
        if res.status_code >= 400 or not isinstance(data, dict):
            return False
        token = data.get("token")
        if not isinstance(token, str) or not token.strip():
            return False
        self.token = token.strip()
        return True

    async def messages(self, sid: str) -> list[Any]:
        res = await self.request("GET", f"/session/{sid}/message")
        if res.status_code == 404:
            raise AgentError(f"session {sid} not found", 404)
        if res.status_code >= 400:
            raise AgentError(f"messages failed: {res.status_code} {res.text}", res.status_code)
        data = res.json()
        return data if isinstance(data, list) else []

    async def session(self, sid: str) -> dict[str, Any]:
        res = await self.request("GET", f"/session/{sid}", scoped=False)
        if res.status_code == 404:
            raise AgentError(f"session {sid} not found", 404)
        if res.status_code >= 400:
            raise AgentError(f"session failed: {res.status_code} {res.text}", res.status_code)
        data = res.json()
        return data if isinstance(data, dict) else {}

    async def yolo(self) -> None:
        res = await self.request("PUT", "/testagent/yolo", json={"enabled": True})
        if res.status_code >= 400:
            raise AgentError(f"yolo failed: {res.status_code} {res.text}", res.status_code)

    async def materialize(self, sid: str, snapshot: str, target: str = "/app") -> None:
        res = await self.request(
            "POST",
            f"/session/{sid}/snapshot/materialize",
            json={"snapshot": snapshot, "target": target},
            timeout=float(self.cfg.ready_timeout),
        )
        if res.status_code >= 400:
            raise AgentError(f"materialize failed: {res.status_code} {res.text}", res.status_code)

    async def revert(self, sid: str, mid: str) -> None:
        res = await self.request("POST", f"/session/{sid}/revert", json={"messageID": mid})
        if res.status_code >= 400:
            raise AgentError(f"revert failed: {res.status_code} {res.text}", res.status_code)

    async def drop(self, sid: str, mid: str) -> None:
        res = await self.request("DELETE", f"/session/{sid}/message/{mid}")
        if res.status_code >= 400:
            raise AgentError(f"drop failed: {res.status_code} {res.text}", res.status_code)

    async def replay(self, sid: str, body: dict[str, Any]) -> None:
        res = await self.request(
            "POST",
            f"/session/{sid}/replay",
            json=body,
            timeout=float(self.cfg.run_timeout),
        )
        if res.status_code >= 400:
            raise AgentError(f"replay failed: {res.status_code} {res.text}", res.status_code)

    async def create(self, title: str | None = None) -> str:
        body: dict[str, Any] = {}
        if title:
            body["title"] = title
        res = await self.request("POST", "/session", json=body or None)
        if res.status_code >= 400:
            raise AgentError(f"create session failed: {res.status_code} {res.text}", res.status_code)
        data = res.json()
        sid = data.get("id") if isinstance(data, dict) else None
        if not isinstance(sid, str) or not sid:
            raise AgentError("create session returned no id")
        return sid

    async def config(self, directory: str | None = None) -> dict[str, Any]:
        params: dict[str, Any] = {}
        if directory:
            params["directory"] = directory
        res = await self.request("GET", "/config", params=params, scoped=directory is not None)
        if res.status_code >= 400:
            raise AgentError(f"config failed: {res.status_code} {res.text}", res.status_code)
        data = res.json()
        return data if isinstance(data, dict) else {}

    async def listed(self) -> dict[str, Any]:
        res = await self.request("GET", "/provider", scoped=False)
        if res.status_code >= 400:
            raise AgentError(f"provider failed: {res.status_code} {res.text}", res.status_code)
        data = res.json()
        return data if isinstance(data, dict) else {}

    async def auth(self, pid: str, key: str) -> None:
        res = await self.request(
            "PUT",
            f"/auth/{pid}",
            json={"type": "api", "key": key},
            scoped=False,
        )
        if res.status_code >= 400:
            raise AgentError(f"auth {pid} failed: {res.status_code}", res.status_code)

    async def patch(self, body: dict[str, Any]) -> None:
        res = await self.request("PATCH", "/global/config", json=body, scoped=False)
        if res.status_code >= 400:
            raise AgentError(f"config patch failed: {res.status_code} {res.text}", res.status_code)

    async def wait_model(self, model: ModelRef, timeout: int | None = None) -> None:
        limit = timeout or self.cfg.ready_timeout
        deadline = time.monotonic() + limit
        last = "missing"
        while time.monotonic() < deadline:
            try:
                if has_model(await self.listed(), model):
                    return
                last = "missing"
            except AgentError as err:
                last = str(err)
            await asyncio.sleep(self.cfg.poll)
        raise AgentError(f"clone missing model {model.provider}/{model.id}, last={last}")

    async def adopt(self, src: Agent, model: ModelRef) -> list[str]:
        providers, keys = await src.capture()
        return await self.install(providers, keys, model)

    async def capture(self) -> tuple[dict[str, Any], dict[str, str]]:
        cfg: dict[str, Any] = {}
        res = await self.request("GET", "/global/config", scoped=False)
        if res.status_code < 400:
            data = res.json()
            cfg = data if isinstance(data, dict) else {}
        if not rec(cfg.get("provider")):
            cfg = await self.config()
        if not rec(cfg.get("provider")):
            cfg = await self.config("/app")
        listed = await self.listed()
        return pack(cfg, listed)

    async def install(
        self,
        providers: dict[str, Any],
        keys: dict[str, str],
        model: ModelRef,
        need: bool = True,
    ) -> list[str]:
        if not providers:
            raise AgentError("source has no provider config")
        pid = model.provider or self.cfg.provider
        if need:
            if pid not in providers:
                raise AgentError(f"source missing provider {pid}")
            models = rec(providers[pid].get("models")) or {}
            if model.id not in models:
                raise AgentError(f"source missing model {pid}/{model.id}")
        for name, key in keys.items():
            await self.auth(name, key)
        await self.patch({"provider": providers})
        await self.ready()
        if need:
            await self.wait_model(model)
        return list(providers)

    async def prompt(self, sid: str, text: str, model: ModelRef) -> None:
        provider = model.provider or self.cfg.provider
        body = {
            "model": {"providerID": provider, "modelID": model.id},
            "parts": [{"type": "text", "text": text}],
        }
        res = await self.request("POST", f"/session/{sid}/prompt_async", json=body)
        if res.status_code >= 400:
            raise AgentError(f"prompt failed: {res.status_code} {res.text}", res.status_code)

    async def status(self, sid: str) -> str:
        res = await self.request("GET", "/session/status")
        if res.status_code >= 400:
            raise AgentError(f"status failed: {res.status_code} {res.text}", res.status_code)
        data = res.json()
        if not isinstance(data, dict):
            return "idle"
        item = rec(data.get(sid)) or {}
        value = item.get("type")
        if value in ("busy", "retry"):
            return value
        return "idle"

    async def idle(self, sid: str, timeout: int | None = None, log: Callable[[str], None] | None = None) -> str:
        limit = timeout or self.cfg.run_timeout
        deadline = time.monotonic() + limit
        last = "idle"
        seen = ""
        ticks = 0
        while time.monotonic() < deadline:
            last = await self.status(sid)
            ticks += 1
            if log and (last != seen or ticks % 15 == 0):
                seen = last
                log(f"status={last}")
            if last in ("busy", "retry"):
                await asyncio.sleep(self.cfg.poll)
                continue
            if settled(await self.messages(sid)):
                if log:
                    log("settled")
                return "idle"
            await asyncio.sleep(self.cfg.poll)
        raise AgentError(f"session {sid} timeout, status={last}")

    async def family(self, sid: str) -> list[Any]:
        seen: set[str] = set()
        queue = [sid]
        out: list[Any] = []
        while queue:
            current = queue.pop(0)
            if current in seen:
                continue
            seen.add(current)
            messages = await self.messages(current)
            out.extend(messages)
            for item in messages:
                for part in parts_of(item):
                    child = child_id(part)
                    if child and child not in seen:
                        queue.append(child)
        return out

    async def metrics(self, sid: str) -> Metrics:
        return metrics_of(await self.family(sid))
