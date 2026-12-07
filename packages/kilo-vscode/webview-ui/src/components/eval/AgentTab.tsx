/**
 * SkillsBench agent scores: same agent across models, or same model across agent versions.
 */

import { Component, For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js"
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

const AgentTab: Component = () => {
  const language = useLanguage()
  const vscode = useVSCode()
  const [view, setView] = createSignal<AgentView>("models")
  const [agent, setAgent] = createSignal("")
  const [model, setModel] = createSignal("")
  const [suite, setSuite] = createSignal("")
  const [domain, setDomain] = createSignal(AGENT_DOMAINS[0].id)
  const [choices, setChoices] = createSignal<AgentChoices | undefined>()
  const [report, setReport] = createSignal<AgentReport | undefined>()
  const [ready, setReady] = createSignal(false)

  const unsub = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type !== "agentEvalLoaded") return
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

  createEffect(() => {
    vscode.postMessage({
      type: "requestAgentEval",
      view: view(),
      agentId: agent(),
      modelId: model(),
      suiteId: suite(),
    })
  })

  const current = createMemo(() => {
    const row = report()
    if (!row) return undefined
    if (row.view !== view()) return undefined
    if (row.suite.id !== suite()) return undefined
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
              onClick={() => setView(item.id)}
            >
              {language.t(item.key)}
            </button>
          )}
        </For>
      </div>

      <div class="eval-toolbar">
        <div>
          <div class="eval-toolbar-title">{language.t("eval.tab.agent")}</div>
          <div class="eval-muted">{fixed()}</div>
        </div>
        <div class="eval-toolbar-controls">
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
      <Show when={view() !== "replay"}>
        <div class="eval-agent-note">{language.t("eval.agent.note")}</div>
      </Show>

      <Show when={!ready() || (report() && !current())}>
        <div class="eval-view-empty">{language.t("common.loading")}</div>
      </Show>
      <Show when={ready() && !report()}>
        <div class="eval-view-empty">{language.t("eval.agent.empty")}</div>
      </Show>
      <Show when={current() && view() !== "replay"}>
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
              <table class="eval-table eval-table--agent">
                <thead>
                  <tr>
                    <th>
                      {current()?.view === "agents"
                        ? language.t("eval.agent.col.agent")
                        : language.t("eval.agent.col.model")}
                    </th>
                    <For each={domains()}>{(item) => <th class="eval-score">{domainName(item.id, item.name)}</th>}</For>
                    <th class="eval-score">{language.t("eval.model.overall")}</th>
                  </tr>
                </thead>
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
                              {text(row.domains[item.id] ?? null)}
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
                          {text(row.overall)}
                        </td>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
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
              <Show when={tasks().length === 0}>
                <div class="eval-view-empty">{language.t("eval.agent.metrics.empty")}</div>
              </Show>
              <Show when={averages().length > 0}>
                <div class="eval-agent-scroll eval-metrics-table">
                  <table class="eval-table eval-table--agent eval-table--metrics">
                    <thead>
                      <tr>
                        <th>{language.t("eval.agent.col.agent")}</th>
                        <For each={METRICS}>{(item) => <th class="eval-score">{language.t(item.key)}</th>}</For>
                      </tr>
                    </thead>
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
                  </table>
                </div>
              </Show>
            </section>
          </Show>
        </div>
      </Show>
      <Show when={current() && view() === "replay"}>
        <ReplayPane rows={current()?.replays || []} />
      </Show>
    </div>
  )
}

export default AgentTab
