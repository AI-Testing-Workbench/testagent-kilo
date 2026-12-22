import Table from "./Table"
import ReplayTools from "./ReplayTools"
import { Button } from "@kilocode/kilo-ui/button"
import { useDialog } from "@kilocode/kilo-ui/context/dialog"
import { omitted, useRemoval } from "./Removal"
import { Component, For, Show, createMemo, createSignal } from "solid-js"
import { useLanguage } from "../../context/language"
import { formatDate } from "../../utils/date"
import type { AgentReplay, AgentReplayRun } from "../../../../src/shared/eval-agent"

const percent = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 })

const ReplayPane: Component<{ mock: boolean; refresh: () => void; rows: AgentReplay[]; runs: AgentReplayRun[]; analyze: (data: unknown) => void }> = (props) => {
  const language = useLanguage()
  const dialog = useDialog()
  const details = (run: AgentReplayRun) => dialog.show(() => <ReplayTools run={run} close={() => dialog.close()} />)
  const [view, setView] = createSignal<"runs" | "images">("runs")
  const Remove = useRemoval(props.refresh)
  const runs = createMemo(() => props.runs.filter((run) => !props.mock || !omitted("run:" + run.id)))
  const grouped = (image: string) => runs().filter((item) => item.image === image)
  const rows = createMemo(() => {
    if (!props.mock) return props.rows
    return props.rows.flatMap((row) => {
      const list = grouped(row.image)
      if (!list.length) return []
      const measured = list.filter((item) => item.toolCalls != null)
      const sum = (field: keyof AgentReplayRun) => measured.reduce((total, item) =>
        total + (typeof item[field] === "number" ? Number(item[field]) : 0), 0)
      return [{
        image: row.image,
        runs: list.length,
        measuredRuns: measured.length,
        toolCalls: measured.reduce((total, item) => total + (item.toolCalls ?? 0), 0),
        toolSuccessCount: measured.reduce((total, item) => total + (item.toolSuccessCount ?? 0), 0),
        toolErrorCount: measured.reduce((total, item) => total + (item.toolErrorCount ?? 0), 0),
        toolTimeoutCount: sum("toolTimeoutCount"),
        toolCancelledCount: sum("toolCancelledCount"),
        toolPendingCount: sum("toolPendingCount"),
        toolUnknownCount: sum("toolUnknownCount"),
        replayConsistentCount: sum("replayConsistentCount"),
        replayDifferentCount: sum("replayDifferentCount"),
        replayUnknownCount: sum("replayUnknownCount"),
        upgradeFixedCount: sum("upgradeFixedCount"),
        upgradeRegressedCount: sum("upgradeRegressedCount"),
        upgradePersistentCount: sum("upgradePersistentCount"),
        upgradeHealthyCount: sum("upgradeHealthyCount"),
        upgradeUnknownCount: sum("upgradeUnknownCount"),
        baselineErrorCount: measured.some((item) => item.baselineErrorCount != null) ? sum("baselineErrorCount") : null,
        replayErrorCount: measured.some((item) => item.replayErrorCount != null) ? sum("replayErrorCount") : null,
        errorReductionCount: measured.some((item) => item.errorReductionCount != null) ? sum("errorReductionCount") : null,

      }]
    })
  })
  const consistency = (row: AgentReplay | AgentReplayRun) => {
    const total = (row.replayConsistentCount ?? 0) + (row.replayDifferentCount ?? 0)
    return total ? percent.format((row.replayConsistentCount ?? 0) / total) : "—"
  }
  const count = (row: AgentReplay, value: number) => (row.measuredRuns ? value.toLocaleString() : "—")
  const rate = (row: AgentReplay, value: number) => (row.toolCalls ? percent.format(value / row.toolCalls) : "—")
  const number = (value: number | null | undefined) => (typeof value === "number" ? value.toLocaleString() : "—")
  const ratio = (value: number | null | undefined, total: number | null | undefined) =>
    typeof value === "number" && total ? percent.format(value / total) : "—"

  return (
    <div class="eval-report-body">
      <section class="eval-report-block">
        <div class="eval-toolbar">
          <div class="eval-toolbar-title">{language.t("eval.agent.view.replay")}</div>
          <Button size="small" disabled={view() === "runs" ? !runs().length : !rows().length} onClick={() => props.analyze({
            type: "agent-replay", source: props.mock ? "mock" : "real", view: view(),
            rows: view() === "images" ? rows() : runs().map(({ replayTools, error, ...row }) => row),
          })}>{language.t("eval.analysis.start")}</Button>
        </div>
        <div class="eval-report-note eval-muted">{language.t("eval.replay.hint")}</div>
        <div class="eval-report-note eval-muted">{language.t("eval.upgrade.hint")}</div>
        <div class="eval-subtabs eval-subtabs--nested">
          <button type="button" class="eval-subtab" classList={{ "eval-subtab--active": view() === "runs" }} onClick={() => setView("runs")}>
            {language.t("eval.agent.replay.individual")}
          </button>
          <button type="button" class="eval-subtab" classList={{ "eval-subtab--active": view() === "images" }} onClick={() => setView("images")}>
            {language.t("eval.agent.replay.aggregate")}
          </button>
        </div>
        <Show when={view() === "runs"}>
          <Show when={runs().length > 0} fallback={<div class="eval-view-empty">{language.t("eval.agent.replay.empty")}</div>}>
            <div class="eval-agent-scroll eval-metrics-table">
              <Table
                name="runs"
                sticky
                columns={[
                  { label: language.t("eval.agent.replay.image"), width: 215 },
                  { label: language.t("eval.agent.replay.job"), width: 210 },
                  { label: language.t("eval.agent.replay.dataset"), width: 210 },
                  { label: language.t("eval.replay.session.source"), width: 235 },
                  { label: language.t("eval.replay.session.target"), width: 235 },
                  { label: language.t("eval.agent.replay.time"), width: 186 },
                  { label: language.t("eval.agent.replay.status"), width: 135 },
                  { label: language.t("eval.agent.metric.calls"), width: 110, score: true },
                  { label: language.t("eval.agent.replay.success"), width: 110, score: true },
                  { label: language.t("eval.agent.metric.errors"), width: 110, score: true },
                  { label: language.t("eval.agent.replay.successRate"), width: 110, score: true },
                  { label: language.t("eval.agent.replay.errorRate"), width: 110, score: true },
                  { label: language.t("eval.replay.timeouts"), width: 125, score: true },
                  { label: language.t("eval.replay.cancelled"), width: 125, score: true },
                  { label: language.t("eval.replay.pending"), width: 125, score: true },
                  { label: language.t("eval.replay.unknown"), width: 125, score: true },
                  { label: language.t("eval.replay.consistent"), width: 125, score: true },
                  { label: language.t("eval.replay.different"), width: 125, score: true },
                  { label: language.t("eval.replay.incomparable"), width: 125, score: true },
                  { label: language.t("eval.replay.rate"), width: 125, score: true },
                  { label: language.t("eval.upgrade.fixed"), width: 135, score: true },
                  { label: language.t("eval.upgrade.regressed"), width: 135, score: true },
                  { label: language.t("eval.upgrade.persistent"), width: 135, score: true },
                  { label: language.t("eval.upgrade.healthy"), width: 135, score: true },
                  { label: language.t("eval.upgrade.unknown"), width: 135, score: true },
                  { label: language.t("eval.upgrade.originalErrors"), width: 135, score: true },
                  { label: language.t("eval.upgrade.replayErrors"), width: 135, score: true },
                  { label: language.t("eval.upgrade.reduction"), width: 135, score: true },
                  { label: language.t("eval.datasets.actions"), width: 96 },
                ]}
              >
                <tbody>
                  <For each={runs()}>
                    {(run) => (
                      <tr>
                        <td>{run.image || "—"}</td>
                        <td><div>{run.jobId}</div><div class="eval-muted">{run.id}</div></td>
                        <td><div>{run.datasetName}</div><Show when={run.messageId}><div class="eval-muted">{run.messageId}</div></Show></td>
                        <td>
                          <div>{run.sourceSessionId || "—"}</div>
                          <Show when={run.sourceMessageId}><div class="eval-muted">{run.sourceMessageId}</div></Show>
                          <Show when={run.sourcePartId}><div class="eval-muted">{run.sourcePartId}</div></Show>
                        </td>
                        <td>
                          <div>{run.sessionId || "—"}</div>
                          <Show when={run.replayMessageId}><div class="eval-muted">{run.replayMessageId}</div></Show>
                          <Show when={run.replayPartId}><div class="eval-muted">{run.replayPartId}</div></Show>
                        </td>
                        <td>{run.endedAt || run.startedAt ? formatDate((run.endedAt || run.startedAt)!) : "—"}</td>
                        <td>{language.t(
                          ["queued", "cloning", "restoring", "skipped"].includes(run.status)
                            ? `eval.schedule.run.${run.status}`
                            : `eval.schedule.status.${run.status}`,
                        )}</td>
                        <td class="eval-score">{number(run.toolCalls)}</td>
                        <td class="eval-score">{number(run.toolSuccessCount)}</td>
                        <td class="eval-score">{number(run.toolErrorCount)}</td>
                        <td class="eval-score">{ratio(run.toolSuccessCount, run.toolCalls)}</td>
                        <td class="eval-score">{ratio(run.toolErrorCount, run.toolCalls)}</td>
                        <td class="eval-score">{number(run.toolTimeoutCount)}</td>
                        <td class="eval-score">{number(run.toolCancelledCount)}</td>
                        <td class="eval-score">{number(run.toolPendingCount)}</td>
                        <td class="eval-score">{number(run.toolUnknownCount)}</td>
                        <td class="eval-score">{number(run.replayConsistentCount)}</td>
                        <td class="eval-score">{number(run.replayDifferentCount)}</td>
                        <td class="eval-score">{number(run.replayUnknownCount)}</td>
                        <td class="eval-score">{consistency(run)}</td>
                        <td class="eval-score">{number(run.upgradeFixedCount)}</td>
                        <td class="eval-score">{number(run.upgradeRegressedCount)}</td>
                        <td class="eval-score">{number(run.upgradePersistentCount)}</td>
                        <td class="eval-score">{number(run.upgradeHealthyCount)}</td>
                        <td class="eval-score">{number(run.upgradeUnknownCount)}</td>
                        <td class="eval-score">{number(run.baselineErrorCount)}</td>
                        <td class="eval-score">{number(run.replayErrorCount)}</td>
                        <td class="eval-score" classList={{ "eval-delta--better": (run.errorReductionCount ?? 0) > 0, "eval-delta--worse": (run.errorReductionCount ?? 0) < 0 }}>{number(run.errorReductionCount)}</td>
                        <td>
                          <div class="eval-actions">
                          <button type="button" class="eval-action" onClick={() => details(run)}>{language.t("eval.replay.details")}</button>
                          <Remove
                            description={language.t("eval.remove.run")}
                            detail={run.datasetName + " · " + run.id}
                            target={props.mock ? ["run:" + run.id] : { kind: "run", id: run.id }}
                          />
                          </div>
                        </td>
                      </tr>
                    )}
                  </For>
                </tbody>
              </Table>
            </div>
          </Show>
        </Show>
        <Show when={view() === "images"}>
        <Show
          when={rows().length > 0}
          fallback={<div class="eval-view-empty">{language.t("eval.agent.replay.empty")}</div>}
        >
          <div class="eval-agent-scroll eval-metrics-table">
            <Table
              name="images"
              sticky
              columns={[
                { label: language.t("eval.agent.replay.image"), width: 250 },
                { label: language.t("eval.agent.replay.runs"), width: 132, score: true },
                { label: language.t("eval.agent.metric.calls"), width: 132, score: true },
                { label: language.t("eval.agent.replay.success"), width: 132, score: true },
                { label: language.t("eval.agent.metric.errors"), width: 132, score: true },
                { label: language.t("eval.agent.replay.successRate"), width: 132, score: true },
                { label: language.t("eval.agent.replay.errorRate"), width: 132, score: true },
                { label: language.t("eval.replay.timeouts"), width: 125, score: true },
                { label: language.t("eval.replay.cancelled"), width: 125, score: true },
                { label: language.t("eval.replay.pending"), width: 125, score: true },
                { label: language.t("eval.replay.unknown"), width: 125, score: true },
                { label: language.t("eval.replay.consistent"), width: 125, score: true },
                { label: language.t("eval.replay.different"), width: 125, score: true },
                { label: language.t("eval.replay.incomparable"), width: 125, score: true },
                { label: language.t("eval.replay.rate"), width: 125, score: true },
                { label: language.t("eval.upgrade.fixed"), width: 135, score: true },
                { label: language.t("eval.upgrade.regressed"), width: 135, score: true },
                { label: language.t("eval.upgrade.persistent"), width: 135, score: true },
                { label: language.t("eval.upgrade.healthy"), width: 135, score: true },
                { label: language.t("eval.upgrade.unknown"), width: 135, score: true },
                { label: language.t("eval.upgrade.originalErrors"), width: 135, score: true },
                { label: language.t("eval.upgrade.replayErrors"), width: 135, score: true },
                { label: language.t("eval.upgrade.reduction"), width: 135, score: true },
                { label: language.t("eval.datasets.actions"), width: 96 },
              ]}
            >
              <tbody>
                <For each={rows()}>
                  {(row) => (
                    <tr>
                      <td>{row.image}</td>
                      <td class="eval-score">{row.runs.toLocaleString()}</td>
                      <td class="eval-score">{count(row, row.toolCalls)}</td>
                      <td class="eval-score">{count(row, row.toolSuccessCount)}</td>
                      <td class="eval-score">{count(row, row.toolErrorCount)}</td>
                      <td class="eval-score">{rate(row, row.toolSuccessCount)}</td>
                      <td class="eval-score">{rate(row, row.toolErrorCount)}</td>
                        <td class="eval-score">{number(row.toolTimeoutCount)}</td>
                        <td class="eval-score">{number(row.toolCancelledCount)}</td>
                        <td class="eval-score">{number(row.toolPendingCount)}</td>
                        <td class="eval-score">{number(row.toolUnknownCount)}</td>
                        <td class="eval-score">{number(row.replayConsistentCount)}</td>
                        <td class="eval-score">{number(row.replayDifferentCount)}</td>
                        <td class="eval-score">{number(row.replayUnknownCount)}</td>
                        <td class="eval-score">{consistency(row)}</td>
                        <td class="eval-score">{number(row.upgradeFixedCount)}</td>
                        <td class="eval-score">{number(row.upgradeRegressedCount)}</td>
                        <td class="eval-score">{number(row.upgradePersistentCount)}</td>
                        <td class="eval-score">{number(row.upgradeHealthyCount)}</td>
                        <td class="eval-score">{number(row.upgradeUnknownCount)}</td>
                        <td class="eval-score">{number(row.baselineErrorCount)}</td>
                        <td class="eval-score">{number(row.replayErrorCount)}</td>
                        <td class="eval-score" classList={{ "eval-delta--better": (row.errorReductionCount ?? 0) > 0, "eval-delta--worse": (row.errorReductionCount ?? 0) < 0 }}>{number(row.errorReductionCount)}</td>
                      <td>
                        <Remove
                          description={language.t("eval.remove.image", { image: row.image, count: row.runs })}
                          detail={row.image}
                          target={props.mock
                            ? grouped(row.image).map((item) => "run:" + item.id)
                            : { kind: "image", id: row.image, ids: grouped(row.image).map((item) => item.id) }}
                        />
                      </td>
                    </tr>
                  )}
                </For>
              </tbody>
            </Table>
          </div>
        </Show>
        </Show>
      </section>
    </div>
  )
}

export default ReplayPane
