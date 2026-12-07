from __future__ import annotations

import json
import logging

from app import clock, store
from app.schemas import Dataset, ModelRef, Play, Run
from app.services.sandbox import Box, Sandbox, SandboxError
from app.services.testagent import (
    Agent,
    AgentError,
    first_id,
    has_id,
    ids_of,
    info_of,
    later_of,
    listed_brief,
    metrics_of,
    rec,
    step_of,
    user_at,
)
from app.trace import Trace, clip

log = logging.getLogger("eval.domain")


class Skip(Exception):
    pass


class Fail(Exception):
    pass


def require(item: Dataset) -> None:
    if item.kind != "domain":
        raise Skip("not a domain dataset")
    if item.status != "active":
        raise Skip("dataset is not active")
    if not item.sandboxId or not item.userId or not item.sessionId:
        raise Skip("dataset missing sandboxId/userId/sessionId")
    if not item.snapshot:
        raise Skip("dataset has no snapshot")


def coords_of(item: Dataset) -> list[dict]:
    if not item.detail:
        return []
    try:
        raw = json.loads(item.detail)
    except json.JSONDecodeError:
        return []
    if not isinstance(raw, dict):
        return []
    groups = raw.get("matchCoords")
    if not isinstance(groups, list):
        return []
    out: list[dict] = []
    for group in groups:
        if not isinstance(group, dict):
            continue
        rows = group.get("coords")
        if not isinstance(rows, list):
            continue
        for coord in rows:
            if isinstance(coord, dict):
                out.append(coord)
    return out


def shot_of(item: Dataset, mid: str) -> str | None:
    for coord in coords_of(item):
        if str(coord.get("messageId") or "") != mid:
            continue
        shot = coord.get("snapshot")
        if isinstance(shot, str) and shot.strip():
            return shot
    return None


def bound(item: Dataset, run: Run) -> Dataset:
    mid = (run.messageId or "").strip()
    if not mid:
        return item
    shot = shot_of(item, mid) or item.snapshot
    return item.model_copy(update={"messageId": mid, "snapshot": shot})


async def probe(box: Sandbox, item: Dataset) -> Box:
    try:
        src = await box.get(item.sandboxId or "")
    except SandboxError as err:
        if err.status == 404:
            store.mark_alive(item.id, False)
            raise Skip("source sandbox not found") from err
        raise Fail(str(err)) from err
    if src.deleted or src.status in ("failed",):
        store.mark_alive(item.id, False)
        raise Skip(f"source sandbox unavailable: {src.status}")
    if not src.user:
        src.raw["user_id"] = item.userId
        src = Box(src.raw)
    store.mark_alive(item.id, True)
    return src


async def prompt_of(agent: Agent, item: Dataset) -> tuple[str, str]:
    try:
        messages = await agent.messages(item.sessionId or "")
    except AgentError as err:
        if err.status == 404:
            raise Fail("clone missing original session") from err
        raise Fail(str(err)) from err
    wanted = (item.messageId or "").strip()
    if wanted and not has_id(messages, wanted):
        raise Fail(f"message {wanted} not found")
    text = user_at(messages, wanted or None)
    if not text:
        text = (item.prompt or "").strip()
    if not text:
        raise Fail("no user prompt at message")
    return text, wanted or first_id(messages)


async def cwd(agent: Agent, item: Dataset, note: Trace) -> str:
    fallback = item.directory or "/app"
    sid = item.sessionId or ""
    if not sid:
        return fallback
    try:
        info = await agent.session(sid)
    except AgentError as err:
        note.warn(f"session directory failed: {err}")
        return fallback
    value = info.get("directory")
    nested = rec(info.get("info")) or {}
    if not (isinstance(value, str) and value.strip()):
        value = nested.get("directory")
    if isinstance(value, str) and value.strip():
        return value.strip()
    return fallback


async def place(agent: Agent, origin: Agent | None, item: Dataset, sid: str, shot: str, note: Trace) -> None:
    target = item.directory or "/app"
    note.info(f"materialize snapshot={shot} target={target}")
    await agent.materialize(sid, shot, target)
    note.info("materialize done")


async def resend(agent: Agent, origin: Agent | None, item: Dataset, model: ModelRef, sid: str, note: Trace) -> set[str]:
    prompt, mid = await prompt_of(agent, item)
    note.info(f"prompt={clip(prompt, 200)}")
    if mid:
        note.info(f"revert message={mid}")
        await agent.revert(sid, mid)
        note.info("revert done")
    await place(agent, origin, item, sid, item.snapshot or "", note)
    note.info(f"prompt_async model={model.provider}/{model.id}")
    kept = ids_of(await agent.messages(sid))
    await agent.prompt(sid, prompt, model)
    return kept


async def node(agent: Agent, origin: Agent | None, item: Dataset, sid: str, note: Trace) -> set[str]:
    try:
        messages = await agent.messages(sid)
    except AgentError as err:
        if err.status == 404:
            raise Fail("clone missing original session") from err
        raise Fail(str(err)) from err
    hit = step_of(messages, item.messageId, item.snapshot)
    if not hit:
        raise Fail("no completed model step to replay")
    shot = hit["snapshot"] or item.snapshot or ""
    if not shot:
        raise Fail("no snapshot to materialize")
    note.info(f"replay node message={hit['messageId']} part={hit['partId']}")
    await place(agent, origin, item, sid, shot, note)
    later = later_of(messages, hit["messageId"])
    for mid in reversed(later):
        note.info(f"drop message={mid}")
        await agent.drop(sid, mid)
    kept = ids_of(await agent.messages(sid))
    note.info("replay loop")
    await agent.replay(
        sid,
        {
            "messageID": hit["messageId"],
            "partID": hit["partId"],
            "mode": "loop",
            "script": hit["script"],
            "scripts": [hit["script"]],
        },
    )
    return kept


async def pack_for(origin: Agent | None, item: Dataset, note: Trace) -> tuple[dict, dict[str, str]]:
    live: tuple[dict, dict[str, str]] = ({}, {})
    if origin is not None:
        try:
            live = await origin.capture()
        except AgentError as err:
            note.warn(f"source providers failed: {err}")
        if not live[0]:
            try:
                note.warn(f"source providers empty listed={listed_brief(await origin.listed())}")
            except AgentError as err:
                note.warn(f"source provider list failed: {err}")
    if live[0]:
        store.put_pack(item.id, live[0], live[1])
        note.info(f"saved providers={','.join(live[0])}")
        return live
    stored = store.pack_of(item.id)
    if stored:
        note.info(f"use stored providers={','.join(stored[0])}")
        return stored
    return {}, {}


async def execute(run: Run, item: Dataset, model: ModelRef, box: Sandbox, play: Play = "call") -> Run:
    clone: Box | None = None
    agent: Agent | None = None
    note = Trace(run.jobId, run.id)
    run.startedAt = clock.iso()
    run.status = "cloning"
    store.put_run(run)
    note.info(
        f"start dataset={item.id} model={model.provider}/{model.id} "
        f"play={play} snapshot={item.snapshot} directory={item.directory or '/app'}"
    )
    try:
        item = bound(item, run)
        require(item)
        note.info(f"get source sandbox {item.sandboxId}")
        src = await probe(box, item)
        note.info(f"source status={src.status} user={src.user} deleted={src.deleted}")
        note.info(f"clone from {src.id}")
        clone = await box.clone(src)
        run.cloneSandboxId = clone.id
        store.put_run(run)
        note.info(f"clone created id={clone.id} status={clone.status}")
        note.info("wait clone ready")
        clone = await box.wait(clone.id, log=note.info)
        note.info(f"clone ready {clone.describe()}")
        run.status = "restoring"
        store.put_run(run)

        agent = Agent(clone.api, clone.token, client=box.http, directory=item.directory or "/app")
        note.info("wait testagent")
        if not agent.token:
            note.info("bootstrap testagent token")
        await agent.ready()
        note.info(f"testagent ready token={'yes' if agent.token else 'no'}")
        origin = None
        if src.api:
            origin = Agent(src.api, src.token, cfg=agent.cfg, client=box.http, directory=item.directory or "/app")
            note.info("copy source providers")
            try:
                if not origin.token:
                    note.info("bootstrap source token")
                await origin.ready()
            except AgentError as err:
                note.warn(f"source testagent not ready: {err}")
                origin = None
        providers, keys = await pack_for(origin, item, note)
        if providers:
            names = await agent.install(providers, keys, model, need=play != "node")
            note.info(f"copied providers={','.join(names)}")
        elif play == "node":
            note.warn("skip provider copy for node replay")
        else:
            raise Fail("source has no provider config")
        note.info("enable yolo")
        await agent.yolo()
        sid = item.sessionId or ""
        folder = await cwd(agent, item, note)
        if folder != (item.directory or "/app"):
            note.info(f"use session directory={folder}")
        item = item.model_copy(update={"directory": folder})
        agent.directory = folder
        if origin is not None:
            origin.directory = folder
        run.sessionId = sid
        run.status = "running"
        store.put_run(run)
        note.info(f"session={sid}")
        kept = (
            await node(agent, origin, item, sid, note)
            if play == "node"
            else await resend(agent, origin, item, model, sid, note)
        )
        note.info("wait idle")
        await agent.idle(sid, log=note.info)
        family = await agent.family(sid)
        fresh = [row for row in family if str((info_of(row) or {}).get("id") or "") not in kept]
        metrics = metrics_of(fresh or family)
        idle = await agent.status(sid)
        if metrics.completed is None:
            metrics.completed = idle == "idle"
        run.metrics = metrics
        run.status = "done"
        run.endedAt = clock.iso()
        store.put_run(run)
        note.info(
            f"done tools={metrics.toolCalls} errors={metrics.toolErrorCount} "
            f"elapsed={metrics.elapsedMs} completed={metrics.completed}"
        )
        return run
    except Skip as err:
        note.warn(str(err))
        run.status = "skipped"
        run.error = str(err)
        run.endedAt = clock.iso()
        store.put_run(run)
        return run
    except (Fail, SandboxError, AgentError) as err:
        note.error(str(err))
        run.status = "failed"
        run.error = str(err)
        run.endedAt = clock.iso()
        store.put_run(run)
        return run
    except Exception as err:
        log.exception("domain run crashed")
        note.error(f"crashed: {err}")
        run.status = "failed"
        run.error = str(err)
        run.endedAt = clock.iso()
        store.put_run(run)
        return run
    finally:
        if agent:
            await agent.close()
        if clone and clone.id:
            note.info(f"delete clone {clone.id}")
            try:
                await box.delete(clone.id)
                note.info("clone deleted")
            except SandboxError as err:
                log.warning("delete clone failed: %s", err)
                note.warn(f"delete clone failed: {err}")
