import { describe, expect, it } from "bun:test"
import * as vscode from "vscode"
import type { Event } from "@kilocode/sdk/v2/client"
import { AttentionService, type AttentionNotice } from "../../src/services/attention/service"
import { childToParent, parentWithChildren, syncedChildSessions } from "../../src/services/attention/children"
import { CustomSoundIDs, resolveSoundID } from "../../src/services/attention/sound"
import { t } from "../../src/services/i18n"
import type { KiloConnectionService } from "../../src/services/cli-backend/connection-service"

type Kind = "question" | "permission" | "done" | "error"
type Cfg = ((section?: string, scope?: vscode.ConfigurationScope) => vscode.WorkspaceConfiguration) & {
  [key: string]: unknown
}

function setup(
  opts: {
    details?: (sessionID: string, directory?: string) => Promise<Omit<AttentionNotice, "message"> | undefined>
    notifications?: boolean
    osNotifications?: boolean
    sounds?: boolean
    focused?: boolean | (() => boolean)
    visible?: boolean | ((sessionID: string) => boolean)
    os?: (notice: AttentionNotice) => void
    show?: (sessionID: string, directory?: string) => void
    action?: boolean
    capture?: boolean
  } = {},
) {
  const sounds: Kind[] = []
  const messages: Array<{ message: string; style: "error" | "info" | "warning" }> = []
  const events: Array<(event: Event, directory?: string) => void> = []
  const states: Array<(state: "connecting" | "connected" | "disconnected" | "error") => void> = []
  const mocked = opts.notifications !== undefined || opts.osNotifications !== undefined || opts.capture === false
  const original = mocked ? (vscode.workspace.getConfiguration as unknown as Cfg) : undefined
  const info = mocked ? vscode.window.showInformationMessage : undefined
  const warning = mocked ? vscode.window.showWarningMessage : undefined
  const failure = mocked ? vscode.window.showErrorMessage : undefined
  if (mocked) {
    const cfg: Cfg = () =>
      ({
        get: <T>(key: string, value?: T): T => {
          if (key === "enabled") return (opts.sounds ?? false) as T
          if (key === "notifications") return (opts.notifications ?? true) as T
          if (key === "OSNotifications") return (opts.osNotifications ?? false) as T
          if (key === "sound") return (value ?? "default") as T
          return value as T
        },
        update: async () => {},
        has: () => false,
        inspect: () => undefined,
      }) as unknown as vscode.WorkspaceConfiguration
    ;(vscode.workspace as unknown as { getConfiguration: Cfg }).getConfiguration = cfg
    const action = t("kilocode:attention.show")
    ;(
      vscode.window as unknown as { showInformationMessage: typeof vscode.window.showInformationMessage }
    ).showInformationMessage = async (message: string) => {
      messages.push({ message, style: "info" })
      return (opts.action ? action : undefined) as never
    }
    ;(vscode.window as unknown as { showWarningMessage: typeof vscode.window.showWarningMessage }).showWarningMessage =
      async (message: string) => {
        messages.push({ message, style: "warning" })
        return (opts.action ? action : undefined) as never
      }
    ;(vscode.window as unknown as { showErrorMessage: typeof vscode.window.showErrorMessage }).showErrorMessage =
      async (message: string) => {
        messages.push({ message, style: "error" })
        return (opts.action ? action : undefined) as never
      }
  }
  const connection = {
    onEvent: (handler: (event: Event, directory?: string) => void) => {
      events.push(handler)
      return () => undefined
    },
    onStateChange: (handler: (state: "connecting" | "connected" | "disconnected" | "error") => void) => {
      states.push(handler)
      return () => undefined
    },
  } as unknown as KiloConnectionService
  const service = new AttentionService(connection, {
    details: opts.details,
    focused: () => (typeof opts.focused === "function" ? opts.focused() : (opts.focused ?? true)),
    visible: (sessionID) => (typeof opts.visible === "function" ? opts.visible(sessionID) : (opts.visible ?? false)),
    os: opts.os,
    show: opts.show,
  })
  if (opts.capture !== false) {
    ;(service as unknown as { notify: (kind: Kind) => void }).notify = (kind) => sounds.push(kind)
  }
  return {
    sounds,
    messages,
    event: (event: Event, directory?: string) => events[0]?.(event, directory),
    state: (state: "connecting" | "connected" | "disconnected" | "error") => states[0]?.(state),
    service,
    restore: () => {
      if (!mocked || !original || !info || !warning || !failure) return
      ;(vscode.workspace as unknown as { getConfiguration: Cfg }).getConfiguration = original
      ;(vscode.window as unknown as { showInformationMessage: typeof info }).showInformationMessage = info
      ;(vscode.window as unknown as { showWarningMessage: typeof warning }).showWarningMessage = warning
      ;(vscode.window as unknown as { showErrorMessage: typeof failure }).showErrorMessage = failure
    },
  }
}

function event(value: unknown) {
  return value as Event
}

function busy(sessionID = "s1") {
  return event({ type: "session.status", id: `b-${sessionID}`, properties: { sessionID, status: { type: "busy" } } })
}

function idle(reason?: string, sessionID = "s1") {
  return event({
    type: "session.status",
    id: `i-${sessionID}-${reason}`,
    properties: { sessionID, status: { type: "idle", ...(reason ? { reason } : {}) } },
  })
}

describe("AttentionService", () => {
  it("notifies completion once after a busy turn goes idle completed", () => {
    const test = setup()
    test.event(busy())
    test.event(idle("completed"))
    test.event(idle("completed"))

    expect(test.sounds).toEqual(["done"])
    test.service.dispose()
  })

  it("suppresses completions for child sessions and parents pending child results", () => {
    const test = setup()
    syncedChildSessions.add("child")
    parentWithChildren.add("parent")
    test.event(busy("child"))
    test.event(idle("completed", "child"))
    test.event(busy("parent"))
    test.event(idle("completed", "parent"))
    expect(test.sounds).toEqual([])

    // The child finishing releases the parent for the next real completion.
    test.event(busy("child2"))
    childToParent.set("child2", "parent")
    test.event(idle("completed", "child2"))
    test.event(busy("parent"))
    test.event(idle("completed", "parent"))
    expect(test.sounds).toEqual(["done"])
    test.service.dispose()
    syncedChildSessions.delete("child")
    parentWithChildren.delete("parent")
    childToParent.delete("child2")
  })

  it("skips completions that are not user-driven successes", () => {
    const test = setup()
    test.event(busy())
    test.event(idle("interrupted"))
    test.event(busy())
    test.event(idle("user_abort"))
    expect(test.sounds).toEqual([])
    test.service.dispose()
  })

  it("deduplicates question and permission requests until replied", () => {
    const test = setup()
    test.event(event({ type: "question.asked", id: "e1", properties: { sessionID: "s1" } }))
    test.event(event({ type: "question.asked", id: "e1", properties: { sessionID: "s1" } }))
    test.event(event({ type: "question.replied", id: "e2", properties: { sessionID: "s1", requestID: "e1" } }))
    test.event(event({ type: "question.asked", id: "e1", properties: { sessionID: "s1" } }))
    test.event(event({ type: "permission.asked", id: "p1", properties: { sessionID: "s1" } }))
    test.event(event({ type: "permission.asked", id: "p1", properties: { sessionID: "s1" } }))
    test.event(event({ type: "permission.replied", id: "p2", properties: { sessionID: "s1", requestID: "p1" } }))
    test.event(event({ type: "permission.asked", id: "p1", properties: { sessionID: "s1" } }))

    expect(test.sounds).toEqual(["question", "question", "permission", "permission"])
    test.service.dispose()
  })

  it("shows a VS Code notification when input is needed", () => {
    const test = setup({ notifications: true, capture: false })
    test.event(event({ type: "question.asked", id: "e1", properties: { sessionID: "s1" } }))

    expect(test.messages).toEqual([{ message: t("kilocode:attention.question"), style: "info" }])
    test.service.dispose()
    test.restore()
  })

  it("includes workspace and session details in VS Code notifications", async () => {
    const test = setup({
      notifications: true,
      capture: false,
      details: async () => ({ workspace: "kilo-vscode", session: "Add notifications" }),
    })
    test.event(event({ type: "question.asked", id: "e1", properties: { sessionID: "s1" } }))
    await Bun.sleep(0)

    expect(test.messages).toEqual([
      {
        message: `${t("kilocode:attention.question")} ${t("kilocode:attention.workspace")}: kilo-vscode | ${t("kilocode:attention.session")}: Add notifications`,
        style: "info",
      },
    ])
    test.service.dispose()
    test.restore()
  })

  it("marks sub-agent sessions in the notification", () => {
    const test = setup({ notifications: true, capture: false })
    syncedChildSessions.add("s1")
    test.event(event({ type: "permission.asked", id: "p1", properties: { sessionID: "s1" } }))
    expect(test.messages).toEqual([
      { message: `${t("kilocode:attention.subagent")} · ${t("kilocode:attention.permission")}`, style: "warning" },
    ])
    test.service.dispose()
    test.restore()
    syncedChildSessions.delete("s1")
  })

  it("fires both the OS and VS Code channels together while unfocused", async () => {
    const alerts: AttentionNotice[] = []
    const test = setup({
      notifications: true,
      osNotifications: true,
      focused: false,
      os: (notice) => alerts.push(notice),
      details: async () => ({ workspace: "kilo-vscode", session: "Add notifications" }),
      capture: false,
    })
    test.event(event({ type: "question.asked", id: "e1", properties: { sessionID: "s1" } }), "/repo")
    await Bun.sleep(0)

    expect(alerts).toEqual([
      { message: t("kilocode:attention.question"), workspace: "kilo-vscode", session: "Add notifications" },
    ])
    expect(test.messages.length).toBe(1)
    test.service.dispose()
    test.restore()
  })

  it("skips the alert when the session becomes visible while details resolve", async () => {
    let visible = false
    const test = setup({
      notifications: true,
      capture: false,
      visible: () => visible,
      details: async () => {
        visible = true
        return { workspace: "kilo-vscode", session: "Add notifications" }
      },
    })
    test.event(event({ type: "question.asked", id: "e1", properties: { sessionID: "s1" } }))
    await Bun.sleep(0)

    expect(test.messages).toEqual([])
    test.service.dispose()
    test.restore()
  })

  it("uses the VS Code channel when the window regains focus while details resolve", async () => {
    const alerts: AttentionNotice[] = []
    let focused = false
    const test = setup({
      notifications: true,
      osNotifications: true,
      capture: false,
      focused: () => focused,
      os: (notice) => alerts.push(notice),
      details: async () => {
        focused = true
        return { workspace: "kilo-vscode", session: "Add notifications" }
      },
    })
    test.event(event({ type: "question.asked", id: "e1", properties: { sessionID: "s1" } }))
    await Bun.sleep(0)

    expect(alerts).toEqual([])
    expect(test.messages.length).toBe(1)
    test.service.dispose()
    test.restore()
  })

  it("focuses TestAgent when the notification action is selected", async () => {
    const ids: string[] = []
    const test = setup({
      notifications: true,
      action: true,
      capture: false,
      show: (sessionID, directory) => ids.push(`${sessionID}:${directory}`),
    })
    test.event(event({ type: "question.asked", id: "e1", properties: { sessionID: "s1" } }), "/repo")
    await Promise.resolve()

    expect(ids).toEqual(["s1:/repo"])
    test.service.dispose()
    test.restore()
  })

  it("suppresses VS Code notifications while the session is visible", () => {
    const test = setup({ notifications: true, visible: true, capture: false })
    test.event(event({ type: "permission.asked", id: "p1", properties: { sessionID: "s1" } }))

    expect(test.messages).toEqual([])
    test.service.dispose()
    test.restore()
  })

  it("holds error notifications until the session goes idle", () => {
    const test = setup({ notifications: true, capture: false })
    test.event(busy())
    test.event(event({ type: "session.error", id: "x1", properties: { sessionID: "s1", error: { name: "ApiError" } } }))
    expect(test.messages).toEqual([])
    test.event(idle())

    expect(test.messages).toEqual([{ message: t("kilocode:attention.error"), style: "error" }])
    test.service.dispose()
    test.restore()
  })

  it("does not notify errors for idle sessions or user aborts", () => {
    const test = setup()
    test.event(
      event({
        type: "session.error",
        id: "x0",
        properties: { sessionID: "nosuch", error: { name: "ApiError" } },
      }),
    )
    test.event(busy())
    test.event(
      event({
        type: "session.error",
        id: "x1",
        properties: { sessionID: "s1", error: { name: "MessageAbortedError", data: { message: "Aborted" } } },
      }),
    )
    expect(test.sounds).toEqual([])
    test.service.dispose()
  })

  it("reports done instead of error when a retry recovers", () => {
    const test = setup({ notifications: true, capture: false })
    test.event(busy())
    test.event(event({ type: "session.error", id: "x1", properties: { sessionID: "s1", error: { name: "ApiError" } } }))
    test.event(event({ type: "session.status", id: "r1", properties: { sessionID: "s1", status: { type: "retry" } } }))
    test.event(idle("completed"))

    expect(test.messages).toEqual([{ message: t("kilocode:attention.done"), style: "info" }])
    test.service.dispose()
    test.restore()
  })

  it("clears transitions when the backend disconnects", () => {
    const test = setup()
    test.event(busy())
    test.state("disconnected")
    test.event(idle("completed"))

    expect(test.sounds).toEqual([])
    test.service.dispose()
  })
})

describe("attention defaults", () => {
  it("keeps attention sounds opt-in", async () => {
    const manifest = (await Bun.file(new URL("../../package.json", import.meta.url)).json()) as {
      contributes: { configuration: { properties: Record<string, { default?: unknown; enum?: unknown[] }> } }
    }
    const properties = manifest.contributes.configuration.properties

    expect(properties["testagent.new.attention.enabled"]?.default).toBe(false)
    expect(properties["testagent.new.attention.notifications"]?.default).toBe(true)
    expect(properties["testagent.new.attention.OSNotifications"]?.default).toBe(true)
    expect(properties["testagent.new.attention.sound"]?.default).toBe("default")
    expect(properties["testagent.new.attention.sound"]?.enum).toEqual(["default", "system", ...CustomSoundIDs])
    expect(properties["testagent.new.sounds.agent"]).toBeUndefined()
    expect(properties["testagent.new.sounds.permissions"]).toBeUndefined()
    expect(properties["testagent.new.sounds.errors"]).toBeUndefined()
    for (const key of ["agent", "permissions", "questions", "errors", "subagent"]) {
      expect(properties[`testagent.new.notifications.${key}`], key).toBeUndefined()
    }
    expect(properties["testagent.new.notifications.zhAnswer"]).toBeDefined()
  })

  it("resolves global sound choices safely", () => {
    expect(resolveSoundID("default")).toBe("default")
    expect(resolveSoundID("system")).toBe("system")
    expect(resolveSoundID("alert-04")).toBe("alert-04")
    expect(resolveSoundID("unknown")).toBe("default")
  })

  it("packages every selectable bundled sound", async () => {
    const exists = await Promise.all(
      CustomSoundIDs.map((name) => Bun.file(new URL(`../../audio-wav/${name}.wav`, import.meta.url)).exists()),
    )
    expect(exists.every(Boolean)).toBe(true)
  })
})
