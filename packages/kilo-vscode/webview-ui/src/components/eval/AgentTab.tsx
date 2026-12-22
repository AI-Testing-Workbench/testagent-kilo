/**
 * SkillsBench agent scores: same agent across models, or same model across agent versions.
 */

import Table from "./Table"
import { Component, For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { Button } from "@kilocode/kilo-ui/button"
import { Dialog } from "@kilocode/kilo-ui/dialog"
import { useDialog } from "@kilocode/kilo-ui/context/dialog"
import { showToast } from "@kilocode/kilo-ui/toast"
import { useLanguage } from "../../context/language"
import { useVSCode } from "../../context/vscode"
import { AGENT_DOMAINS } from "../../../../src/shared/eval-agent"
import type { AgentChoices, AgentMetrics, AgentReport, AgentTask, AgentView } from "../../../../src/shared/eval-agent"
import type { ExtensionMessage } from "../../types/messages"
import Radar from "./Radar"
import ReplayPane from "./ReplayPane"

const VIEWS: { id: AgentView; key: string }[] = [
  { id: "models", key: "eval.agent.view.models" },
  { id: "agents", key: "eval.agent.view.agents" },
  { id: "replay", key: "eval.agent.view.replay" },
]

const METRICS: { id: keyof AgentMetrics; key: string; time?: boolean }[] = [
  { id: "toolCalls", key: "eval.agent.metric.calls" },
  { id: "toolErrorCount", key: "eval.agent.metric.errors" },
  { id: "subagentCount", key: "eval.agent.metric.subagent" },
  { id: "compactedCount", key: "eval.agent.metric.compact" },
  { id: "userPromptCount", key: "eval.agent.metric.prompts" },
  { id: "inputTokens", key: "eval.agent.metric.input" },
  { id: "outputTokens", key: "eval.agent.metric.output" },
  { id: "totalTokens", key: "eval.agent.metric.total" },
  { id: "hitlCount", key: "eval.agent.metric.hitl" },
  { id: "elapsedMs", key: "eval.agent.metric.elapsed", time: true },
]

function mean(vals: (number | undefined)[]) {
  const nums = vals.filter((n): n is number => typeof n === "number" && Number.isFinite(n))
  if (nums.length === 0) return undefined
  return nums.reduce((sum, n) => sum + n, 0) / nums.length
}

function fold(rows: AgentMetrics[]): AgentMetrics {
  return {
    toolCalls: mean(rows.map((row) => row.toolCalls)),
    toolErrorCount: mean(rows.map((row) => row.toolErrorCount)),
    subagentCount: mean(rows.map((row) => row.subagentCount)),
    compactedCount: mean(rows.map((row) => row.compactedCount)),
    userPromptCount: mean(rows.map((row) => row.userPromptCount)),
    inputTokens: mean(rows.map((row) => row.inputTokens)),
    outputTokens: mean(rows.map((row) => row.outputTokens)),
    totalTokens: mean(rows.map((row) => row.totalTokens)),
    hitlCount: mean(rows.map((row) => row.hitlCount)),
    elapsedMs: mean(rows.map((row) => row.elapsedMs)),
  }
}

function domainRuns(list: AgentTask[]) {
  const order = list
    .flatMap((task) => task.runs)
    .filter((run, index, all) => all.findIndex((row) => row.id === run.id) === index)
  return order.map((row) => {
    const hits = list.flatMap((task) => {
      const hit = task.runs.find((run) => run.id === row.id)
      return hit ? [hit.metrics] : []
    })
    return { id: row.id, name: row.name, metrics: fold(hits) }
  })
}

const AgentTab: Component<{ source: "real" | "mock"; analyze: (data: unknown) => void }> = (props) => {
  const [view, setView] = createSignal<AgentView>("models")
  return (
    <Show when={props.source} keyed>
      {(source) => <Comparison source={source} view={view()} select={setView} analyze={props.analyze} />}
    </Show>
  )
}

const Comparison: Component<{ source: "real" | "mock"; view: AgentView; select: (view: AgentView) => void; analyze: (data: unknown) => void }> = (props) => {
  const request = { token: "" }
  const language = useLanguage()
  const vscode = useVSCode()
  const dialog = useDialog()
  const view = () => props.view
  const [agent, setAgent] = createSignal("")
  const [model, setModel] = createSignal("")
  const [suite, setSuite] = createSignal("")
  const [domain, setDomain] = createSignal(AGENT_DOMAINS[0].id)
  const [choices, setChoices] = createSignal<AgentChoices | undefined>()
  const [report, setReport] = createSignal<AgentReport | undefined>()
  const [ready, setReady] = createSignal(false)

  const unsub = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type !== "agentEvalLoaded" || message.token !== request.token) return
    if (message.message) {
      showToast({ variant: "error", title: language.t("eval.agent.loadFailed"), description: message.message })
    }
    if (message.choices) {
      setChoices(message.choices)
      if (!agent() && message.choices.agents[0]) setAgent(message.choices.agents[0].id)
      if (!model() && message.choices.models[0]) setModel(message.choices.models[0].id)
      if (!suite() && message.choices.suites[0]) setSuite(message.choices.suites[0].id)
    }
    if (message.report && message.report.view !== view()) return
    setReport(message.report)
    setReady(true)
  })

  onCleanup(unsub)

  const load = () => {
    request.token = crypto.randomUUID()
    const options = { token: request.token, source: props.source }
    if (view() === "replay") {
      vscode.postMessage({ type: "requestAgentEval", ...options, view: "replay" })
      return
    }
    vscode.postMessage({
      type: "requestAgentEval",
      ...options,
      view: view(),
      agentId: agent(),
      modelId: model(),
      suiteId: suite(),
    })
  }
  createEffect(load)

  const current = createMemo(() => {
    const row = report()
    if (!row) return undefined
    if (row.view !== view()) return undefined
    if (row.view === "replay") return row
    if (row.suite?.id !== suite()) return undefined
    if (row.view === "models" && row.agent?.id !== agent()) return undefined
    if (row.view !== "models" && row.model?.id !== model()) return undefined
    return row
  })

  const rows = createMemo(() => current()?.rows || [])
  const domains = createMemo(() => current()?.domains || [])
  const tasks = createMemo(() => (current()?.tasks || []).filter((row) => row.domain === domain()))
  const averages = createMemo(() => domainRuns(tasks()))

  const text = (n: number | null) => {
    if (n === null) return "—"
    return n.toFixed(1)
  }

  const num = (value: number | undefined) => {
    if (typeof value !== "number" || !Number.isFinite(value)) return "—"
    return value.toLocaleString(undefined, { maximumFractionDigits: 1 })
  }

  const dur = (value: number | undefined) => {
    if (typeof value !== "number" || !Number.isFinite(value)) return "—"
    if (value < 1000) return `${Math.round(value)} ms`
    if (value < 60000) return `${(value / 1000).toFixed(1)} s`
    return `${Math.floor(value / 60000)}m ${Math.round((value % 60000) / 1000)}s`
  }

  const cell = (metrics: AgentMetrics, id: keyof AgentMetrics, time?: boolean) => {
    if (time) return dur(metrics.elapsedMs)
    return num(metrics[id])
  }

  const peak = (pick: (row: AgentReport["rows"][number]) => number | null) => {
    const nums = rows()
      .map(pick)
      .filter((n): n is number => typeof n === "number")
    if (nums.length === 0) return null
    return Math.max(...nums)
  }

  const win = (n: number | null, best: number | null) => n !== null && best !== null && n === best

  const scoreRows = (rid: string, did?: string) => (current()?.caseScores || []).flatMap((task) => {
    if (did && task.domain !== did) return []
    const run = task.runs.find((item) => item.id === rid)
    if (!run || run.score === null) return []
    return [{ id: task.id, name: task.name, domain: task.domain, score: run.score }]
  })

  const showScores = (row: AgentReport["rows"][number], did?: string) => {
    const found = scoreRows(row.id, did)
    if (!found.length) return
    const label = did
      ? domainName(did, domains().find((item) => item.id === did)?.name || did)
      : language.t("eval.agent.score.overall")
    dialog.show(() => (
      <Dialog title={language.t("eval.agent.score.title", { name: row.name, domain: label })} class="eval-dialog" size="large" fit>
        <div class="eval-skill-dialog">
          <div class="eval-muted">{language.t("eval.agent.score.count", { count: found.length })}</div>
          <Table
            name="agent-task-scores"
            columns={[
              { label: language.t("eval.agent.score.task"), width: 260 },
              { label: language.t("eval.agent.score.domain"), width: 190 },
              { label: language.t("eval.agent.score.value"), width: 120, score: true },
            ]}
          >
            <tbody>
              <For each={found}>
                {(item) => (
                  <tr>
                    <td>{item.name}</td>
                    <td>{item.domain ? domainName(item.domain, item.domain) : "—"}</td>
                    <td class="eval-score">{text(item.score)}</td>
                  </tr>
                )}
              </For>
            </tbody>
          </Table>
          <div class="dialog-confirm-actions">
            <Button variant="primary" size="large" onClick={() => dialog.close()}>
              {language.t("common.close")}
            </Button>
          </div>
        </div>
      </Dialog>
    ))
  }

  const domainName = (id: string, fallback: string) => {
    const hit = AGENT_DOMAINS.find((row) => row.id === id)
    if (hit) return language.t(hit.key)
    return fallback
  }

  const axisName = (id: string, fallback: string) => {
    const hit = AGENT_DOMAINS.find((row) => row.id === id)
    if (hit) return language.t(hit.axis)
    return fallback
  }

  const agents = () => choices()?.agents || []
  const models = () => choices()?.models || []

  const fixed = () => {
    const agentName = agents().find((row) => row.id === agent())?.name || agent()
    const modelName = models().find((row) => row.id === model())?.name || model()
    if (view() !== "models") {
      return language.t("eval.agent.fixed.agents", { model: modelName })
    }
    return language.t("eval.agent.fixed.models", { agent: agentName })
  }

  return (
    <div class="eval-report">
      <div class="eval-subtabs">
        <For each={VIEWS}>
          {(item) => (
            <button
              type="button"
              class="eval-subtab"
              classList={{ "eval-subtab--active": view() === item.id }}
              onClick={() => props.select(item.id)}
            >
              {language.t(item.key)}
            </button>
          )}
        </For>
      </div>

      <Show when={view() !== "replay"}>
        <div class="eval-toolbar">
          <div>
            <div class="eval-toolbar-title">{language.t("eval.tab.agent")}</div>
            <div class="eval-muted">{fixed()}</div>
          </div>
          <div class="eval-toolbar-controls">
            <Button size="small" disabled={!current() || !rows().length} onClick={() => props.analyze({
              type: "agent", source: props.source, view: view(), suite: current()?.suite,
              agent: current()?.agent, model: current()?.model, createdAt: current()?.createdAt,
              domains: domains(), rows: rows(),
              caseScores: (current()?.caseScores || []).map((item) => ({
                ...item, runs: item.runs.filter((run) => rows().some((row) => row.id === run.id)),
              })),
              metricsDomain: view() === "agents" ? domain() : undefined,
              metrics: view() === "agents" ? averages() : undefined,
            })}>{language.t("eval.analysis.start")}</Button>
            <Show when={report()?.mock}>
              <span class="eval-mock">{language.t("eval.agent.mock")}</span>
            </Show>
            <Show when={view() === "models"}>
              <label class="eval-inline">
                <span>{language.t("eval.agent.fixed.agent")}</span>
                <select
                  class="eval-input eval-input--fit"
                  value={agent()}
                  onChange={(event) => setAgent(event.currentTarget.value)}
                >
                  <For each={agents()}>{(item) => <option value={item.id}>{item.name}</option>}</For>
                </select>
              </label>
            </Show>
            <Show when={view() !== "models"}>
              <label class="eval-inline">
                <span>{language.t("eval.agent.fixed.model")}</span>
                <select
                  class="eval-input eval-input--fit"
                  value={model()}
                  onChange={(event) => setModel(event.currentTarget.value)}
                >
                  <For each={models()}>{(item) => <option value={item.id}>{item.name}</option>}</For>
                </select>
              </label>
            </Show>
          </div>
        </div>
      </Show>
      <Show when={view() !== "replay"}>
        <div class="eval-agent-note">{language.t("eval.agent.note")}</div>
      </Show>

      <Show when={!ready() || (report() && !current())}>
        <div class="eval-view-empty">{language.t("common.loading")}</div>
      </Show>
      <Show when={ready() && (!report() || (view() !== "replay" && current() && !rows().length))}>
        <div class="eval-view-empty">{language.t("eval.agent.empty")}</div>
      </Show>
      <Show when={current() && view() !== "replay" && rows().length > 0}>
        <div class="eval-report-body">
          <section class="eval-report-block">
            <div class="eval-toolbar-title">{language.t("eval.agent.dims")}</div>
            <Radar
              axes={domains().map((row) => ({ id: row.id, label: axisName(row.id, row.name) }))}
              series={rows().map((row) => ({
                id: row.id,
                name: row.name,
                overall: row.overall,
                score: (id: string) => row.domains[id] ?? null,
              }))}
            />
          </section>

          <section class="eval-report-block">
            <div class="eval-toolbar-title">{language.t("eval.agent.table")}</div>
            <div class="eval-agent-scroll">
              <Table
                name="domains"
                sticky
                columns={[
                  {
                    label: current()?.view === "agents" ? language.t("eval.agent.col.agent") : language.t("eval.agent.col.model"),
                    width: 190,
                  },
                  ...domains().map((item) => ({ label: domainName(item.id, item.name), width: 118, score: true })),
                  { label: language.t("eval.model.overall"), width: 98, score: true },
                ]}
              >
                <tbody>
                  <For each={rows()}>
                    {(row) => (
                      <tr>
                        <td>{row.name}</td>
                        <For each={domains()}>
                          {(item) => (
                            <td
                              class="eval-score"
                              classList={{
                                "eval-score--best": win(
                                  row.domains[item.id] ?? null,
                                  peak((itemRow) => itemRow.domains[item.id] ?? null),
                                ),
                              }}
                            >
                              <button
                                type="button"
                                class="eval-score-button"
                                disabled={!scoreRows(row.id, item.id).length}
                                aria-label={language.t("eval.agent.score.open", {
                                  name: row.name,
                                  domain: domainName(item.id, item.name),
                                })}
                                onClick={() => showScores(row, item.id)}
                              >
                                {text(row.domains[item.id] ?? null)}
                              </button>
                            </td>
                          )}
                        </For>
                        <td
                          class="eval-score"
                          classList={{
                            "eval-score--best": win(
                              row.overall,
                              peak((itemRow) => itemRow.overall),
                            ),
                          }}
                        >
                          <button
                            type="button"
                            class="eval-score-button"
                            disabled={!scoreRows(row.id).length}
                            aria-label={language.t("eval.agent.score.open", {
                              name: row.name,
                              domain: language.t("eval.agent.score.overall"),
                            })}
                            onClick={() => showScores(row)}
                          >
                            {text(row.overall)}
                          </button>
                        </td>
                      </tr>
                    )}
                  </For>
                </tbody>
              </Table>
            </div>
          </section>

          <Show when={view() === "agents"}>
            <section class="eval-report-block">
              <div class="eval-toolbar">
                <div>
                  <div class="eval-toolbar-title">{language.t("eval.agent.metrics")}</div>
                  <div class="eval-muted">
                    {language.t("eval.agent.metrics.hint")}
                    <Show when={tasks().length > 0}>
                      {" · "}
                      {language.t("eval.agent.metrics.count", { count: tasks().length })}
                    </Show>
                  </div>
                </div>
                <label class="eval-inline">
                  <span>{language.t("eval.agent.metrics.domain")}</span>
                  <select
                    class="eval-input eval-input--fit"
                    value={domain()}
                    onChange={(event) => setDomain(event.currentTarget.value)}
                  >
                    <For each={AGENT_DOMAINS}>{(item) => <option value={item.id}>{language.t(item.key)}</option>}</For>
                  </select>
                </label>
              </div>
              <Show when={averages().length === 0}>
                <div class="eval-view-empty">{language.t("eval.agent.metrics.empty")}</div>
              </Show>
              <Show when={averages().length > 0}>
                <div class="eval-agent-scroll eval-metrics-table">
                  <Table
                    name="metrics"
                    sticky
                    columns={[
                      { label: language.t("eval.agent.col.agent"), width: 185 },
                      ...METRICS.map((item) => ({ label: language.t(item.key), width: 130, score: true })),
                    ]}
                  >
                    <tbody>
                      <For each={averages()}>
                        {(run) => (
                          <tr>
                            <td>{run.name}</td>
                            <For each={METRICS}>
                              {(item) => <td class="eval-score">{cell(run.metrics, item.id, item.time)}</td>}
                            </For>
                          </tr>
                        )}
                      </For>
                    </tbody>
                  </Table>
                </div>
              </Show>
            </section>
          </Show>
        </div>
      </Show>
      <Show when={current() && view() === "replay"}>
        <ReplayPane mock={props.source === "mock"} refresh={load} rows={current()?.replays || []} runs={current()?.replayRuns || []} analyze={props.analyze} />
      </Show>
    </div>
  )
}

export default AgentTab
