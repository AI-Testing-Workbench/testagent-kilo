import { For, Show, createSignal, onCleanup, onMount, type Component } from "solid-js"
import { Button } from "@kilocode/kilo-ui/button"
import { Dialog } from "@kilocode/kilo-ui/dialog"
import { useDialog } from "@kilocode/kilo-ui/context/dialog"
import { useLanguage } from "../../context/language"
import { useVSCode } from "../../context/vscode"
import { formatDate } from "../../utils/date"
import type { EvalImport, EvalImportDetail, EvalImportKey, EvalImportPage } from "../../types/messages"
import Table from "./Table"

function criteria(row: EvalImport) {
  if (row.kind === "session") return row.sandboxId + " / " + row.sessionId
  return formatDate(row.filters.start ?? "") + " – " + formatDate(row.filters.end ?? "")
}

const ImportLog: Component<{ entry: EvalImportKey; close: () => void }> = (props) => {
  const language = useLanguage()
  const vscode = useVSCode()
  const [detail, setDetail] = createSignal<EvalImportDetail>()
  const [error, setError] = createSignal("")
  const state = { token: "", timer: 0 }
  const load = () => {
    window.clearTimeout(state.timer)
    state.token = crypto.randomUUID()
    vscode.postMessage({ type: "evalImport", token: state.token, action: "detail", ...props.entry })
  }
  onCleanup(vscode.onMessage((message) => {
    if (message.type !== "evalImportLoaded" || message.token !== state.token) return
    setError(message.message || "")
    if (!message.detail) return
    setDetail(message.detail)
    if (message.detail.entry.status === "queued" || message.detail.entry.stopping)
      state.timer = window.setTimeout(load, 2000)
  }))
  onMount(load)
  onCleanup(() => window.clearTimeout(state.timer))
  return (
    <Dialog title={language.t("eval.collect.import.log")} class="eval-dialog" size="large" fit>
      <div class="eval-import-log">
        <code>{props.entry.id}</code>
        <Show when={error()}><div class="eval-import-error">{error()}</div></Show>
        <Show when={detail()} fallback={<div>{language.t("common.loading")}</div>}>
          <div class="eval-import-detail">
            <div>{criteria(detail()!.entry)}</div>
            <div>
              {language.t("eval.collect.import.limit")} {detail()!.entry.maxMessages} · {detail()!.entry.image || language.t("eval.collect.import.image.default")}
            </div>
            <Show when={detail()!.entry.kind === "time"}>
              <div>
                {detail()!.entry.filters.containerType || language.t("eval.batch.all")} · {language.t("eval.batch.gitee")} {language.t(detail()!.entry.filters.configured ? "eval.batch.yes" : "eval.batch.no")}
              </div>
            </Show>
            <div>
              {language.t("eval.history.counts", { done: detail()!.entry.done, failed: detail()!.entry.failed, total: detail()!.entry.total, messages: detail()!.entry.messages })}
            </div>
            <Show when={detail()!.entry.stopping}><div>{language.t("eval.collect.stopping")}</div></Show>
          </div>
          <pre class="eval-history-log">{detail()!.logs.join("\n") || language.t("eval.history.noLogs")}</pre>
          <div class="eval-import-recent">
            <For each={detail()!.scans}>{(scan) => (
              <div class="eval-import-detail">
                <code>{scan.sandboxId} / {scan.sessionId}</code>
                <div>{language.t(`eval.collect.import.status.${scan.status}`)} · {scan.collectionId || "—"}</div>
                <Show when={scan.executionSandboxId}><div>{language.t("eval.collect.copy")} {scan.executionSandboxId}</div></Show>
                <Show when={scan.error}><div class="eval-import-error">{scan.error}</div></Show>
              </div>
            )}</For>
          </div>
        </Show>
        <div class="dialog-confirm-actions">
          <Button variant="ghost" onClick={load}>{language.t("eval.batch.refresh")}</Button>
          <Button onClick={props.close}>{language.t("common.close")}</Button>
        </div>
      </div>
    </Dialog>
  )
}

const ImportHistory: Component<{ open?: EvalImportKey; opened: () => void }> = (props) => {
  const language = useLanguage()
  const vscode = useVSCode()
  const dialog = useDialog()
  const [data, setData] = createSignal<EvalImportPage>()
  const [page, setPage] = createSignal(1)
  const [busy, setBusy] = createSignal(true)
  const [error, setError] = createSignal("")
  const state = { token: "", deleting: "", timer: 0 }
  const [deleting, setDeleting] = createSignal("")
  const load = () => {
    window.clearTimeout(state.timer)
    state.token = crypto.randomUUID()
    setBusy(true)
    vscode.postMessage({ type: "evalImport", token: state.token, action: "list", page: page(), limit: 20 })
  }
  const logs = (entry: EvalImportKey) => dialog.show(() => <ImportLog entry={entry} close={() => dialog.close()} />)
  const drop = (row: EvalImport) => dialog.show(() => (
    <Dialog title={language.t("eval.remove.title")} fit>
      <div class="dialog-confirm-body">
        <span>{language.t("eval.history.delete")}</span>
        <code class="eval-removal-detail">{row.id}</code>
        <div class="dialog-confirm-actions">
          <Button variant="ghost" onClick={() => dialog.close()}>{language.t("common.cancel")}</Button>
          <Button onClick={() => {
            dialog.close()
            state.deleting = crypto.randomUUID()
            setDeleting(row.id)
            vscode.postMessage({ type: "evalImport", action: "delete", token: state.deleting, kind: row.kind, id: row.id })
          }}>{language.t("eval.datasets.delete")}</Button>
        </div>
      </div>
    </Dialog>
  ))
  onCleanup(vscode.onMessage((message) => {
    if (message.type !== "evalImportLoaded") return
    if (message.token === state.deleting) {
      state.deleting = ""
      setDeleting("")
      setError(message.message || "")
      if (message.removed) load()
      return
    }
    if (message.token !== state.token) return
    setBusy(false)
    setError(message.message || "")
    if (!message.page) return
    if (!message.page.items.length && page() > 1) {
      setPage(Math.max(1, Math.ceil(message.page.total / 20)))
      load()
      return
    }
    setData(message.page)
    if (message.page.items.some((row) => row.status === "queued" || row.stopping))
      state.timer = window.setTimeout(load, 3000)
  }))
  onMount(() => {
    load()
    if (props.open) {
      logs(props.open)
      props.opened()
    }
  })
  onCleanup(() => window.clearTimeout(state.timer))
  return (
    <>
      <div class="eval-toolbar">
        <div>
          <div class="eval-toolbar-title">{language.t("eval.history.title")}</div>
          <div class="eval-muted">{language.t("eval.history.hint")}</div>
        </div>
        <div class="eval-toolbar-controls">
          <span>{language.t("eval.schedule.records.total", { count: data()?.total ?? 0 })}</span>
          <Button size="small" disabled={busy()} onClick={load}>{language.t("eval.batch.refresh")}</Button>
          <Button size="small" disabled={busy() || page() <= 1} onClick={() => { setPage(page() - 1); load() }}>{language.t("eval.schedule.records.prev")}</Button>
          <span>{page()} / {Math.max(1, Math.ceil((data()?.total ?? 0) / 20))}</span>
          <Button size="small" disabled={busy() || page() * 20 >= (data()?.total ?? 0)} onClick={() => { setPage(page() + 1); load() }}>{language.t("eval.schedule.records.next")}</Button>
        </div>
      </div>
      <Show when={error()}><div class="eval-import-error">{error()}</div></Show>
      <div class="eval-table-wrap">
        <Show when={!data() && busy()}><div class="eval-view-empty">{language.t("common.loading")}</div></Show>
        <Show when={data()?.items.length} fallback={<Show when={!busy() && !error()}><div class="eval-view-empty">{language.t("eval.history.empty")}</div></Show>}>
          <Table name="imports" columns={[
            { label: language.t("eval.collect.import.id"), width: 220 },
            { label: language.t("eval.datasets.type"), width: 130 },
            { label: language.t("eval.history.criteria"), width: 300 },
            { label: language.t("eval.collect.import.image"), width: 230 },
            { label: language.t("eval.collect.import.limit"), width: 115 },
            { label: language.t("eval.collect.import.time"), width: 190 },
            { label: language.t("eval.collect.status"), width: 110 },
            { label: language.t("eval.history.result"), width: 240 },
            { label: language.t("eval.datasets.actions"), width: 135 },
          ]}>
            <tbody>
              <For each={data()?.items}>{(row) => (
                <tr>
                  <td><code>{row.id}</code></td>
                  <td>{language.t(row.kind === "session" ? "eval.collect.import.title" : "eval.batch.title")}</td>
                  <td>{criteria(row)}</td>
                  <td>{row.image || language.t("eval.collect.import.image.default")}</td>
                  <td>{row.maxMessages}</td>
                  <td>{formatDate(row.requestedTime)}</td>
                  <td>{language.t(row.stopping ? "eval.collect.stopping" : `eval.collect.import.status.${row.status}`)}</td>
                  <td>{language.t("eval.history.counts", { done: row.done, failed: row.failed, total: row.total, messages: row.messages })}</td>
                  <td>
                    <div class="eval-actions">
                      <button type="button" class="eval-action" onClick={() => logs(row)}>{language.t("eval.schedule.log")}</button>
                      <button type="button" class="eval-action eval-action--danger" disabled={!!deleting() || row.status === "queued" || row.stopping} onClick={() => drop(row)}>{language.t("eval.datasets.delete")}</button>
                    </div>
                  </td>
                </tr>
              )}</For>
            </tbody>
          </Table>
        </Show>
      </div>
    </>
  )
}

export default ImportHistory
