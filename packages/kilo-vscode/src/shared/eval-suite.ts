/**
 * Built-in EvalScope suite and the HTTP contract for the remote scheduler.
 *
 * Plugin never talks to EvalScope :9000. The scheduler service owns that hop.
 * Extension host calls `/api/v1/eval/*`. Webview never fetches the scheduler.
 *
 * POST /api/v1/eval/jobs
 *   body: EvalJobCreate
 *   201: { ok: true, job: EvalJobInfo }
 *   400: { ok: false, message: string }
 *
 * GET /api/v1/eval/jobs
 *   200: { items: EvalJobInfo[] }
 *
 * GET /api/v1/eval/jobs/:id
 *   200: { job: EvalJobInfo }
 *   404: { ok: false, message: string }
 *
 * GET /api/v1/eval/jobs/:id/logs
 *   200: { jobId: string, text: string }
 *   404: { ok: false, message: string }
 *
 * POST /api/v1/eval/jobs/:id/run
 *   200: { ok: true, job: EvalJobInfo }
 *
 * GET /api/v1/eval/runs?kind=&page=&limit=
 *   200: { items: EvalRun[], total: number, page: number, limit: number, kind?: string }
 *
 * GET /api/v1/eval/results?jobId=
 *   200: { report: EvalReport | null }
 *   404: { ok: false, message: string }  // only when jobId is unknown
 *
 * Report is model-only (no TestAgent trace). Scores are 0-100.
 * `dimensions` are the five capability buckets. `overall` is an equal-weight
 * mean of those five, not an official EvalScope total.
 * `datasets` keep per-benchmark scores for drill-down.
 *
 * Cron is wall-clock in `zone`. `0 0 * * *` + Asia/Shanghai = 每天 00:00.
 * Do not interpret cron as UTC.
 * Image / audio / VLM / agent / aigc datasets are out of this suite.
 */

export type EvalDimension = "knowledge" | "chinese" | "math" | "reasoning" | "instruction"

export interface EvalDataset {
  id: string
  name: string
  kind: EvalDimension
}

export const EVAL_CRON = "0 0 * * *"
export const EVAL_ZONE = "Asia/Shanghai"

export const EVAL_KINDS: { id: EvalDimension; key: string }[] = [
  { id: "knowledge", key: "eval.suite.knowledge" },
  { id: "chinese", key: "eval.suite.chinese" },
  { id: "math", key: "eval.suite.math" },
  { id: "reasoning", key: "eval.suite.reasoning" },
  { id: "instruction", key: "eval.suite.instruction" },
]

export const EVAL_DATASETS: EvalDataset[] = [
  { id: "mmlu", name: "MMLU", kind: "knowledge" },
  { id: "gpqa_diamond", name: "GPQA-Diamond", kind: "knowledge" },
  { id: "super_gpqa", name: "SuperGPQA", kind: "knowledge" },
  { id: "qasc", name: "QASC", kind: "knowledge" },
  { id: "sciq", name: "SciQ", kind: "knowledge" },
  { id: "ceval", name: "C-Eval", kind: "chinese" },
  { id: "cmmlu", name: "C-MMLU", kind: "chinese" },
  { id: "gsm8k", name: "GSM8K", kind: "math" },
  { id: "math_500", name: "MATH-500", kind: "math" },
  { id: "aime24", name: "AIME-2024", kind: "math" },
  { id: "aime25", name: "AIME-2025", kind: "math" },
  { id: "aime26", name: "AIME-2026", kind: "math" },
  { id: "mgsm", name: "MGSM", kind: "math" },
  { id: "arc", name: "ARC", kind: "reasoning" },
  { id: "commonsense_qa", name: "CommonsenseQA", kind: "reasoning" },
  { id: "piqa", name: "PIQA", kind: "reasoning" },
  { id: "siqa", name: "SIQA", kind: "reasoning" },
  { id: "logi_qa", name: "LogiQA", kind: "reasoning" },
  { id: "race", name: "RACE", kind: "reasoning" },
  { id: "ifeval", name: "IFEval", kind: "instruction" },
  { id: "ifbench", name: "IFBench", kind: "instruction" },
  { id: "multi_if", name: "Multi-IF", kind: "instruction" },
]

export interface EvalJobModel {
  id: string
  name: string
  provider: string
  apiUrl?: string
  apiKey?: string
}

export interface EvalJobSchedule {
  kind: "cron"
  cron: string
  zone: string
}

export interface EvalJobCreate {
  suite: "builtin"
  datasets: string[]
  models: EvalJobModel[]
  schedule: EvalJobSchedule
}

export interface EvalJobInfo {
  id: string
  suite: "builtin"
  datasets: string[]
  models: EvalJobModel[]
  schedule: EvalJobSchedule
  status: "pending" | "scheduled" | "running" | "done" | "failed"
  createdAt: string
}

interface EvalJobCreateResult {
  ok: boolean
  job?: EvalJobInfo
  message?: string
}

interface EvalJobListResult {
  items: EvalJobInfo[]
}

export type EvalRemoval =
  | { kind: "run"; id: string }
  | { kind: "image"; id: string; ids: string[] }

export interface EvalDatasetScore {
  scoreId?: string
  id: string
  name: string
  kind: EvalDimension
  score: number | null
  n: number
}

export interface EvalModelReport {
  executionId?: string
  jobId?: string
  createdAt?: string
  id: string
  name: string
  provider: string
  overall: number | null
  dimensions: Record<EvalDimension, number | null>
  datasets: EvalDatasetScore[]
}


export interface EvalModelHistory {
  source: "real" | "mock"
  model: { id: string; name: string; provider: string }
  datasets: EvalDataset[]
  points: EvalModelReport[]
}

export interface EvalReport {
  jobId: string
  suite: "builtin"
  createdAt: string
  models: EvalModelReport[]
}

export function evalPayload(models: EvalJobModel[]): EvalJobCreate {
  return {
    suite: "builtin",
    datasets: EVAL_DATASETS.map((row) => row.id),
    models,
    schedule: {
      kind: "cron",
      cron: EVAL_CRON,
      zone: EVAL_ZONE,
    },
  }
}
