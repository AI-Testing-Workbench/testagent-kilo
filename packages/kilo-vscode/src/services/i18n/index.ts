/**
 * Minimal extension-side i18n used by the attention notification module.
 *
 * testagent_change - Upstream Kilo ships a full 20+ locale dictionary here.
 * The testagent fork only needs the attention strings and defaults to Chinese,
 * so this local shim keeps the same `t(key)` API and the same `"kilocode:*"`
 * key names, which keeps future upstream merges of `services/attention/` clean.
 * Replace this file with upstream's i18n package when the fork syncs it.
 */

const en: Record<string, string> = {
  "kilocode:attention.done": "TestAgent completed the task.",
  "kilocode:attention.question": "TestAgent needs your input.",
  "kilocode:attention.permission": "TestAgent needs permission.",
  "kilocode:attention.error": "TestAgent stopped the task with an error.",
  "kilocode:attention.show": "Show",
  "kilocode:attention.workspace": "Workspace",
  "kilocode:attention.session": "Session",
  "kilocode:attention.subagent": "Subtask",
  "kilocode:attention.test": "This is a test notification from TestAgent.",
  "kilocode:attention.unsupported": "OS notifications aren't supported on this platform.",
  "kilocode:attention.identity":
    "Could not determine this editor's notification identity, so native notifications are unavailable. VS Code notifications still work.",
}

const zh: Record<string, string> = {
  "kilocode:attention.done": "TestAgent 已完成任务。",
  "kilocode:attention.question": "TestAgent 需要你的输入。",
  "kilocode:attention.permission": "TestAgent 需要授权。",
  "kilocode:attention.error": "TestAgent 因错误停止了任务。",
  "kilocode:attention.show": "显示",
  "kilocode:attention.workspace": "工作区",
  "kilocode:attention.session": "会话",
  "kilocode:attention.subagent": "子任务",
  "kilocode:attention.test": "这是来自 TestAgent 的测试通知。",
  "kilocode:attention.unsupported": "此平台不支持操作系统通知。",
  "kilocode:attention.identity": "无法确定此编辑器的通知标识，原生通知不可用。VS Code 通知仍然有效。",
}

function locale(): string {
  const vscode = require("vscode") as typeof import("vscode")
  const lang = (vscode.env.language || "en").toLowerCase()
  return lang.startsWith("zh") ? "zh" : "en"
}

const bundles: Record<string, Record<string, string>> = { en, zh }

export function t(key: string, vars?: Record<string, string | number>): string {
  const dict = { ...en, ...(bundles[locale()] ?? {}) }
  let text = dict[key] ?? key
  if (vars) {
    for (const [k, v] of Object.entries(vars)) text = text.replaceAll(`{{${k}}}`, String(v))
  }
  return text
}
