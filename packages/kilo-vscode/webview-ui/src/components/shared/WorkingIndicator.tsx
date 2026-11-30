/**
 * WorkingIndicator component
 * Shows a spinner, status text, and elapsed time counter while the agent is active.
 * Matches the v1.0.25 working indicator UX.
 */

import { type Component, Show, createSignal, createEffect, onCleanup } from "solid-js"
import { Spinner } from "@kilocode/kilo-ui/spinner"
import { Button } from "@kilocode/kilo-ui/button"
import { Tooltip } from "@kilocode/kilo-ui/tooltip"
import { useSession } from "../../context/session"
import { useLanguage } from "../../context/language"
import { useVSCode } from "../../context/vscode"
import { WaitingForUserAvatar } from "./WaitingForUserAvatar"
import { ThinkingAvatar } from "./ThinkingAvatar"

export const WorkingIndicator: Component = () => {
  const session = useSession()
  const language = useLanguage()
  const vscode = useVSCode()

  const [elapsed, setElapsed] = createSignal(0)
  const [retryCountdown, setRetryCountdown] = createSignal(0)

  createEffect(() => {
    const since = session.busySince()
    const status = session.status()

    if (status === "idle" || !since) {
      setElapsed(0)
      return
    }

    setElapsed(Math.floor((Date.now() - since) / 1000))

    const id = setInterval(() => {
      setElapsed(Math.floor((Date.now() - since) / 1000))
    }, 1000)

    onCleanup(() => clearInterval(id))
  })

  createEffect(() => {
    const info = session.statusInfo()
    if (info.type !== "retry") {
      setRetryCountdown(0)
      return
    }

    const target = info.next
    setRetryCountdown(Math.max(0, Math.ceil((target - Date.now()) / 1000)))

    const id = setInterval(() => {
      const remaining = Math.max(0, Math.ceil((target - Date.now()) / 1000))
      setRetryCountdown(remaining)
      if (remaining <= 0) clearInterval(id)
    }, 1000)

    onCleanup(() => clearInterval(id))
  })

  const statusText = () => {
    // testagent_change start - 看门狗:长时间无 part 事件时降级提示,避免用户误以为仍在生成
    const stalled = session.stalledFor()
    if (stalled) {
      return language.t("session.status.stalled", { elapsed: formatSeconds(stalled) })
    }
    // testagent_change end
    const info = session.statusInfo()
    if (info.type === "retry") {
      const countdown = retryCountdown()
      const retryMsg = info.message || language.t("session.status.retry")
      return countdown > 0 ? `${retryMsg} (${countdown}s)` : retryMsg
    }
    if (info.type === "offline") {
      return info.message || language.t("session.status.offline")
    }
    return session.statusText() ?? language.t("ui.sessionTurn.status.thinking")
  }

  const formatSeconds = (s: number) => {
    if (s < 60) return `${s}s`
    const m = Math.floor(s / 60)
    const rem = s % 60
    return `${m}m ${rem}s`
  }

  const formatElapsed = () => {
    const s = elapsed()
    return formatSeconds(s)
  }

  const blocked = () => {
    const id = session.currentSessionID()
    const perms = session
      .permissions()
      .filter((p) => p.sessionID === id && !(p.tool && ["todowrite", "todoread"].includes(p.toolName)))
    const questions = session.questions().filter((q) => q.sessionID === id)
    const suggestions = session.suggestions().filter((s) => s.sessionID === id)
    return perms.length > 0 || questions.length > 0 || suggestions.length > 0
  }

  const isRetrying = () => session.statusInfo().type === "retry"

  const waitingForUser = () => {
    const text = session.statusText()
    return (
      text === language.t("ui.sessionTurn.status.delegatingWaitingPermission") ||
      text === language.t("ui.sessionTurn.status.delegatingWaitingQuestion")
    )
  }

  const handleCancelRetry = () => {
    const sid = session.currentSessionID()
    if (sid) {
      vscode.postMessage({ type: "abort", sessionID: sid, reason: "user_abort" })
    }
  }

  return (
    <Show when={session.status() !== "idle" && !blocked()}>
      <div class="working-indicator">
        <Show when={waitingForUser()} fallback={<ThinkingAvatar />}>
          <WaitingForUserAvatar />
        </Show>
        <Tooltip value={statusText()} placement="top">
          <span class="working-text">{statusText()}</span>
        </Tooltip>
        <Show when={elapsed() > 0}>
          <span class="working-elapsed">{formatElapsed()}</span>
        </Show>
        {/* testagent_change start - retry 或疑似断流时都提供停止按钮 */}
        <Show when={isRetrying() || session.stalledFor() !== undefined}>
          <Button
            variant="secondary"
            size="small"
            onClick={handleCancelRetry}
            class="working-cancel"
            style={{ "font-weight": "600", color: "var(--vscode-errorForeground, #f85149)" }}
          >
            {language.t("ui.sessionTurn.cancel") || "Cancel"}
          </Button>
        </Show>
        {/* testagent_change end */}
      </div>
    </Show>
  )
}
