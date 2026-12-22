import type { KiloClient, Session } from "@kilocode/sdk/v2/client"
import type { CreateWorktreeResult } from "./WorktreeManager"
import type { WorktreeStateManager } from "./WorktreeStateManager"
import { getErrorMessage } from "../kilo-provider-utils"
import { PLATFORM } from "./constants"
import { overlay, plan, type Msg, type Script, type Turn } from "./replay-plan"

export type ReplayArgs = {
  sessionId: string
  messageId: string
  partId: string
  snapshot: string
  directory: string
  mode?: "tools" | "loop" | "live"
  span?: "step" | "rest"
  prompt?: string
  note?: string
  script?: Script
}

export type ReplayCtx = {
  getClient: () => KiloClient
  createWorktreeOnDisk: (opts?: { baseBranch?: string }) => Promise<{
    worktree: { id: string }
    result: CreateWorktreeResult
  } | null>
  getStateManager: () => WorktreeStateManager | undefined
  registerWorktreeSession: (sessionId: string, directory: string) => void
  registerSession: (session: Session) => void
  notifyReady: (sessionId: string, result: CreateWorktreeResult, worktreeId: string) => void
  capture: (event: string, props: Record<string, unknown>) => void
  log: (...args: unknown[]) => void
}

type Result<T> = { ok: true; value: T } | { ok: false; error: string }
type Progress = (status: string, detail?: string, error?: string) => void

function modeOf(value: unknown): ReplayArgs["mode"] {
  if (value === "loop" || value === "live" || value === "tools") return value
  return
}

function scriptOf(value: unknown): Script | undefined {
  if (!value || typeof value !== "object") return
  const rec = value as Record<string, unknown>
  if (!Array.isArray(rec.tools)) return
  return {
    text: typeof rec.text === "string" ? rec.text : undefined,
    reasoning: typeof rec.reasoning === "string" ? rec.reasoning : undefined,
    tools: rec.tools.flatMap((item) => {
      if (!item || typeof item !== "object") return []
      const row = item as Record<string, unknown>
      if (typeof row.tool !== "string" || typeof row.callID !== "string") return []
      const input =
        row.input && typeof row.input === "object" && !Array.isArray(row.input)
          ? (row.input as Record<string, unknown>)
          : {}
      return [{ tool: row.tool, callID: row.callID, input }]
    }),
    reason: typeof rec.reason === "string" ? rec.reason : undefined,
  }
}

export function argsOf(
  msg: Record<string, unknown>,
  directory: string,
): ReplayArgs {
  return {
    sessionId: typeof msg.sessionID === "string" ? msg.sessionID : "",
    messageId: typeof msg.messageID === "string" ? msg.messageID : "",
    partId: typeof msg.partID === "string" ? msg.partID : "",
    snapshot: typeof msg.snapshot === "string" ? msg.snapshot : "",
    directory,
    mode: modeOf(msg.mode),
    span: msg.span === "rest" ? "rest" : undefined,
    prompt: typeof msg.prompt === "string" ? msg.prompt : undefined,
    note: typeof msg.note === "string" ? msg.note : undefined,
    script: scriptOf(msg.script),
  }
}

async function restore(ctx: ReplayCtx, args: ReplayArgs, target: string): Promise<Result<void>> {
  const client = clientOf(ctx, "replay materialize")
  if (!client) return { ok: false, error: "Not connected to CLI backend" }
  try {
    await client.session.materialize(
      {
        sessionID: args.sessionId,
        directory: args.directory,
        snapshot: args.snapshot,
        target,
      },
      { throwOnError: true },
    )
    return { ok: true, value: undefined }
  } catch (err) {
    return { ok: false, error: getErrorMessage(err) }
  }
}

async function origin(ctx: ReplayCtx, args: ReplayArgs): Promise<Result<Msg[]>> {
  const client = clientOf(ctx, "replay messages")
  if (!client) return { ok: false, error: "Not connected to CLI backend" }
  try {
    const { data } = await client.session.messages(
      { sessionID: args.sessionId, directory: args.directory },
      { throwOnError: true },
    )
    return { ok: true, value: data as Msg[] }
  } catch (err) {
    return { ok: false, error: getErrorMessage(err) }
  }
}

async function fork(ctx: ReplayCtx, args: ReplayArgs, dir: string, nextId?: string): Promise<Result<Session>> {
  const client = clientOf(ctx, "replay fork")
  if (!client) return { ok: false, error: "Not connected to CLI backend" }
  try {
    const { data } = await client.session.fork(
      {
        sessionID: args.sessionId,
        directory: dir,
        messageID: nextId,
      },
      { throwOnError: true },
    )
    return { ok: true, value: data }
  } catch (err) {
    const text = getErrorMessage(err)
    ctx.log("Replay fork failed:", text, err)
    return { ok: false, error: `Failed to fork session: ${text}` }
  }
}

async function copied(ctx: ReplayCtx, sessionId: string, dir: string): Promise<Result<Msg[]>> {
  const client = clientOf(ctx, "replay forked messages")
  if (!client) return { ok: false, error: "Not connected to CLI backend" }
  try {
    const { data } = await client.session.messages({ sessionID: sessionId, directory: dir }, { throwOnError: true })
    return { ok: true, value: data as Msg[] }
  } catch (err) {
    return { ok: false, error: getErrorMessage(err) }
  }
}

async function patch(
  ctx: ReplayCtx,
  sessionId: string,
  dir: string,
  prompt?: string,
  note?: string,
): Promise<Result<void>> {
  if (prompt === undefined && !note) return { ok: true, value: undefined }
  const client = clientOf(ctx, "replay patch")
  if (!client) return { ok: false, error: "Not connected to CLI backend" }
  const rows = await copied(ctx, sessionId, dir)
  if (!rows.ok) return rows
  const last = [...rows.value].reverse().find((item) => item.info.role === "user")
  if (!last) return { ok: false, error: "User message not found" }
  const part = last.parts.find((item) => item.type === "text" && !item.synthetic && !item.ignored)
  if (!part?.id) return { ok: false, error: "User text not found" }
  const base = prompt ?? part.text ?? ""
  const text = note ? `${base}${base ? "\n\n" : ""}${note}` : base
  try {
    await client.part.update(
      {
        sessionID: sessionId,
        messageID: last.info.id,
        partID: part.id,
        directory: dir,
        part: {
          ...part,
          id: part.id,
          type: "text",
          text,
          sessionID: sessionId,
          messageID: last.info.id,
        } as never,
      },
      { throwOnError: true },
    )
    return { ok: true, value: undefined }
  } catch (err) {
    return { ok: false, error: getErrorMessage(err) }
  }
}

function mapped(
  source: Msg[],
  dest: Msg[],
  messageId: string,
  partId: string,
): Result<{ messageID: string; partID: string }> {
  const idx = source.findIndex((item) => item.info.id === messageId)
  if (idx < 0) return { ok: false, error: "Replay message not found" }
  const partIdx = source[idx].parts.findIndex((part) => part.id === partId)
  if (partIdx < 0) return { ok: false, error: "Replay step not found" }
  const clone = dest[idx]
  if (!clone) return { ok: false, error: "Forked message not found" }
  const part = clone.parts[partIdx]
  if (!part) return { ok: false, error: "Forked step not found" }
  return { ok: true, value: { messageID: clone.info.id, partID: part.id } }
}

async function play(
  ctx: ReplayCtx,
  sessionId: string,
  dir: string,
  messageID: string,
  partID: string,
  extra?: { mode: "live" } | { mode: "loop"; script: Script; scripts: Script[]; turns: Turn[] },
): Promise<Result<void>> {
  const client = clientOf(ctx, "replay step")
  if (!client) return { ok: false, error: "Not connected to CLI backend" }
  try {
    if (extra?.mode === "live") {
      await client.session.replay(
        { sessionID: sessionId, directory: dir, messageID, partID, mode: "live" },
        { throwOnError: true },
      )
      return { ok: true, value: undefined }
    }
    if (extra?.mode === "loop") {
      await client.session.replay(
        {
          sessionID: sessionId,
          directory: dir,
          messageID,
          partID,
          mode: "loop",
          script: extra.script,
          scripts: extra.scripts,
          turns: extra.turns.length ? (extra.turns as never) : undefined,
        },
        { throwOnError: true },
      )
      return { ok: true, value: undefined }
    }
    await client.session.replay(
      { sessionID: sessionId, directory: dir, messageID, partID },
      { throwOnError: true },
    )
    return { ok: true, value: undefined }
  } catch (err) {
    return { ok: false, error: `Failed to replay step: ${getErrorMessage(err)}` }
  }
}

function clientOf(ctx: ReplayCtx, label: string): KiloClient | undefined {
  try {
    return ctx.getClient()
  } catch (err) {
    ctx.log(`Client not available for ${label}:`, getErrorMessage(err))
    return undefined
  }
}

function register(
  ctx: ReplayCtx,
  session: Session,
  result: CreateWorktreeResult,
  worktreeId: string,
  sourceId: string,
): void {
  const state = ctx.getStateManager()
  if (state) state.addSession(session.id, worktreeId)
  ctx.registerWorktreeSession(session.id, result.path)
  ctx.notifyReady(session.id, result, worktreeId)
  ctx.registerSession(session)
  ctx.capture("Replay in Worktree", { source: PLATFORM, sessionId: session.id, worktreeId })
  ctx.log(`Replayed sidebar session ${sourceId} → worktree ${worktreeId} (session ${session.id})`)
}

/**
 * Replay a sidebar model step in a new worktree.
 * Restores the step snapshot, copies history through the clicked node,
 * then either calls the model, feeds recorded output through the agent loop, or re-runs tools.
 */
export async function replayInWorktree(ctx: ReplayCtx, args: ReplayArgs, progress: Progress): Promise<void> {
  if (!args.snapshot) return progress("error", undefined, "该步骤没有文件快照，无法回放")
  if (!args.partId) return progress("error", undefined, "缺少步骤 ID，无法回放")

  progress("creating", "Creating worktree...")
  const created = await ctx.createWorktreeOnDisk({})
  if (!created) return progress("error", undefined, "Failed to create worktree")

  progress("restoring", "Restoring snapshot...")
  const restored = await restore(ctx, args, created.result.path)
  if (!restored.ok) return progress("error", undefined, restored.error)

  const source = await origin(ctx, args)
  if (!source.ok) return progress("error", undefined, source.error)
  const idx = source.value.findIndex((item) => item.info.id === args.messageId)
  if (idx < 0) return progress("error", undefined, "Replay message not found")
  const next = source.value[idx + 1]
  const cutoff = args.mode === "loop" || args.mode === "live" ? args.messageId : next?.info.id

  progress("forking", "Starting session...")
  const forked = await fork(ctx, args, created.result.path, cutoff)
  if (!forked.ok) return progress("error", undefined, forked.error)

  const patched = await patch(ctx, forked.value.id, created.result.path, args.prompt, args.note)
  if (!patched.ok) return progress("error", undefined, patched.error)

  if (args.mode === "live") {
    register(ctx, forked.value, created.result, created.worktree.id, args.sessionId)
    progress("replaying", "Calling model...")
    const replayed = await play(ctx, forked.value.id, created.result.path, args.messageId, args.partId, {
      mode: "live",
    })
    if (!replayed.ok) return progress("error", undefined, replayed.error)
    progress("done")
    return
  }

  if (args.mode === "loop") {
    const span = args.span === "rest" ? "rest" : "step"
    const built = plan(source.value, args.messageId, args.partId, span)
    if (!built.ok) return progress("error", undefined, built.error)
    const first = overlay(built.value.scripts[0], args.script)
    const scripts = [first, ...built.value.scripts.slice(1)]
    ctx.log(
      `Loop replay ${span}: ${scripts.length} step(s), ${built.value.turns.length} later turn(s)`,
    )
    register(ctx, forked.value, created.result, created.worktree.id, args.sessionId)
    progress("replaying", span === "rest" ? "Replaying session..." : "Replaying step...")
    const replayed = await play(ctx, forked.value.id, created.result.path, args.messageId, args.partId, {
      mode: "loop",
      script: first,
      scripts,
      turns: built.value.turns,
    })
    if (!replayed.ok) return progress("error", undefined, replayed.error)
    progress("done")
    return
  }

  const dest = await copied(ctx, forked.value.id, created.result.path)
  if (!dest.ok) return progress("error", undefined, dest.error)
  const ids = mapped(source.value, dest.value, args.messageId, args.partId)
  if (!ids.ok) return progress("error", undefined, ids.error)

  register(ctx, forked.value, created.result, created.worktree.id, args.sessionId)

  progress("replaying", "Replaying step...")
  const replayed = await play(ctx, forked.value.id, created.result.path, ids.value.messageID, ids.value.partID)
  if (!replayed.ok) return progress("error", undefined, replayed.error)

  progress("done")
}
