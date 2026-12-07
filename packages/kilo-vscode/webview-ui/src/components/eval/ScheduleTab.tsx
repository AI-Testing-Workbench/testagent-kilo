/**
 * Built-in suites, saved jobs, and per-run history.
 */

import { Component, For, Show, createSignal, onCleanup, onMount } from "solid-js"
import { Button } from "@kilocode/kilo-ui/button"
import { Dialog } from "@kilocode/kilo-ui/dialog"
import { useDialog } from "@kilocode/kilo-ui/context/dialog"
import { showToast } from "@kilocode/kilo-ui/toast"
import { useLanguage } from "../../context/language"
import { useVSCode } from "../../context/vscode"
import { formatRelativeDate } from "../../utils/date"
import type { EvalJob, EvalRun, ExtensionMessage } from "../../types/messages"
import { EVAL_DATASETS } from "../../../../src/shared/eval-suite"
import { AGENT_DOMAINS } from "../../../../src/shared/eval-agent"
import ScheduleForm from "./ScheduleForm"
import BuiltinTab from "./BuiltinTab"

type Pane = "builtin" | "jobs" | "records"
type Suite = "evalscope" | "skillsbench"
type RecordKind = "domain" | "skillsbench" | "evalscope"

const PANES: { id: Pane; key: string }[] = [
  { id: "builtin", key: "eval.schedule.builtin" },
  { id: "jobs", key: "eval.schedule.jobs" },
  { id: "records", key: "eval.schedule.records" },
]

const SUITES: { id: Suite; name: string; scope: string; count: number }[] = [
  {
    id: "evalscope",
    name: "eval.schedule.suite.evalscope",
    scope: "eval.schedule.suite.evalscope.scope",
    count: EVAL_DATASETS.length,
  },
  {
    id: "skillsbench",
    name: "eval.schedule.suite.skillsbench",
    scope: "eval.schedule.suite.skillsbench.scope",
    count: AGENT_DOMAINS.length,
  },
]

const PAGE = 20

const RECORD_KINDS: { id: RecordKind | ""; key: string }[] = [
  { id: "", key: "eval.schedule.records.all" },
  { id: "domain", key: "eval.datasets.source.trace" },
  { id: "skillsbench", key: "eval.datasets.source.skillsbench" },
  { id: "evalscope", key: "eval.datasets.source.evalscope" },
]

const LogPane: Component<{ id: string; onClose: () => void }> = (props) => {
  const language = useLanguage()
  const vscode = useVSCode()
  const [text, setText] = createSignal("")
  const [busy, setBusy] = createSignal(true)

  const load = () => {
    setBusy(true)
    vscode.postMessage({ type: "requestEvalJobLog", id: props.id })
  }

  const unsub = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type !== "evalJobLogLoaded") return
    if (message.id !== props.id) return
    setBusy(false)
    setText(message.text || "")
    if (message.message) {
      showToast({
        variant: "error",
        title: language.t("eval.schedule.log.loadFailed"),
        description: message.message,
      })
    }
  })

  onCleanup(unsub)
  onMount(load)

  return (
    <Dialog title={language.t("eval.schedule.log.title")} class="eval-dialog" size="large" fit>
      <div class="eval-skill-dialog">
        <div class="eval-muted">{props.id}</div>
        <Show when={busy()}>
          <div class="eval-skill-empty">{language.t("common.loading")}</div>
        </Show>
        <Show when={!busy() && text()}>
          <pre class="eval-skill-body eval-log-body">{text()}</pre>
        </Show>
        <Show when={!busy() && !text()}>
          <div class="eval-skill-empty">{language.t("eval.schedule.log.empty")}</div>
        </Show>
        <div class="dialog-confirm-actions">
          <Button variant="ghost" size="large" onClick={load} disabled={busy()}>
            {language.t("eval.schedule.log.refresh")}
          </Button>
          <Button variant="primary" size="large" onClick={() => props.onClose()}>
            {language.t("common.close")}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

const ScheduleTab: Component = () => {
  const language = useLanguage()
  const vscode = useVSCode()
  const dialog = useDialog()
  const [rows, setRows] = createSignal<EvalJob[]>([])
  const [runs, setRuns] = createSignal<EvalRun[]>([])
  const [busy, setBusy] = createSignal(true)
  const [loadingRuns, setLoadingRuns] = createSignal(true)
  const [pane, setPane] = createSignal<Pane>("builtin")
  const [open, setOpen] = createSignal<Suite | undefined>()
  const [kind, setKind] = createSignal<RecordKind | "">("")
  const [page, setPage] = createSignal(1)
  const [total, setTotal] = createSignal(0)

  const load = () => {
    setBusy(true)
    vscode.postMessage({ type: "requestEvalJobs" })
  }

  const loadRuns = (next?: { kind?: RecordKind | ""; page?: number }) => {
    const filter = next?.kind ?? kind()
    const index = next?.page ?? page()
    setKind(filter)
    setPage(index)
    setLoadingRuns(true)
    vscode.postMessage({
      type: "requestEvalRuns",
      kind: filter || undefined,
      page: index,
      limit: PAGE,
    })
  }

  const unsub = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type === "evalJobsLoaded") {
      setRows(message.items)
      setBusy(false)
      if (message.message) {
        showToast({ variant: "error", title: language.t("eval.schedule.loadFailed"), description: message.message })
      }
      return
    }
    if (message.type === "evalRunsLoaded") {
      if ((message.kind || "") !== kind()) return
      if (message.page != null && message.page !== page()) return
      setRuns(message.items)
      setTotal(typeof message.total === "number" ? message.total : message.items.length)
      setLoadingRuns(false)
      if (message.message) {
        showToast({
          variant: "error",
          title: language.t("eval.schedule.records.loadFailed"),
          description: message.message,
        })
      }
      return
    }
    if (message.type !== "evalJobRan") return
    if (!message.ok || !message.job) {
      showToast({
        variant: "error",
        title: language.t("eval.schedule.runFailed"),
        description: message.message,
      })
      return
    }
    setRows((curr) => curr.map((row) => (row.id === message.job?.id ? message.job : row)))
    showToast({ variant: "success", title: language.t("eval.schedule.ran") })
    loadRuns()
  })

  onCleanup(unsub)
  onMount(() => {
    load()
    loadRuns()
  })

  const create = () => {
    dialog.show(() => (
      <ScheduleForm
        items={[]}
        pick={true}
        onClose={() => dialog.close()}
        onSaved={() => {
          dialog.close()
          load()
        }}
      />
    ))
  }

  const run = (item: EvalJob) => {
    vscode.postMessage({ type: "runEvalJob", id: item.id })
  }

  const logs = (id: string) => {
    dialog.show(() => <LogPane id={id} onClose={() => dialog.close()} />)
  }

  const when = (item: EvalJob) => {
    if (item.mode === "now") return language.t("eval.schedule.mode.now")
    if (item.cron) return item.cron
    if (!item.at) return language.t("eval.schedule.mode.later")
    return formatRelativeDate(item.at)
  }

  const status = (item: EvalJob) => {
    if (item.status === "pending") return language.t("eval.schedule.status.pending")
    if (item.status === "scheduled") return language.t("eval.schedule.status.scheduled")
    if (item.status === "running") return language.t("eval.schedule.status.running")
    if (item.status === "failed") return language.t("eval.schedule.status.failed")
    if (item.status === "cancelled") return language.t("eval.schedule.status.cancelled")
    return language.t("eval.schedule.status.done")
  }

  const runStatus = (item: EvalRun) => {
    if (item.status === "queued") return language.t("eval.schedule.run.queued")
    if (item.status === "cloning") return language.t("eval.schedule.run.cloning")
    if (item.status === "restoring") return language.t("eval.schedule.run.restoring")
    if (item.status === "running") return language.t("eval.schedule.status.running")
    if (item.status === "failed") return language.t("eval.schedule.status.failed")
    if (item.status === "skipped") return language.t("eval.schedule.run.skipped")
    return language.t("eval.schedule.status.done")
  }

  const source = (item: EvalRun) => {
    if (item.datasetKind === "skillsbench") return language.t("eval.datasets.source.skillsbench")
    if (item.datasetKind === "evalscope") return language.t("eval.datasets.source.evalscope")
    if (item.datasetKind === "domain") return language.t("eval.datasets.source.trace")
    return "—"
  }

  const last = () => Math.max(1, Math.ceil(total() / PAGE))

  const label = (item: EvalJob) => {
    if (item.suite === "builtin") return language.t("eval.schedule.suite.evalscope")
    if (item.suite === "skillsbench") return language.t("eval.schedule.suite.skillsbench")
    return item.datasetNames.join("、")
  }

  const play = (item: EvalJob) => {
    if (item.play === "node") return language.t("eval.schedule.play.node")
    if (item.play === "call") return language.t("eval.schedule.play.call")
    return ""
  }

  const saved = () => {
    setOpen(undefined)
    setPane("jobs")
    load()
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
              onClick={() => {
                setPane(item.id)
                setOpen(undefined)
                if (item.id === "jobs") load()
                if (item.id === "records") loadRuns()
              }}
            >
              {language.t(item.key)}
            </button>
          )}
        </For>
      </div>
      <Show when={pane() === "builtin" && !open()}>
        <div class="eval-toolbar">
          <div>
            <div class="eval-toolbar-title">{language.t("eval.schedule.builtin")}</div>
            <div class="eval-muted">{language.t("eval.schedule.builtin.listHint")}</div>
          </div>
        </div>
        <div class="eval-table-wrap">
          <table class="eval-table">
            <thead>
              <tr>
                <th>{language.t("eval.schedule.suite")}</th>
                <th>{language.t("eval.schedule.suite.scope")}</th>
                <th>{language.t("eval.schedule.when")}</th>
                <th>{language.t("eval.datasets.actions")}</th>
              </tr>
            </thead>
            <tbody>
              <For each={SUITES}>
                {(item) => (
                  <tr>
                    <td>
                      <div class="eval-task">{language.t(item.name)}</div>
                    </td>
                    <td>{language.t(item.scope, { count: item.count })}</td>
                    <td>{language.t("eval.schedule.builtin.cron")}</td>
                    <td>
                      <button type="button" class="eval-action" onClick={() => setOpen(item.id)}>
                        {language.t("eval.schedule.suite.detail")}
                      </button>
                    </td>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
        </div>
      </Show>
      <Show when={pane() === "builtin" ? open() : undefined} keyed>
        {(suite) => <BuiltinTab suite={suite} onBack={() => setOpen(undefined)} onSaved={saved} />}
      </Show>
      <Show when={pane() === "jobs"}>
        <div class="eval-toolbar">
          <span class="eval-toolbar-title">{language.t("eval.schedule.jobs")}</span>
          <Button size="small" onClick={create}>
            {language.t("eval.schedule.create")}
          </Button>
        </div>
        <div class="eval-table-wrap">
          <Show when={busy()}>
            <div class="eval-view-empty">{language.t("common.loading")}</div>
          </Show>
          <Show when={!busy() && rows().length === 0}>
            <div class="eval-view-empty">{language.t("eval.schedule.empty")}</div>
          </Show>
          <Show when={!busy() && rows().length > 0}>
            <table class="eval-table">
              <thead>
                <tr>
                  <th>{language.t("eval.schedule.datasets")}</th>
                  <th>{language.t("eval.schedule.model")}</th>
                  <th>{language.t("eval.schedule.when")}</th>
                  <th>{language.t("eval.schedule.status")}</th>
                  <th>{language.t("eval.datasets.time")}</th>
                  <th>{language.t("eval.datasets.actions")}</th>
                </tr>
              </thead>
              <tbody>
                <For each={rows()}>
                  {(item) => (
                    <tr>
                      <td>
                        <div class="eval-task">
                          {label(item)}
                        </div>
                        <Show when={play(item)}>
                          <div class="eval-muted">{play(item)}</div>
                        </Show>
                      </td>
                      <td>{item.modelNames?.join("、") || item.modelName}</td>
                      <td>{when(item)}</td>
                      <td>
                        <div>{status(item)}</div>
                        <Show when={item.error}>
                          <div class="eval-muted">{item.error}</div>
                        </Show>
                      </td>
                      <td>{formatRelativeDate(item.createdAt)}</td>
                      <td>
                        <div class="eval-actions">
                          <button type="button" class="eval-action" onClick={() => logs(item.id)}>
                            {language.t("eval.schedule.log")}
                          </button>
                          <button type="button" class="eval-action" onClick={() => run(item)}>
                            {language.t("eval.schedule.run")}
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
      </Show>
      <Show when={pane() === "records"}>
        <div class="eval-toolbar">
          <span class="eval-toolbar-title">{language.t("eval.schedule.records")}</span>
          <div class="eval-toolbar-controls">
            <label class="eval-inline">
              <span>{language.t("eval.datasets.type")}</span>
              <select
                class="eval-input eval-input--fit"
                value={kind()}
                onChange={(event) => loadRuns({ kind: event.currentTarget.value as RecordKind | "", page: 1 })}
              >
                <For each={RECORD_KINDS}>{(item) => <option value={item.id}>{language.t(item.key)}</option>}</For>
              </select>
            </label>
            <span class="eval-muted">{language.t("eval.schedule.records.total", { count: total() })}</span>
            <div class="eval-pager">
              <Button
                size="small"
                disabled={loadingRuns() || page() <= 1}
                onClick={() => loadRuns({ page: page() - 1 })}
              >
                {language.t("eval.schedule.records.prev")}
              </Button>
              <Button
                size="small"
                disabled={loadingRuns() || page() >= last()}
                onClick={() => loadRuns({ page: page() + 1 })}
              >
                {language.t("eval.schedule.records.next")}
              </Button>
            </div>
          </div>
        </div>
        <div class="eval-table-wrap">
          <Show when={loadingRuns()}>
            <div class="eval-view-empty">{language.t("common.loading")}</div>
          </Show>
          <Show when={!loadingRuns() && runs().length === 0}>
            <div class="eval-view-empty">{language.t("eval.schedule.records.empty")}</div>
          </Show>
          <Show when={!loadingRuns() && runs().length > 0}>
            <table class="eval-table">
              <thead>
                <tr>
                  <th>{language.t("eval.schedule.datasets")}</th>
                  <th>{language.t("eval.datasets.type")}</th>
                  <th>{language.t("eval.schedule.model")}</th>
                  <th>{language.t("eval.schedule.status")}</th>
                  <th>{language.t("eval.schedule.started")}</th>
                  <th>{language.t("eval.schedule.ended")}</th>
                  <th>{language.t("eval.schedule.tools")}</th>
                  <th>{language.t("eval.datasets.actions")}</th>
                </tr>
              </thead>
              <tbody>
                <For each={runs()}>
                  {(item) => (
                    <tr>
                      <td>
                        <div class="eval-task">{item.datasetName || item.datasetId}</div>
                        <div class="eval-muted">{item.jobId}</div>
                      </td>
                      <td>{source(item)}</td>
                      <td>{item.modelName || item.modelId}</td>
                      <td>
                        <div>{runStatus(item)}</div>
                        <Show when={item.error}>
                          <div class="eval-muted">{item.error}</div>
                        </Show>
                      </td>
                      <td>{item.startedAt ? formatRelativeDate(item.startedAt) : "—"}</td>
                      <td>{item.endedAt ? formatRelativeDate(item.endedAt) : "—"}</td>
                      <td>{item.metrics?.toolErrorCount ?? "—"}</td>
                      <td>
                        <button type="button" class="eval-action" onClick={() => logs(item.jobId)}>
                          {language.t("eval.schedule.log")}
                        </button>
                      </td>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
          </Show>
        </div>
      </Show>
    </div>
  )
}

export default ScheduleTab
