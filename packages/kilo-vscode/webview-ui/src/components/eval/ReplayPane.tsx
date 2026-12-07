/**
 * Per-test-set replay comparison. Only tool-error counts differ across agent versions.
 */

import { Component, For, Show, createMemo } from "solid-js"
import { useLanguage } from "../../context/language"
import { AGENT_DOMAINS } from "../../../../src/shared/eval-agent"
import type { AgentReplay } from "../../../../src/shared/eval-agent"

function versions(rows: AgentReplay[]) {
  return rows
    .flatMap((row) => row.runs)
    .filter((run, index, all) => all.findIndex((item) => item.id === run.id) === index)
}

function errors(row: AgentReplay, id: string) {
  return row.runs.find((run) => run.id === id)?.toolErrorCount
}

function count(value: number | undefined) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—"
  return value.toLocaleString()
}

function gap(row: AgentReplay, ids: string[]) {
  if (ids.length < 2) return undefined
  const older = errors(row, ids[0])
  const newer = errors(row, ids[ids.length - 1])
  if (typeof older !== "number" || typeof newer !== "number") return undefined
  return newer - older
}

function sum(rows: AgentReplay[], id: string) {
  const nums = rows.map((row) => errors(row, id))
  if (nums.some((n) => typeof n !== "number")) return undefined
  return nums.reduce((total, n) => total + (n ?? 0), 0)
}

function gapText(value: number | undefined) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—"
  if (value > 0) return `+${value.toLocaleString()}`
  return value.toLocaleString()
}

function deltaClass(value: number | undefined) {
  if (typeof value !== "number") return {}
  return {
    "eval-delta--worse": value > 0,
    "eval-delta--better": value < 0,
  }
}

const ReplayPane: Component<{ rows: AgentReplay[] }> = (props) => {
  const language = useLanguage()
  const heads = createMemo(() => versions(props.rows))
  const ids = createMemo(() => heads().map((row) => row.id))

  const domainName = (id: string) => {
    const hit = AGENT_DOMAINS.find((row) => row.id === id)
    if (hit) return language.t(hit.key)
    return id
  }

  const totalGap = createMemo(() => {
    const keys = ids()
    if (keys.length < 2) return undefined
    const older = sum(props.rows, keys[0])
    const newer = sum(props.rows, keys[keys.length - 1])
    if (typeof older !== "number" || typeof newer !== "number") return undefined
    return newer - older
  })

  return (
    <div class="eval-report-body">
      <section class="eval-report-block">
        <div class="eval-toolbar">
          <div>
            <div class="eval-toolbar-title">{language.t("eval.agent.view.replay")}</div>
            <div class="eval-muted">{language.t("eval.agent.replay.hint")}</div>
          </div>
        </div>
        <Show when={props.rows.length === 0}>
          <div class="eval-view-empty">{language.t("eval.agent.replay.empty")}</div>
        </Show>
        <Show when={props.rows.length > 0}>
          <div class="eval-agent-scroll eval-metrics-table">
            <table class="eval-table eval-table--agent">
              <thead>
                <tr>
                  <th>{language.t("eval.agent.replay.task")}</th>
                  <th>{language.t("eval.agent.replay.domain")}</th>
                  <For each={heads()}>{(item) => <th class="eval-score">{item.name}</th>}</For>
                  <th class="eval-score">{language.t("eval.agent.replay.gap")}</th>
                </tr>
              </thead>
              <tbody>
                <For each={props.rows}>
                  {(row) => {
                    const delta = gap(row, ids())
                    return (
                      <tr>
                        <td class="eval-replay-task">{row.name}</td>
                        <td>{domainName(row.domain)}</td>
                        <For each={ids()}>{(id) => <td class="eval-score">{count(errors(row, id))}</td>}</For>
                        <td class="eval-score" classList={deltaClass(delta)}>
                          {gapText(delta)}
                        </td>
                      </tr>
                    )
                  }}
                </For>
              </tbody>
              <tfoot>
                <tr>
                  <td>{language.t("eval.agent.replay.total")}</td>
                  <td />
                  <For each={ids()}>{(id) => <td class="eval-score">{count(sum(props.rows, id))}</td>}</For>
                  <td class="eval-score" classList={deltaClass(totalGap())}>
                    {gapText(totalGap())}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </Show>
      </section>
    </div>
  )
}

export default ReplayPane
