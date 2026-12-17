/**
 * Pure model scores for the built-in text suite: five dimensions, then datasets.
 */

import Table from "./Table"
import { Component, For, Show, createMemo, createSignal, onCleanup, onMount } from "solid-js"
import { showToast } from "@kilocode/kilo-ui/toast"
import { Button } from "@kilocode/kilo-ui/button"
import { useLanguage } from "../../context/language"
import { useVSCode } from "../../context/vscode"
import { formatDate } from "../../utils/date"
import { EVAL_DATASETS, EVAL_KINDS } from "../../../../src/shared/eval-suite"
import type { EvalDimension, EvalModelReport, EvalReport } from "../../../../src/shared/eval-suite"
import type { ExtensionMessage } from "../../types/messages"
import Radar from "./Radar"
import ModelTrend from "./ModelTrend"
import { useDialog } from "@kilocode/kilo-ui/context/dialog"

const ModelTab: Component<{ source: "real" | "mock"; analyze: (data: unknown) => void }> = (props) => {
  const request = { token: "" }
  const load = () => {
    request.token = crypto.randomUUID()
    vscode.postMessage({ type: "requestEvalResults", source: props.source, token: request.token })
  }
  const dialog = useDialog()
  const trend = (model: EvalModelReport, dataset?: string) => dialog.show(() => (
    <ModelTrend model={model} dataset={dataset} source={props.source} close={() => dialog.close()} />
  ))
  const language = useLanguage()
  const vscode = useVSCode()
  const [busy, setBusy] = createSignal(true)
  const [report, setReport] = createSignal<EvalReport | undefined>()
  const [syncing, setSyncing] = createSignal(false)
  const [detail, setDetail] = createSignal("")
  const [status, setStatus] = createSignal("")
  const timer = { id: undefined as ReturnType<typeof setTimeout> | undefined }

  const unsub = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type === "evalResultsSync") {
      if (props.source === "mock") return
      if (message.status === "running") {
        setSyncing(true)
        timer.id = setTimeout(() => vscode.postMessage({ type: "syncEvalResults", start: false }), 2000)
        return
      }
      setSyncing(false)
      if (message.status === "idle") return
      setStatus(message.status)
      setDetail(message.message)
      load()
      return
    }
    if (message.type !== "evalResultsLoaded" || message.token !== request.token) return
    setReport(message.report)
    setBusy(false)
    if (message.message) {
      showToast({ variant: "error", title: language.t("eval.results.loadFailed"), description: message.message })
    }
  })

  onCleanup(() => {
    unsub()
    if (timer.id) clearTimeout(timer.id)
  })
  onMount(() => {
    load()
    if (props.source === "real") vscode.postMessage({ type: "syncEvalResults", start: false })
  })

  const models = createMemo(() => report()?.models || [])
  const mock = () => props.source === "mock"
  const datasets = createMemo(() => EVAL_DATASETS.filter((item) =>
    mock() || models().some((model) =>
      model.datasets.some((row) => row.id === item.id && (row.scoreId || row.score != null)),
    ),
  ))
  const dimension = (model: EvalModelReport, kind: string) => {
    if (!mock()) return model.dimensions[kind as EvalDimension] ?? null
    const values = model.datasets.flatMap((row) =>
      row.kind === kind && row.score != null ? [row.score] : [],
    )
    return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null
  }

  const label = (id: EvalDimension) => {
    const hit = EVAL_KINDS.find((row) => row.id === id)
    if (!hit) return id
    return language.t(hit.key)
  }

  const text = (n: number | null) => {
    if (n == null) return "—"
    return n.toFixed(1)
  }

  const peak = (pick: (row: EvalModelReport) => number | null) => {
    const nums = models()
      .map(pick)
      .filter((n): n is number => n != null)
    if (nums.length === 0) return null
    return Math.max(...nums)
  }

  const win = (n: number | null, best: number | null) => n != null && best != null && n === best

  const setScore = (model: EvalModelReport, id: string) => model.datasets.find((row) => row.id === id)?.score ?? null

  return (
    <div class="eval-report">
      <div class="eval-toolbar">
        <div>
          <div class="eval-toolbar-title">{language.t("eval.tab.results")}</div>
          <div class="eval-muted">{language.t("eval.model.hint")}</div>
        </div>
        <div class="eval-toolbar-controls">
          <Button size="small" disabled={busy() || !models().length} onClick={() => props.analyze({
            type: "model", source: props.source, createdAt: report()?.createdAt,
            dimensions: EVAL_KINDS.map((item) => ({ id: item.id, name: label(item.id) })),
            models: models().map((model) => ({
              name: model.name, provider: model.provider, createdAt: model.createdAt,
              dimensions: Object.fromEntries(EVAL_KINDS.map((item) => [item.id, dimension(model, item.id)])),
              datasets: datasets().map((item) => ({ id: item.id, name: item.name, dimension: item.kind, score: setScore(model, item.id) })),
            })),
          })}>
            {language.t("eval.analysis.start")}
          </Button>
          <Show when={report()}>
            <span class="eval-muted">{formatDate(report()!.createdAt)}</span>
          </Show>
          <Show when={props.source === "real"}>
            <Button
              size="small"
              disabled={syncing()}
              onClick={() => {
                setDetail("")
                setStatus("")
                setSyncing(true)
                vscode.postMessage({ type: "syncEvalResults", start: true })
              }}
            >
              {language.t(syncing() ? "eval.model.sync.running" : "eval.model.sync")}
            </Button>
          </Show>
        </div>
      </div>
      <Show when={status()}>
        <div class="eval-agent-note">
          <div>{language.t(status() === "done" ? "eval.model.sync.done" : "eval.model.sync.failed")}</div>
          <Show when={detail()}>
            <details>
              <summary>{language.t("eval.model.sync.details")}</summary>
              <pre class="eval-sync-log">{detail()}</pre>
            </details>
          </Show>
        </div>
      </Show>

      <Show when={busy()}>
        <div class="eval-view-empty">{language.t("common.loading")}</div>
      </Show>
      <Show when={!busy() && !models().length}>
        <div class="eval-view-empty">{language.t("eval.model.empty")}</div>
      </Show>
      <Show when={!busy() && models().length > 0}>
        <div class="eval-report-body">
          <section class="eval-report-block">
            <div class="eval-toolbar-title">{language.t("eval.model.dims")}</div>
            <div class="eval-trend-models">
              <For each={models()}>{(model) => (
                <div class="eval-trend-model">
                  <Button size="small" onClick={() => trend(model)}>
                    {model.name} · {language.t("eval.trend.title")}
                  </Button>
                  <span class="eval-muted">{model.createdAt ? formatDate(model.createdAt) : "—"}</span>
                </div>
              )}</For>
            </div>
            <Radar
              axes={EVAL_KINDS.map((row) => ({ id: row.id, label: label(row.id) }))}
              series={models().map((row) => ({
                id: row.id,
                name: row.name,
                score: (id: string) => dimension(row, id),
              }))}
            />
          </section>

          <section class="eval-report-block">
            <div class="eval-toolbar-title">{language.t("eval.model.sets")}</div>
            <div class="eval-table-wrap eval-table-wrap--auto">
              <Table
                name="scores"
                columns={[
                  { label: language.t("eval.datasets.type"), width: 150 },
                  { label: language.t("eval.datasets.name"), width: 215 },
                  ...models().map((model) => ({ label: model.name, width: 165, score: true, action: () => trend(model) })),
                ]}
              >
                <tbody>
                  <For each={datasets()}>
                    {(item) => (
                      <tr>
                        <td class="eval-muted">{label(item.kind)}</td>
                        <td>
                          <div class="eval-task">{item.name}</div>
                        </td>
                        <For each={models()}>
                          {(model) => (
                            <td
                              class="eval-score"
                              classList={{
                                "eval-score--best": win(
                                  setScore(model, item.id),
                                  peak((row) => setScore(row, item.id)),
                                ),
                              }}
                            >
                              <button
                                type="button"
                                class="eval-action"
                                title={language.t("eval.trend.title")}
                                onClick={() => trend(model, item.id)}
                              >
                                {text(setScore(model, item.id))}
                              </button>
                            </td>
                          )}
                        </For>
                      </tr>
                    )}
                  </For>
                </tbody>
              </Table>
            </div>
          </section>
        </div>
      </Show>
    </div>
  )
}

export default ModelTab
