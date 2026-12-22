/**
 * SkillsBench agent comparison. The plugin does not read local evalscope outputs.
 * Scores come from eval-scheduler GET /api/v1/eval/agent/compare.
 *
 * GET /api/v1/eval/agent/compare?view=models|agents|replay&agentId=&modelId=&suiteId=
 *   200: { report: AgentReport | null, choices: AgentChoices }
 * Empty filters default to the first choice. Unknown ids still return 200 with
 * report null and the available choices.
 *
 * Score is the task normalized score scaled to 0-100.
 * A domain score is the mean of finished tasks in that domain.
 * `overall` is the equal-weight mean of the eight domain scores, not a
 * task-weighted pass rate and not an EvalScope total.
 * null means that domain has no finished task. Do not send 0 for a missing domain.
 * Domain order is the radar order, clockwise from the top axis.
 *
 * `tasks` is only for view=agents. Each task is one suite case. `runs` are the
 * same case on each agent version, same model. The plugin averages every finished
 * task in the selected domain before display. Do not pre-average on the server.
 * A metric mean skips runs that omit that field.
 * Objective fields match skill version evaluation, not a new schema:
 *   session-stats body.toolCallCount -> toolCalls
 *   body.toolErrorCount, body.subagentCount, body.inputTokens,
 *   body.outputTokens, body.totalTokens
 *   body.totalDurationSeconds * 1000 -> elapsedMs
 *   local session counters -> compactedCount, userPromptCount, hitlCount
 * Omit a field when that source has no value. Do not send 0 for a missing count.
 *
 * view=replay returns tool replay totals grouped by sandbox image.
 */

export type AgentView = "models" | "agents" | "replay"

interface AgentChoice {
  id: string
  name: string
}

export interface AgentChoices {
  agents: AgentChoice[]
  models: AgentChoice[]
  suites: AgentChoice[]
}

interface AgentDomain {
  id: string
  name: string
  tasks?: number
}

interface AgentRow {
  executionId?: string | null
  id: string
  name: string
  overall: number | null
  domains: Record<string, number | null>
}

export interface AgentReport {
  view: AgentView
  suite?: AgentChoice
  agent?: AgentChoice
  model?: AgentChoice
  domains: AgentDomain[]
  rows: AgentRow[]
  tasks?: AgentTask[]
  caseScores?: AgentScoreTask[]
  replays?: AgentReplay[]
  replayRuns?: AgentReplayRun[]
  createdAt: string
  mock?: boolean
}

export interface AgentMetrics {
  toolCalls?: number
  toolErrorCount?: number
  subagentCount?: number
  compactedCount?: number
  userPromptCount?: number
  inputTokens?: number
  outputTokens?: number
  totalTokens?: number
  hitlCount?: number
  elapsedMs?: number
}

export interface AgentTask {
  id: string
  name: string
  domain: string
  runs: { id: string; name: string; metrics: AgentMetrics }[]
}

export interface AgentScoreTask {
  id: string
  name: string
  domain: string | null
  runs: { id: string; name: string; score: number | null }[]
}

export interface ToolOutcome {
  status: "success" | "error" | "timeout" | "cancelled" | "pending" | "unknown"
  exit: number | null
  error?: string
}

export type ReplayUpgrade = "fixed" | "regressed" | "persistent" | "healthy" | "unknown"

export interface ReplayTool {
  upgrade?: ReplayUpgrade
  tool: string
  callID: string
  messageId?: string
  partId?: string
  baseline?: ToolOutcome
  actual: ToolOutcome | null
  comparison: "consistent" | "different" | "unknown"
  reason: string
}

interface UpgradeStats {
  upgradeFixedCount?: number | null
  upgradeRegressedCount?: number | null
  upgradePersistentCount?: number | null
  upgradeHealthyCount?: number | null
  upgradeUnknownCount?: number | null
  baselineErrorCount?: number | null
  replayErrorCount?: number | null
  errorReductionCount?: number | null
}

export interface AgentReplay extends UpgradeStats {
  toolTimeoutCount?: number | null
  toolCancelledCount?: number | null
  toolPendingCount?: number | null
  toolUnknownCount?: number | null
  replayConsistentCount?: number | null
  replayDifferentCount?: number | null
  replayUnknownCount?: number | null
  image: string
  runs: number
  measuredRuns: number
  toolCalls: number
  toolSuccessCount: number
  toolErrorCount: number
}

export interface AgentReplayRun extends UpgradeStats {
  replayTools?: ReplayTool[] | null
  toolTimeoutCount?: number | null
  toolCancelledCount?: number | null
  toolPendingCount?: number | null
  toolUnknownCount?: number | null
  replayConsistentCount?: number | null
  replayDifferentCount?: number | null
  replayUnknownCount?: number | null
  sessionId?: string | null
  sourceSessionId?: string | null
  sourceMessageId?: string | null
  sourcePartId?: string | null
  replayMessageId?: string | null
  replayPartId?: string | null
  id: string
  jobId: string
  datasetId: string
  datasetName: string
  messageId?: string | null
  image: string
  status: string
  startedAt?: string | null
  endedAt?: string | null
  error?: string | null
  toolCalls?: number | null
  toolSuccessCount?: number | null
  toolErrorCount?: number | null
}

export const AGENT_DOMAINS: { id: string; name: string; key: string; axis: string }[] = [
  { id: "software-engineering", name: "软件工程", key: "eval.agent.domain.software", axis: "eval.agent.axis.software" },
  {
    id: "industrial-physical-systems",
    name: "工业与物理系统",
    key: "eval.agent.domain.industrial",
    axis: "eval.agent.axis.industrial",
  },
  { id: "natural-science", name: "自然科学", key: "eval.agent.domain.natural", axis: "eval.agent.axis.natural" },
  { id: "office-white-collar", name: "办公白领", key: "eval.agent.domain.office", axis: "eval.agent.axis.office" },
  { id: "finance-economics", name: "金融经济", key: "eval.agent.domain.finance", axis: "eval.agent.axis.finance" },
  {
    id: "mathematics-or-formal-reasoning",
    name: "数学与形式推理",
    key: "eval.agent.domain.math",
    axis: "eval.agent.axis.math",
  },
  { id: "cybersecurity", name: "网络安全", key: "eval.agent.domain.cyber", axis: "eval.agent.axis.cyber" },
  { id: "media-content-production", name: "媒体内容", key: "eval.agent.domain.media", axis: "eval.agent.axis.media" },
]
