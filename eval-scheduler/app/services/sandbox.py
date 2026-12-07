from __future__ import annotations

import asyncio
import time
from collections.abc import Callable
from typing import Any

import httpx

from app.config import Settings, settings

OPERATOR = "mock-841jjc"


def href(value: str) -> str:
    text = (value or "").strip().rstrip("/")
    if not text:
        return ""
    if "://" in text:
        return text
    return "http://" + text


class SandboxError(Exception):
    def __init__(self, message: str, status: int | None = None):
        super().__init__(message)
        self.status = status


class Box:
    def __init__(self, data: dict[str, Any]):
        self.raw = data
        self.id = str(data.get("service_id") or "")
        self.user = str(data.get("user_id") or "")
        self.status = str(data.get("status") or "")
        self.api = href(str(data.get("api_url") or ""))
        self.token = str(data.get("api_token") or "")
        self.ssh = str(data.get("endpoint") or "")
        self.deleted = bool(data.get("business_deleted"))

    @property
    def ready(self) -> bool:
        return self.status == "running" and bool(self.api) and not self.deleted

    def describe(self) -> str:
        api = self.api or "missing"
        token = "yes" if self.token else "no"
        ssh = self.ssh or "missing"
        return f"status={self.status or 'unknown'} api={api} token={token} ssh={ssh} deleted={self.deleted}"


class Sandbox:
    def __init__(self, cfg: Settings | None = None, client: httpx.AsyncClient | None = None):
        self.cfg = cfg or settings()
        self.own = client is None
        self.http = client or httpx.AsyncClient(timeout=60.0)

    async def close(self) -> None:
        if self.own:
            await self.http.aclose()

    def headers(self) -> dict[str, str]:
        return {"X-Operator-User-ID": self.owner()}

    def owner(self) -> str:
        value = (self.cfg.operator or "").strip()
        return value or OPERATOR

    def auth(self) -> tuple[str, str] | None:
        if self.cfg.basic_user:
            return self.cfg.basic_user, self.cfg.basic_password
        return None

    async def request(self, method: str, path: str, **kwargs: Any) -> httpx.Response:
        url = self.cfg.sandbox.rstrip("/") + path
        kwargs.setdefault("headers", {})
        kwargs["headers"] = {**self.headers(), **kwargs["headers"]}
        auth = self.auth()
        if auth:
            kwargs.setdefault("auth", auth)
        return await self.http.request(method, url, **kwargs)

    async def get(self, sid: str) -> Box:
        res = await self.request("GET", f"/admin/containers/{sid}")
        if res.status_code == 404:
            raise SandboxError(f"sandbox {sid} not found", 404)
        if res.status_code >= 400:
            raise SandboxError(f"sandbox get failed: {res.status_code} {res.text}", res.status_code)
        return Box(res.json())

    async def clone(self, src: Box) -> Box:
        body: dict[str, Any] = {
            "authorize_general_account": False,
            "cpu": 1,
            "enable_testagent_auto_start": True,
            "expiration_hours": self.cfg.expiration,
            "from": src.id,
            "memory": 1,
            "replace": "",
            "skip_git": True,
            "type": str(src.raw.get("type") or "testagent_cloud"),
            "user_id": self.owner(),
        }
        image = src.raw.get("image")
        if isinstance(image, str) and image:
            body["image"] = image
        res = await self.request("POST", "/admin/containers", json=body, timeout=float(self.cfg.clone_timeout))
        if res.status_code >= 400:
            raise SandboxError(f"sandbox clone failed: {res.status_code} {res.text}", res.status_code)
        data = res.json()
        return Box(data)

    async def wait(
        self,
        sid: str,
        timeout: int | None = None,
        log: Callable[[str], None] | None = None,
    ) -> Box:
        limit = timeout or self.cfg.clone_timeout
        deadline = time.monotonic() + limit
        last: Box | None = None
        seen = ""
        while time.monotonic() < deadline:
            last = await self.get(sid)
            now = last.describe()
            if log and now != seen:
                seen = now
                log(f"wait {now}")
            if last.ready:
                return last
            if last.status == "failed":
                raise SandboxError(f"sandbox {sid} failed to start")
            await asyncio.sleep(self.cfg.poll)
        detail = last.describe() if last else "status=unknown"
        raise SandboxError(f"sandbox {sid} not ready, {detail}")

    async def delete(self, sid: str) -> None:
        if not sid:
            return
        res = await self.request("POST", f"/admin/containers/{sid}/delete")
        if res.status_code in (204, 404):
            return
        if res.status_code >= 400:
            raise SandboxError(f"sandbox delete failed: {res.status_code} {res.text}", res.status_code)
