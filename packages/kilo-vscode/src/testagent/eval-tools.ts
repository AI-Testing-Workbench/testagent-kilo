import { EVAL_DATASETS } from "../shared/eval-suite"
import { agentScores, catalog, listCfgs, listJobs, saveJob, scores } from "./eval-platform"

const id = { type: "string", minLength: 1 }
const list = { type: "array", items: id, minItems: 1, uniqueItems: true }

export const definitions = [
  { name: "datasets", description: "List evaluation datasets and the built-in model benchmark catalog, including benchmark dimensions.", inputSchema: { type: "object", properties: {} } },
  { name: "models", description: "List configured evaluation models. Use their configuration IDs when starting a model evaluation.", inputSchema: { type: "object", properties: {} } },
  { name: "jobs", description: "List evaluation jobs and their current status; no background monitoring is performed.", inputSchema: { type: "object", properties: {} } },
  { name: "job", description: "Get an evaluation job and its status by exact job ID.", inputSchema: { type: "object", properties: { id }, required: ["id"] } },
  { name: "model_results", description: "Get real model evaluation results for an exact job ID, or the latest results if omitted. Null means no data.", inputSchema: { type: "object", properties: { id } } },
  { name: "agent_results", description: "Get real Agent evaluation comparisons. Use the returned choices to select an agent, model, or suite.", inputSchema: { type: "object", properties: { view: { type: "string", enum: ["models", "agents", "replay"] }, agentId: id, modelId: id, suiteId: id } } },
  { name: "start_model_evaluation", description: "Create and immediately start a model evaluation. Call only when the user requested execution. Use exact IDs from datasets and models; never guess or retry an uncertain submission.", inputSchema: { type: "object", properties: { name: id, datasetIds: list, modelIds: list }, required: ["name", "datasetIds", "modelIds"] } },
] as const

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected an object")
  return value as Record<string, unknown>
}

function string(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new Error("Expected a non-empty ID")
  return value.trim()
}

function strings(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length) throw new Error("Select at least one item")
  return [...new Set(value.map(string))]
}

function job(row: Awaited<ReturnType<typeof listJobs>>[number]) {
  return {
    id: row.id, name: row.name, suite: row.suite, datasetIds: row.datasetIds, datasetNames: row.datasetNames,
    modelIds: row.modelIds, modelNames: row.modelNames, mode: row.mode, status: row.status,
    createdAt: row.createdAt,
  }
}

async function start(args: Record<string, unknown>) {
  const title = string(args.name)
  if (title.length > 128) throw new Error("Job name is too long")
  const sets = strings(args.datasetIds)
  const models = strings(args.modelIds)
  if (sets.some((item) => !EVAL_DATASETS.some((row) => row.id === item))) throw new Error("Unknown model benchmark ID; list datasets first")
  const cfgs = await listCfgs()
  if (models.some((item) => !cfgs.some((row) => row.id === item))) throw new Error("Unknown evaluation model ID; list models first")
  const result = await saveJob({ name: title, suite: "builtin", datasetIds: sets, evalModelIds: models, mode: "now" })
  if (!result.ok || !result.job) throw new Error(`${result.message || "Could not start evaluation"}; check existing jobs before retrying`)
  return { job: job(result.job), note: "Started; ask again for status or results. No automatic monitoring is enabled." }
}

async function agents(args: Record<string, unknown>) {
  const view = args.view === "agents" || args.view === "replay" ? args.view : "models"
  const result = await agentScores({ source: "real", view, agentId: args.agentId === undefined ? undefined : string(args.agentId), modelId: args.modelId === undefined ? undefined : string(args.modelId), suiteId: args.suiteId === undefined ? undefined : string(args.suiteId) })
  if (result.message) throw new Error(result.message)
  const report = result.report
  return {
    source: "real",
    choices: result.choices,
    report: report ? {
      ...report,
      replayRuns: report.replayRuns?.map(({ replayTools, error, ...row }) => row),
    } : null,
  }
}

export async function execute(name: string, value: unknown) {
  const args = record(value ?? {})
  if (name === "datasets") {
    const items = await catalog()
    return { benchmarks: EVAL_DATASETS, datasets: items.map((row) => ({ id: row.id, name: row.title || row.skillName, kind: row.kind, domain: row.domain })) }
  }
  if (name === "models") {
    const items = await listCfgs()
    return { models: items.map((row) => ({ id: row.id, name: row.name, modelId: row.modelId, hasKey: row.hasKey })) }
  }
  if (name === "jobs") return { jobs: (await listJobs()).map(job) }
  if (name === "job") {
    const key = string(args.id)
    const found = (await listJobs()).find((row) => row.id === key)
    if (!found) throw new Error("Evaluation job not found")
    return { job: job(found) }
  }
  if (name === "model_results") {
    const key = args.id === undefined ? undefined : string(args.id)
    const found = key ? (await listJobs()).find((row) => row.id === key) : undefined
    const result = await scores(key, "real")
    if (result.message) throw new Error(result.message)
    return { source: "real", job: found ? job(found) : undefined, report: result.report ?? null }
  }
  if (name === "agent_results") return agents(args)
  if (name === "start_model_evaluation") return start(args)
  throw new Error("Unknown evaluation tool")
}
