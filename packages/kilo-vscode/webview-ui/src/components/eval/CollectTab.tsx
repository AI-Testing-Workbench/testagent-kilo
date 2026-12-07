/**
 * Collection rules for the evaluation scheduler.
 * session-manage remains the source of truth; this tab only hops through the extension.
 */

import { Component, For, Show, createSignal, onCleanup, onMount } from "solid-js"
import { Button } from "@kilocode/kilo-ui/button"
import { Dialog } from "@kilocode/kilo-ui/dialog"
import { useDialog } from "@kilocode/kilo-ui/context/dialog"
import { showToast } from "@kilocode/kilo-ui/toast"
import { useLanguage } from "../../context/language"
import { useVSCode } from "../../context/vscode"
import { formatRelativeDate } from "../../utils/date"
import type { EvalRule, EvalScan, ExtensionMessage } from "../../types/messages"
import CollectForm from "./CollectForm"

const CollectTab: Component = () => {
  const language = useLanguage()
  const vscode = useVSCode()
  const dialog = useDialog()
  const [rows, setRows] = createSignal<EvalRule[]>([])
  const [busy, setBusy] = createSignal(true)
  const [box, setBox] = createSignal("")
  const [sid, setSid] = createSignal("")
  const [sending, setSending] = createSignal(false)
  const [scans, setScans] = createSignal<EvalScan[]>([])
  const [picked, setPicked] = createSignal("")
  const timers: ReturnType<typeof setTimeout>[] = []
  const tick = { id: 0 as ReturnType<typeof setTimeout> | 0 }

  const load = () => {
    setBusy(true)
    vscode.postMessage({ type: "requestEvalRules" })
    vscode.postMessage({ type: "requestEvalScans" })
  }

  const watch = () => {
    for (const ms of [3000, 10000, 30000]) timers.push(setTimeout(load, ms))
  }

  const stop = () => {
    if (tick.id) clearTimeout(tick.id)
    tick.id = 0
  }

  const peek = (id: string) => {
    stop()
    tick.id = setTimeout(() => vscode.postMessage({ type: "requestEvalScan", id }), 2000)
  }

  const put = (scan: EvalScan) => {
    setScans((curr) => [scan, ...curr.filter((row) => row.id !== scan.id)])
  }

  const current = () => scans().find((row) => row.id === picked())

  const stat = (scan: EvalScan, key: string) => {
    const value = scan.stats?.[key]
    return typeof value === "number" ? value : 0
  }

  const unsub = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type === "evalRulesLoaded") {
      setRows(message.items)
      setBusy(false)
      if (message.message) {
        showToast({ variant: "error", title: language.t("eval.collect.loadFailed"), description: message.message })
      }
      return
    }
    if (message.type === "evalRuleSaved") {
      if (!message.ok) {
        showToast({
          variant: "error",
          title: language.t("eval.collect.saveFailed"),
          description: message.message,
        })
        return
      }
      showToast({
        variant: "success",
        title: language.t(message.ran ? "eval.collect.savedAndRun" : "eval.collect.saved"),
      })
      const rule = message.rule
      if (!rule) {
        load()
        return
      }
      setRows((curr) => {
        if (curr.every((row) => row.id !== rule.id)) return [rule, ...curr]
        return curr.map((row) => (row.id === rule.id ? rule : row))
      })
      if (message.ran) watch()
      return
    }
    if (message.type === "evalRuleRun") {
      if (!message.ok) {
        showToast({
          variant: "error",
          title: language.t("eval.collect.runFailed"),
          description: message.message,
        })
        return
      }
      showToast({ variant: "success", title: language.t("eval.collect.runRequested") })
      const rule = message.rule
      if (rule) setRows((curr) => curr.map((row) => (row.id === rule.id ? rule : row)))
      watch()
      return
    }
    if (message.type === "evalScansLoaded") {
      setScans(message.items)
      if (!picked() && message.items[0]) setPicked(message.items[0].id)
      if (message.message) {
        showToast({
          variant: "error",
          title: language.t("eval.collect.import.loadFailed"),
          description: message.message,
        })
      }
      return
    }
    if (message.type === "evalSessionScanned") {
      setSending(false)
      if (!message.ok) {
        showToast({
          variant: "error",
          title: language.t("eval.collect.import.failed"),
          description: message.message,
        })
        return
      }
      showToast({ variant: "success", title: language.t("eval.collect.import.ok") })
      const scan = message.scan
      if (!scan) return
      put(scan)
      setPicked(scan.id)
      if (scan.status === "queued") peek(scan.id)
      return
    }
    if (message.type === "evalScanLoaded") {
      if (!message.ok) {
        showToast({
          variant: "error",
          title: language.t("eval.collect.import.loadFailed"),
          description: message.message,
        })
        return
      }
      const scan = message.scan
      if (!scan) return
      put(scan)
      if (scan.id !== picked()) return
      if (scan.status === "queued") {
        peek(scan.id)
        return
      }
      if (scan.status === "failed") {
        showToast({
          variant: "error",
          title: language.t("eval.collect.import.status.failed"),
          description: scan.error,
        })
        return
      }
      showToast({
        variant: "success",
        title: language.t("eval.collect.import.status.done"),
        description: scan.collectionId
          ? language.t("eval.collect.import.collection", { id: scan.collectionId })
          : language.t("eval.collect.import.empty"),
      })
      return
    }
    if (message.type !== "evalRuleDeleted") return
    if (!message.ok) {
      showToast({
        variant: "error",
        title: language.t("eval.collect.deleteFailed"),
        description: message.message,
      })
      return
    }
    setRows((curr) => curr.filter((row) => row.id !== message.id))
  })

  onCleanup(() => {
    unsub()
    stop()
    for (const timer of timers) clearTimeout(timer)
  })
  onMount(load)

  const boxes = (item: EvalRule) => item.sandboxIds?.trim() || language.t("eval.collect.sandbox.all")

  const pace = (item: EvalRule) => {
    const secs = item.scheduleIerval
    if (secs > 0 && item.sandboxIds?.trim()) {
      return language.t("eval.collect.interval.seconds", { count: String(secs) })
    }
    if (secs > 0) return language.t("eval.collect.interval.needSandbox", { count: String(secs) })
    return language.t("eval.collect.interval.default")
  }

  const when = (item: EvalRule) => {
    const raw = item.updatedAt || item.createdAt
    if (!raw) return "—"
    return formatRelativeDate(raw.includes("T") ? raw : raw.replace(" ", "T"))
  }

  const last = (item: EvalRule) => {
    if (!item.lastRunTime) return "—"
    const raw = item.lastRunTime.includes("T") ? item.lastRunTime : item.lastRunTime.replace(" ", "T")
    const status = language.t(
      item.lastRunStatus === "failed" ? "eval.collect.lastRun.failed" : "eval.collect.lastRun.done",
    )
    return `${formatRelativeDate(raw)} · ${status}`
  }

  const lastTitle = (item: EvalRule) => {
    if (!item.lastRunTime) return ""
    const stats = item.lastRunStats?.stats
    const scanned = typeof stats?.scanned === "number" ? stats.scanned : 0
    const hit = typeof stats?.sessionsHit === "number" ? stats.sessionsHit : 0
    return language.t("eval.collect.lastRun.detail", { scanned: String(scanned), hit: String(hit) })
  }

  const run = (item: EvalRule) => {
    vscode.postMessage({ type: "runEvalRule", id: item.id })
  }

  const send = () => {
    const sandboxId = box().trim()
    const sessionId = sid().trim()
    if (!sandboxId || !sessionId) {
      showToast({ variant: "error", title: language.t("eval.collect.import.needIds") })
      return
    }
    setSending(true)
    vscode.postMessage({ type: "scanEvalSession", sandboxId, sessionId })
  }

  const create = () => {
    dialog.show(() => <CollectForm onClose={() => dialog.close()} onSaved={() => dialog.close()} />)
  }

  const edit = (item: EvalRule) => {
    dialog.show(() => <CollectForm item={item} onClose={() => dialog.close()} onSaved={() => dialog.close()} />)
  }

  const flip = (item: EvalRule) => {
    vscode.postMessage({
      type: "saveEvalRule",
      id: item.id,
      name: item.name,
      pattern: item.pattern,
      description: item.description,
      sandboxIds: item.sandboxIds,
      scheduleIerval: item.scheduleIerval,
      enabled: !item.enabled,
    })
  }

  const drop = (item: EvalRule) => {
    dialog.show(() => (
      <Dialog title={language.t("eval.collect.delete.title")} fit>
        <div class="dialog-confirm-body">
          <span>{language.t("eval.collect.delete.confirm", { name: item.name })}</span>
          <div class="dialog-confirm-actions">
            <Button variant="ghost" size="large" onClick={() => dialog.close()}>
              {language.t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              size="large"
              onClick={() => {
                vscode.postMessage({ type: "deleteEvalRule", id: item.id })
                dialog.close()
              }}
            >
              {language.t("eval.datasets.delete")}
            </Button>
          </div>
        </div>
      </Dialog>
    ))
  }

  return (
    <div class="eval-datasets">
      <div class="eval-toolbar">
        <div class="eval-toolbar-copy">
          <div class="eval-toolbar-title">{language.t("eval.tab.collect")}</div>
          <div class="eval-muted">{language.t("eval.collect.hint")}</div>
        </div>
        <Button size="small" onClick={create}>
          {language.t("eval.collect.create")}
        </Button>
      </div>
      <section class="eval-import">
        <div class="eval-toolbar-copy">
          <div class="eval-toolbar-title">{language.t("eval.collect.import.title")}</div>
          <div class="eval-muted">{language.t("eval.collect.import.hint")}</div>
        </div>
        <div class="eval-import-row">
          <label class="eval-field">
            <span class="eval-label">{language.t("eval.collect.import.sandbox")}</span>
            <input
              class="eval-input"
              type="text"
              maxlength={50}
              value={box()}
              onInput={(event) => setBox(event.currentTarget.value)}
            />
          </label>
          <label class="eval-field">
            <span class="eval-label">{language.t("eval.collect.import.session")}</span>
            <input
              class="eval-input"
              type="text"
              maxlength={50}
              value={sid()}
              onInput={(event) => setSid(event.currentTarget.value)}
            />
          </label>
          <Button size="small" disabled={sending()} onClick={send}>
            {language.t("eval.collect.import.submit")}
          </Button>
        </div>
        <div class="eval-import-log">
          <div class="eval-import-log-title">{language.t("eval.collect.import.log")}</div>
          <Show
            when={current()}
            fallback={<div class="eval-muted">{language.t("eval.collect.import.logHint")}</div>}
          >
            <div class="eval-import-detail">
              <div>
                {language.t("eval.collect.import.id")}: {current()?.id}
              </div>
              <div>
                {language.t("eval.collect.status")}:{" "}
                <span
                  class="eval-tag"
                  classList={{
                    "eval-tag--on": current()?.status === "done",
                    "eval-tag--off": current()?.status === "failed",
                  }}
                >
                  {language.t(`eval.collect.import.status.${current()?.status ?? "queued"}`)}
                </span>
              </div>
              <div>
                {language.t("eval.collect.import.sandbox")}: {current()?.sandboxId}
              </div>
              <div>
                {language.t("eval.collect.import.session")}: {current()?.sessionId}
              </div>
              <Show when={current()?.requestedTime}>
                <div>
                  {language.t("eval.collect.import.time")}: {current()?.requestedTime}
                </div>
              </Show>
              <Show when={current()?.ackedTime}>
                <div>
                  {language.t("eval.collect.import.acked")}: {current()?.ackedTime}
                </div>
              </Show>
              <Show when={current()?.status === "done"}>
                <div>
                  {language.t("eval.collect.import.messages", {
                    count: String(stat(current() as EvalScan, "messages")),
                  })}
                </div>
                <Show when={current()?.collectionId}>
                  <div>
                    {language.t("eval.collect.import.collection", { id: current()?.collectionId ?? "" })}
                  </div>
                </Show>
                <Show when={!current()?.collectionId && stat(current() as EvalScan, "messages") === 0}>
                  <div>{language.t("eval.collect.import.empty")}</div>
                </Show>
                <Show when={stat(current() as EvalScan, "durationMs") > 0}>
                  <div>
                    {language.t("eval.collect.import.duration", {
                      ms: String(stat(current() as EvalScan, "durationMs")),
                    })}
                  </div>
                </Show>
              </Show>
              <Show when={current()?.error}>
                <div class="eval-import-error">
                  {language.t("eval.collect.import.error")}: {current()?.error}
                </div>
              </Show>
            </div>
          </Show>
          <Show when={scans().length > 0}>
            <div class="eval-muted">{language.t("eval.collect.import.recent")}</div>
            <div class="eval-import-recent">
              <For each={scans()}>
                {(item) => (
                  <button
                    type="button"
                    class="eval-import-recent-item"
                    classList={{ "eval-import-recent-item--on": item.id === picked() }}
                    onClick={() => {
                      setPicked(item.id)
                      if (item.status === "queued") peek(item.id)
                    }}
                  >
                    <span
                      class="eval-tag"
                      classList={{
                        "eval-tag--on": item.status === "done",
                        "eval-tag--off": item.status === "failed",
                      }}
                    >
                      {language.t(`eval.collect.import.status.${item.status}`)}
                    </span>
                    <code>{item.sessionId}</code>
                    <Show when={item.status === "done"}>
                      <span>
                        {language.t("eval.collect.import.messages", { count: String(stat(item, "messages")) })}
                      </span>
                    </Show>
                    <Show when={item.error}>
                      <span class="eval-import-error">{item.error}</span>
                    </Show>
                  </button>
                )}
              </For>
            </div>
          </Show>
        </div>
      </section>
      <div class="eval-table-wrap">
        <Show when={busy()}>
          <div class="eval-view-empty">{language.t("common.loading")}</div>
        </Show>
        <Show when={!busy() && rows().length === 0}>
          <div class="eval-view-empty">{language.t("eval.collect.empty")}</div>
        </Show>
        <Show when={!busy() && rows().length > 0}>
          <table class="eval-table">
            <thead>
              <tr>
                <th>{language.t("eval.collect.name")}</th>
                <th>{language.t("eval.collect.sandbox")}</th>
                <th>{language.t("eval.collect.interval")}</th>
                <th>{language.t("eval.collect.status")}</th>
                <th>{language.t("eval.datasets.time")}</th>
                <th>{language.t("eval.collect.lastRun")}</th>
                <th>{language.t("eval.datasets.actions")}</th>
              </tr>
            </thead>
            <tbody>
              <For each={rows()}>
                {(item) => (
                  <tr>
                    <td>
                      <div class="eval-rule-stack">
                        <div class="eval-task">{item.name}</div>
                        <code class="eval-rule-pattern" title={item.pattern}>
                          {item.pattern}
                        </code>
                        <Show when={item.description}>
                          <div class="eval-muted">{item.description}</div>
                        </Show>
                      </div>
                    </td>
                    <td>{boxes(item)}</td>
                    <td>{pace(item)}</td>
                    <td>
                      <span
                        class="eval-tag"
                        classList={{ "eval-tag--on": item.enabled, "eval-tag--off": !item.enabled }}
                      >
                        {language.t(item.enabled ? "eval.collect.status.on" : "eval.collect.status.off")}
                      </span>
                    </td>
                    <td>{when(item)}</td>
                    <td title={lastTitle(item)}>{last(item)}</td>
                    <td>
                      <div class="eval-row-actions">
                        <button type="button" class="eval-action" disabled={!item.enabled} onClick={() => run(item)}>
                          {language.t("eval.collect.run")}
                        </button>
                        <button type="button" class="eval-action" onClick={() => edit(item)}>
                          {language.t("eval.collect.edit")}
                        </button>
                        <button type="button" class="eval-action" onClick={() => flip(item)}>
                          {language.t(item.enabled ? "eval.collect.disable" : "eval.collect.enable")}
                        </button>
                        <button type="button" class="eval-action eval-action--danger" onClick={() => drop(item)}>
                          {language.t("eval.datasets.delete")}
                        </button>
                      </div>
                    </td>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
        </Show>
      </div>
    </div>
  )
}

export default CollectTab
