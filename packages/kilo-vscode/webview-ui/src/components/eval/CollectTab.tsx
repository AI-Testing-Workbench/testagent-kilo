/**
 * Collection rules for the evaluation scheduler.
 * session-manage remains the source of truth; this tab only hops through the extension.
 */

import Table from "./Table"
import { Component, For, Show, createSignal, onCleanup, onMount } from "solid-js"
import { Button } from "@kilocode/kilo-ui/button"
import { Dialog } from "@kilocode/kilo-ui/dialog"
import { TextField } from "@kilocode/kilo-ui/text-field"
import { useDialog } from "@kilocode/kilo-ui/context/dialog"
import { showToast } from "@kilocode/kilo-ui/toast"
import { useLanguage } from "../../context/language"
import { useVSCode } from "../../context/vscode"
import { formatDate } from "../../utils/date"
import type { EvalImportKey, EvalRule, ExtensionMessage } from "../../types/messages"
import ImportHistory from "./ImportHistory"
import BatchImport from "./BatchImport"
import CollectForm from "./CollectForm"

type Pane = "rules" | "import" | "batch" | "history"

const PANES: { id: Pane; key: string }[] = [
  { id: "rules", key: "eval.tab.collect" },
  { id: "import", key: "eval.collect.import.title" },
  { id: "batch", key: "eval.batch.title" },
  { id: "history", key: "eval.history.title" },
]

const CollectTab: Component = () => {
  const language = useLanguage()
  const vscode = useVSCode()
  const dialog = useDialog()
  const [pane, setPane] = createSignal<Pane>("rules")
  const [rows, setRows] = createSignal<EvalRule[]>([])
  const [busy, setBusy] = createSignal(true)
  const [box, setBox] = createSignal("")
  const [sid, setSid] = createSignal("")
  const [limit, setLimit] = createSignal("100")
  const [images, setImages] = createSignal<string[]>([])
  const [image, setImage] = createSignal("")
  const [imageError, setImageError] = createSignal("")
  const [sending, setSending] = createSignal(false)
  const [record, setRecord] = createSignal<EvalImportKey>()
  const timers: ReturnType<typeof setTimeout>[] = []
  const opened = (kind: "session" | "time", id: string) => {
    setRecord({ kind, id })
    setPane("history")
  }

  const load = () => {
    setBusy(true)
    vscode.postMessage({ type: "requestEvalRules" })
  }

  const watch = () => {
    for (const ms of [3000, 10000, 30000]) timers.push(setTimeout(load, ms))
  }

  const unsub = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type === "evalImagesLoaded") {
      setImages(message.items)
      setImageError(message.message || "")
      return
    }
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
      opened("session", scan.id)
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
    for (const timer of timers) clearTimeout(timer)
  })
  onMount(() => {
    load()
    vscode.postMessage({ type: "requestEvalImages" })
  })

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
    return formatDate(raw.includes("T") ? raw : raw.replace(" ", "T"))
  }

  const last = (item: EvalRule) => {
    if (!item.lastRunTime) return "—"
    const raw = item.lastRunTime.includes("T") ? item.lastRunTime : item.lastRunTime.replace(" ", "T")
    const status = language.t(
      item.lastRunStatus === "failed" ? "eval.collect.lastRun.failed" : "eval.collect.lastRun.done",
    )
    return `${formatDate(raw)} · ${status}`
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

  const Options: Component = () => (
    <>
      <div class="eval-field">
        <TextField
          label={language.t("eval.collect.import.limit")}
          type="number"
          min={1}
          max={2147483647}
          step={1}
          required
          value={limit()}
          onChange={setLimit}
        />
      </div>
      <label class="eval-field">
        <span class="eval-label">{language.t("eval.collect.import.image")}</span>
        <select class="eval-input" value={image()} onChange={(event) => setImage(event.currentTarget.value)}>
          <option value="">{language.t("eval.collect.import.image.default")}</option>
          <For each={images()}>{(item) => <option value={item}>{item}</option>}</For>
        </select>
        <Show when={imageError()}><span class="eval-import-error">{imageError()}</span></Show>
      </label>
    </>
  )

  const send = () => {
    const sandboxId = box().trim()
    const sessionId = sid().trim()
    if (!sandboxId || !sessionId) {
      showToast({ variant: "error", title: language.t("eval.collect.import.needIds") })
      return
    }
    const count = Number(limit())
    if (!Number.isInteger(count) || count < 1 || count > 2147483647) {
      showToast({ variant: "error", title: language.t("eval.collect.import.needLimit") })
      return
    }
    setSending(true)
    vscode.postMessage({ type: "scanEvalSession", sandboxId, sessionId, maxMessages: count, image: image() || undefined })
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
      <div class="eval-subtabs">
        <For each={PANES}>
          {(item) => (
            <button
              type="button"
              class="eval-subtab"
              classList={{ "eval-subtab--active": pane() === item.id }}
              onClick={() => setPane(item.id)}
            >
              {language.t(item.key)}
            </button>
          )}
        </For>
      </div>
      <Show when={pane() === "rules"}>
        <div class="eval-toolbar">
          <div class="eval-toolbar-copy">
            <div class="eval-toolbar-title">{language.t("eval.tab.collect")}</div>
            <div class="eval-muted">{language.t("eval.collect.hint")}</div>
          </div>
          <Button size="small" onClick={create}>
            {language.t("eval.collect.create")}
          </Button>
        </div>
      </Show>
      <Show when={pane() === "batch"}>
        <BatchImport limit={Number(limit())} image={image()} created={(id) => opened("time", id)}>
          <Options />
        </BatchImport>
      </Show>
      <Show when={pane() === "import"}>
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
            <Options />
            <Button size="small" disabled={sending()} onClick={send}>
              {language.t("eval.collect.import.submit")}
            </Button>
          </div>
          <div class="eval-muted">{language.t("eval.history.submitHint")}</div>
        </section>
      </Show>
      <Show when={pane() === "history"}>
        <ImportHistory open={record()} opened={() => setRecord(undefined)} />
      </Show>
      <Show when={pane() === "rules"}>
        <div class="eval-table-wrap">
          <Show when={busy()}>
            <div class="eval-view-empty">{language.t("common.loading")}</div>
          </Show>
          <Show when={!busy() && rows().length === 0}>
            <div class="eval-view-empty">{language.t("eval.collect.empty")}</div>
          </Show>
          <Show when={!busy() && rows().length > 0}>
            <Table
              name="rules"
              columns={[
                { label: language.t("eval.collect.name"), width: 260 },
                { label: language.t("eval.collect.sandbox"), width: 180 },
                { label: language.t("eval.collect.interval"), width: 106 },
                { label: language.t("eval.collect.status"), width: 96 },
                { label: language.t("eval.datasets.time"), width: 186 },
                { label: language.t("eval.collect.lastRun"), width: 240 },
                { label: language.t("eval.datasets.actions"), width: 160 },
              ]}
            >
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
            </Table>
          </Show>
        </div>
      </Show>
    </div>
  )
}

export default CollectTab
