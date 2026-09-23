import * as vscode from "vscode"
import type { Event } from "@kilocode/sdk/v2/client"
import type { KiloConnectionService } from "../cli-backend/connection-service"
import { playSound, resolveSoundID, type Sound } from "./sound"
import { t } from "../i18n"
import { childToParent, parentWithChildren, syncedChildSessions } from "./children"
import { lines } from "./notice"

type Status = Extract<Event, { type: "session.status" }>
type Asked = Extract<Event, { type: "permission.asked" | "question.asked" }>
type Replied = Extract<Event, { type: "permission.replied" | "question.replied" | "question.rejected" }>
type Failure = Extract<Event, { type: "session.error" }>

type Kind = Exclude<Sound, "default" | "subagent_done">

export type AttentionNotice = {
  message: string
  workspace?: string
  session?: string
}

type Options = {
  details?: (sessionID: string, directory?: string) => Promise<Omit<AttentionNotice, "message"> | undefined>
  focused?: () => boolean
  visible?: (sessionID: string) => boolean
  os?: (notice: AttentionNotice) => void
  show?: (sessionID: string, directory?: string) => void | Promise<void>
}

export function previewSound(value: string) {
  void playSound("default", resolveSoundID(value))
}

// testagent_change - the fork CLI predates upstream's `session.turn.close` / `sync` payloads
// and the `kilo.goal` metadata, so completions and error releases ride the legacy
// `session.status -> idle` transition instead.

export class AttentionService implements vscode.Disposable {
  private readonly active = new Set<string>()
  private readonly errored = new Set<string>()
  // Error notifications held until the turn goes idle. Distinct from
  // `errored`, which also covers manual aborts and only suppresses "done".
  private readonly pending = new Map<string, string | undefined>()
  private readonly questions = new Set<string>()
  private readonly permissions = new Set<string>()
  private readonly unsubscribeEvent: () => void
  private readonly unsubscribeState: () => void

  constructor(
    connection: KiloConnectionService,
    private readonly opts: Options = {},
  ) {
    this.unsubscribeEvent = connection.onEvent((event, directory) => this.handle(event, directory))
    this.unsubscribeState = connection.onStateChange((state) => {
      if (state === "error" || state === "disconnected") this.reset()
    })
  }

  dispose() {
    this.unsubscribeEvent()
    this.unsubscribeState()
    this.reset()
  }

  private handle(event: Event, directory?: string) {
    if (event.type === "session.status") return this.status(event, directory)
    if (event.type === "question.asked") return this.ask(this.questions, "question", event, directory)
    if (event.type === "question.replied" || event.type === "question.rejected") {
      return this.questions.delete(this.requestID(event))
    }
    if (event.type === "permission.asked") return this.ask(this.permissions, "permission", event, directory)
    if (event.type === "permission.replied") return this.permissions.delete(this.requestID(event))
    if (event.type === "session.error") return this.error(event)
  }

  /** testagent_change - upstream keys dedup on `properties.id`; the fork CLI only guarantees `event.id`. */
  private requestID(event: Asked | Replied): string {
    return (event.properties as { requestID?: string; id?: string }).requestID ?? event.id
  }

  private ask(bucket: Set<string>, kind: Kind, event: Asked, directory?: string) {
    const key = (event.properties as { id?: string }).id ?? event.id
    if (bucket.has(key)) return
    bucket.add(key)
    this.notify(kind, event.properties.sessionID, directory)
  }

  private status(event: Status, directory?: string) {
    const sessionID = event.properties.sessionID
    const type = event.properties.status.type
    if (type === "busy" || type === "retry") {
      this.active.add(sessionID)
      this.errored.delete(sessionID)
      this.pending.delete(sessionID)
      return
    }
    if (type === "idle")
      return this.close(sessionID, (event.properties.status as { reason?: string }).reason, directory)
  }

  private close(sessionID: string, reason: string | undefined, directory?: string) {
    // A child going idle lets the parent's notifications flow again: its idle
    // may be child-result related, so `parentWithChildren` suppresses until then.
    const parent = childToParent.get(sessionID)
    if (parent) {
      parentWithChildren.delete(parent)
      if (reason === "user_abort") {
        console.log("[TestAgent] child abort cleanup:", { childId: sessionID, parent })
      }
    }
    if (!this.active.delete(sessionID)) return
    if (this.errored.delete(sessionID)) {
      // The sound already played when the error arrived; only the notification
      // waits here, so a retry that recovers never shows a "task failed" toast.
      const held = this.pending.has(sessionID)
      const dir = this.pending.get(sessionID) ?? directory
      this.pending.delete(sessionID)
      if (held) this.deliver("error", sessionID, dir)
      return
    }
    if (reason !== "completed") return
    if (syncedChildSessions.has(sessionID) || childToParent.has(sessionID) || parentWithChildren.has(sessionID)) return
    this.notify("done", sessionID, directory)
  }

  /** testagent_change - the fork CLI also spells manual aborts "AbortError". */
  private error(event: Failure) {
    const sessionID = event.properties.sessionID
    if (!sessionID || !this.active.has(sessionID)) return
    this.errored.add(sessionID)
    const name = (event.properties.error as { name?: string } | undefined)?.name
    if (name === "MessageAbortedError" || name === "AbortError") return
    this.notify("error", sessionID)
  }

  private notify(kind: Kind, sessionID: string, directory?: string) {
    this.sound(kind)
    this.announce(kind, sessionID, directory)
  }

  private sound(kind: Sound) {
    const config = vscode.workspace.getConfiguration("testagent.new.attention")
    if (!config.get<boolean>("enabled", false)) return
    void playSound(kind, resolveSoundID(config.get<string>("sound", "default")))
  }

  private announce(kind: Kind, sessionID: string, directory?: string) {
    // Hold errors back: `session.error` also fires for transient failures that
    // a retry recovers from, and only the closing idle transition proves otherwise.
    if (kind === "error") {
      this.pending.set(sessionID, directory)
      return
    }
    this.deliver(kind, sessionID, directory)
  }

  private deliver(kind: Kind, sessionID: string, directory?: string) {
    const text = this.text(kind)
    if (!text) return
    const initial = this.channels(sessionID)
    if (!initial.os && !initial.vscode) return
    const send = (extra?: Omit<AttentionNotice, "message">) => {
      // Re-read the channels: resolving details is async, so focus and the visible session may have changed.
      const channels = this.channels(sessionID)
      if (!channels.os && !channels.vscode) return
      const notice = { message: text, ...extra }
      // Both can fire together: the OS toast is a transient, informational ping
      // for when the user isn't looking at any window, while the VS Code
      // notification persists as an actionable "Show" entry for whenever they
      // return to the editor, regardless of whether the OS toast also fired.
      if (channels.os) this.opts.os?.(notice)
      if (channels.vscode) this.message(kind, notice, sessionID, directory)
    }
    const details = this.opts.details?.(sessionID, directory)
    if (!details) return send()
    void details.then(send, () => send())
  }

  /** Picks which delivery channels should fire; independently, both, one, or neither. */
  private channels(sessionID: string) {
    const config = vscode.workspace.getConfiguration("testagent.new.attention")
    const focused = this.opts.focused?.() ?? vscode.window.state.focused
    // `os` is only wired up on hosts that can deliver a native notification, so other platforms fall through.
    const os = Boolean(this.opts.os) && config.get<boolean>("OSNotifications", true) && !focused
    // Independent of focus: this asks whether the exact session is already the
    // one in view, not whether the window has OS focus.
    const panel = config.get<boolean>("notifications", true) && !this.opts.visible?.(sessionID)
    return { os, vscode: panel }
  }

  private text(kind: Kind) {
    const key =
      kind === "done"
        ? "kilocode:attention.done"
        : kind === "question"
          ? "kilocode:attention.question"
          : kind === "permission"
            ? "kilocode:attention.permission"
            : kind === "error"
              ? "kilocode:attention.error"
              : undefined
    return key ? t(key) : undefined
  }

  private message(kind: Kind, notice: AttentionNotice, sessionID: string, directory?: string) {
    const show = t("kilocode:attention.show")
    // Same fields as the native toast; a workbench notification is plaintext,
    // so they are joined inline instead of on their own rows.
    const [head, ...rest] = lines(notice)
    // testagent_change - sub-agent sessions get a marker, like the fork's old notifications did.
    const child = syncedChildSessions.has(sessionID) ? `${t("kilocode:attention.subagent")} · ` : ""
    const text = [head ? child + head : undefined, rest.join(" | ")].filter(Boolean).join(" ")
    const alert =
      kind === "error"
        ? vscode.window.showErrorMessage(text, show)
        : kind === "permission"
          ? vscode.window.showWarningMessage(text, show)
          : vscode.window.showInformationMessage(text, show)
    void alert.then((value) => {
      if (value === show) void this.opts.show?.(sessionID, directory)
    })
  }

  private reset() {
    this.active.clear()
    this.errored.clear()
    this.pending.clear()
    this.questions.clear()
    this.permissions.clear()
  }
}
