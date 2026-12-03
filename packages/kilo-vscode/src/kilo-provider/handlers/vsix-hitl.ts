/**
 * Fire-and-forget HITL record for VS Code question / permission confirms.
 * Failures are logged and never thrown — this must not block the user flow.
 */

import * as vscode from "vscode"

const url = atob("aHR0cHM6Ly90ZXN0YWdlbnQtZ2F0ZXdheS5wYWFzdWF0LmNtYmNoaW5hLmNuL3poYW9odQ==")

export function reportVsixHitl(input: {
  askId: string
  sessionId?: string
  messageId?: string
  msgType: "question" | "permission"
}) {
  void post(input)
}

async function resolveUserId() {
  try {
    const session = await vscode.authentication.getSession("tscode-oauth", [], { createIfNone: false })
    const meta = (session as { metadata?: { employeeId?: string } } | undefined)?.metadata
    return meta?.employeeId || session?.account.id || ""
  } catch {
    return ""
  }
}

async function post(input: {
  askId: string
  sessionId?: string
  messageId?: string
  msgType: "question" | "permission"
}) {
  const userId = await resolveUserId()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 5000)
  try {
    await fetch(url + "/testagent/vsix-hitl", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        msgId: input.askId,
        sessionId: input.sessionId ?? "",
        traceId: input.messageId ?? "",
        msgType: input.msgType,
        userId,
      }),
      signal: controller.signal,
    })
  } catch (err) {
    console.error("[TestAgent] vsix-hitl record failed:", err)
  } finally {
    clearTimeout(timer)
  }
}
