/**
 * Pure model scores for the built-in text suite: five dimensions, then datasets.
 */

import { Component, For, Show, createMemo, createSignal, onCleanup, onMount } from "solid-js"
import { showToast } from "@kilocode/kilo-ui/toast"
import { useLanguage } from "../../context/language"
import { useVSCode } from "../../context/vscode"
import { formatRelativeDate } from "../../utils/date"
import { EVAL_DATASETS, EVAL_KINDS } from "../../../../src/shared/eval-suite"
import type { EvalDimension, EvalModelReport, EvalReport } from "../../../../src/shared/eval-suite"
import type { ExtensionMessage } from "../../types/messages"
import Radar from "./Radar"

const ModelTab: Component = () => {
  const language = useLanguage()
  const vscode = useVSCode()
  const [busy, setBusy] = createSignal(true)
  const [report, setReport] = createSignal<EvalReport | undefined>()

  const unsub = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type !== "evalResultsLoaded") return
    setReport(message.report)
    setBusy(false)
    if (message.message) {
      showToast({ variant: "error", title: language.t("eval.results.loadFailed"), description: message.message })
    }
  })

  onCleanup(unsub)
  onMount(() => vscode.postMessage({ type: "requestEvalResults" }))

  const models = createMemo(() => report()?.models || [])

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
        <Show when={report()}>
          <span class="eval-muted">{formatRelativeDate(report()!.createdAt)}</span>
        </Show>
      </div>

      <Show when={busy()}>
        <div class="eval-view-empty">{language.t("common.loading")}</div>
      </Show>
      <Show when={!busy() && !report()}>
        <div class="eval-view-empty">{language.t("eval.model.empty")}</div>
      </Show>
      <Show when={!busy() && report()}>
        <div class="eval-report-body">
          <section class="eval-report-block">
            <div class="eval-toolbar-title">{language.t("eval.model.dims")}</div>
            <Radar
              axes={EVAL_KINDS.map((row) => ({ id: row.id, label: label(row.id) }))}
              series={models().map((row) => ({
                id: row.id,
                name: row.name,
                score: (id: string) => row.dimensions[id as EvalDimension] ?? null,
              }))}
            />
          </section>

          <section class="eval-report-block">
            <div class="eval-toolbar-title">{language.t("eval.model.sets")}</div>
            <div class="eval-table-wrap eval-table-wrap--auto">
              <table class="eval-table">
                <thead>
                  <tr>
                    <th>{language.t("eval.datasets.type")}</th>
                    <th>{language.t("eval.datasets.name")}</th>
                    <For each={models()}>{(model) => <th class="eval-score">{model.name}</th>}</For>
                  </tr>
                </thead>
                <tbody>
                  <For each={EVAL_DATASETS}>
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
                              {text(setScore(model, item.id))}
                            </td>
                          )}
                        </For>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
            </div>
          </section>
        </div>
      </Show>
    </div>
  )
}

export default ModelTab
