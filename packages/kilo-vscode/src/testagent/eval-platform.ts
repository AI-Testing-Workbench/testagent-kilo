/**
 * Extension hop to the remote evaluation scheduler and session-manage.
 * Webview never fetches these URLs; keep all I/O here.
 */

import * as vscode from "vscode"
import type { EvalModelHistory, EvalRemoval, EvalReport } from "../shared/eval-suite"
import { KILO_PROVIDER_ID } from "../shared/provider-model"
import type { AgentChoices, AgentReport, AgentView } from "../shared/eval-agent"
import { endpoint } from "./eval-product"

const SMALL = new Set(["kilo-auto/small", "auto-small"])

type EvalKind = "view" | "review" | "skillsbench" | "evalscope"

interface EvalSet {
  id: string
  sessionId?: string
  messageId?: string
  nodeCount?: number
  toolCount?: number
  userId?: string
  skillName?: string
  skillContent?: string
  title?: string
  createdAt?: string
  domain?: string
  scale?: string
  detail?: string
  kind?: EvalKind
  hasProviders?: boolean
}

interface EvalModel {
  id: string
  name: string
}

interface EvalJob {
  id: string
  builtin: boolean
  name?: string
  models?: { id: string; name: string; provider?: string; configId?: string; apiUrl?: string }[]
  datasetIds: string[]
  datasetNames: string[]
  modelId: string
  modelName: string
  modelIds?: string[]
  modelNames?: string[]
  suite?: "domain" | "builtin" | "skillsbench"
  mode: "now" | "later"
  at?: string
  cron?: string
  play?: "call" | "node"
  image?: string
  status: "pending" | "scheduled" | "running" | "done" | "failed" | "cancelled"
  createdAt: string
  error?: string
}

interface EvalRun {
  id: string
  jobId: string
  datasetId: string
  datasetName?: string
  datasetKind?: "domain" | "skillsbench" | "evalscope"
  modelId: string
  modelName: string
  suite?: "domain" | "builtin" | "skillsbench"
  status: "queued" | "cloning" | "restoring" | "running" | "done" | "failed" | "skipped"
  sessionId?: string
  sourceSessionId?: string
  startedAt?: string
  endedAt?: string
  error?: string
  metrics?: {
    toolCalls?: number
    toolErrorCount?: number
    elapsedMs?: number
  }
}

interface EvalRule {
  id: string
  name: string
  pattern: string
  description?: string
  enabled: boolean
  sandboxIds?: string
  scheduleIerval: number
  runRequestedTime?: string
  lastRunTime?: string
  lastRunSandboxId?: string
  lastRunStatus?: string
  lastRunStats?: {
    runRequestedTime?: string
    stats?: Record<string, unknown>
    error?: string
  }
  createdAt?: string
  updatedAt?: string
  deleted?: boolean
}

interface EvalScan {
  id: string
  executionSandboxId?: string
  sandboxId: string
  sessionId: string
  maxMessages?: number
  status: "queued" | "done" | "failed"
  requestedTime?: string
  ackedTime?: string
  collectionId?: string
  stats?: Record<string, unknown>
  error?: string
}

class EvalError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "EvalError"
  }
}

function dict(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

function text(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  if (!value) return undefined
  return value
}

function strings(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === "string")
}

function origin(): string {
  return endpoint(vscode.env.appRoot)
}

function fail(json: unknown, body: string, status: number): string {
  const row = dict(json)
  if (row) {
    const message = text(row.message)
    if (message) return message
    if (typeof row.detail === "string" && row.detail) return row.detail
    if (Array.isArray(row.detail)) {
      const first = dict(row.detail[0])
      const msg = first ? text(first.msg) : undefined
      if (msg) return msg
    }
  }
  if (body) return body.slice(0, 200)
  return `HTTP ${status}`
}

function parse(body: string): unknown {
  if (!body) return {}
  try {
    return JSON.parse(body)
  } catch {
    return { message: body }
  }
}

async function call(method: string, path: string, body?: unknown): Promise<unknown> {
  const res = await fetch(origin() + path, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  }).catch((err: unknown) => {
    throw new EvalError(err instanceof Error ? err.message : "scheduler unreachable")
  })
  const raw = await res.text()
  const json = parse(raw)
  if (!res.ok) throw new EvalError(fail(json, raw, res.status))
  return json
}

async function manageCall(method: string, path: string, body?: unknown): Promise<unknown> {
  const res = await fetch(origin() + path, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  }).catch((err: unknown) => {
    throw new EvalError(err instanceof Error ? err.message : "session-manage unreachable")
  })
  const raw = await res.text()
  const json = parse(raw)
  const row = dict(json)
  const code = row ? text(row.returnCode) : undefined
  if (code && code !== "SUC0000") throw new EvalError(text(row?.errorMsg) || code)
  if (!res.ok) throw new EvalError(fail(json, raw, res.status))
  return row?.body
}

function kindOf(row: Record<string, unknown>): EvalKind | undefined {
  const tab = row.tab
  if (tab === "view" || tab === "review" || tab === "skillsbench" || tab === "evalscope") return tab
  if (row.kind === "skillsbench" || row.kind === "evalscope") return row.kind
  if (row.kind === "domain") return "view"
  return undefined
}

function mapSet(value: unknown): EvalSet | undefined {
  const row = dict(value)
  const id = row ? text(row.id) : undefined
  if (!row || !id) return undefined
  const detail = text(row.detail)
  const counts = (() => {
    if (!detail) return undefined
    try {
      const data = dict(JSON.parse(detail))
      const groups = Array.isArray(data?.matchCoords) ? data.matchCoords : []
      const group = groups.map(dict).find((item) => item?.ruleId === "session-tools")
      if (!group || !Array.isArray(group.coords)) return undefined
      const nodes = new Map<string, number | undefined>()
      for (const raw of group.coords) {
        const item = dict(raw)
        const mid = text(item?.messageId)
        if (!mid) continue
        const count = item?.toolCount
        nodes.set(mid, typeof count === "number" && Number.isInteger(count) && count >= 0 ? count : undefined)
      }
      const values = [...nodes.values()]
      return {
        nodeCount: nodes.size,
        toolCount: values.every((count) => count !== undefined)
          ? values.reduce<number>((sum, count) => sum + (count ?? 0), 0)
          : undefined,
      }
    } catch {
      return undefined
    }
  })()
  return {
    id,
    ...counts,
    sessionId: text(row.sessionId),
    userId: text(row.userId),
    messageId: text(row.messageId),
    skillName: text(row.skillName),
    skillContent: text(row.skillContent),
    title: text(row.title),
    createdAt: text(row.createdAt),
    domain: text(row.domain),
    scale: text(row.scale),
    detail: text(row.detail),
    kind: kindOf(row),
    hasProviders: typeof row.hasProviders === "boolean" ? row.hasProviders : undefined,
  }
}

function suiteOf(value: unknown): EvalJob["suite"] {
  if (value === "domain" || value === "builtin" || value === "skillsbench") return value
  return undefined
}

function runKind(value: unknown): EvalRun["datasetKind"] {
  if (value === "domain" || value === "skillsbench" || value === "evalscope") return value
  return undefined
}

function statusOf(value: unknown): EvalJob["status"] {
  if (
    value === "pending" ||
    value === "scheduled" ||
    value === "running" ||
    value === "done" ||
    value === "failed" ||
    value === "cancelled"
  ) {
    return value
  }
  return "pending"
}

function mapJob(value: unknown): EvalJob | undefined {
  const row = dict(value)
  const id = row ? text(row.id) : undefined
  if (!row || !id) return undefined
  const mode = row.mode === "later" ? "later" : "now"
  // Older schedulers only give built-in tasks a name, except the two unnamed presets.
  const preset = id === "job-builtin-demo" || id === "job-skillsbench-demo"
  const named = id.startsWith("job-") && !!text(row.name)?.trim()
  const builtin = typeof row.builtin === "boolean" ? row.builtin : preset || named
  return {
    id,
    builtin: builtin && (row.suite === "builtin" || row.suite === "skillsbench" || (row.suite === "domain" && id.startsWith("job-builtin-"))),
    name: text(row.name),
    models: Array.isArray(row.models)
      ? row.models.map((value: unknown) => {
          const model = dict(value)
          return {
            id: text(model?.id) || "",
            name: text(model?.name) || "",
            provider: text(model?.provider),
            configId: text(model?.configId),
            apiUrl: text(model?.apiUrl),
          }
        })
      : undefined,
    datasetIds: strings(row.datasetIds),
    datasetNames: strings(row.datasetNames),
    modelId: text(row.modelId) || "",
    modelName: text(row.modelName) || "",
    modelIds: strings(row.modelIds),
    modelNames: strings(row.modelNames),
    suite: suiteOf(row.suite),
    mode,
    at: text(row.at),
    cron: text(row.cron),
    play: row.play === "node" || row.play === "call" ? row.play : undefined,
    image: text(row.image),
    status: statusOf(row.status),
    createdAt: text(row.createdAt) || "",
    error: text(row.error),
  }
}

function runStatus(value: unknown): EvalRun["status"] {
  if (
    value === "queued" ||
    value === "cloning" ||
    value === "restoring" ||
    value === "running" ||
    value === "done" ||
    value === "failed" ||
    value === "skipped"
  ) {
    return value
  }
  return "queued"
}

function mapRun(value: unknown): EvalRun | undefined {
  const row = dict(value)
  const id = row ? text(row.id) : undefined
  const jobId = row ? text(row.jobId) : undefined
  const datasetId = row ? text(row.datasetId) : undefined
  if (!row || !id || !jobId || !datasetId) return undefined
  const model = dict(row.model)
  const metrics = dict(row.metrics)
  return {
    id,
    jobId,
    datasetId,
    datasetName: text(row.datasetName),
    datasetKind: runKind(row.datasetKind),
    modelId: text(model?.id) || "",
    modelName: text(model?.name) || text(model?.id) || "",
    suite: suiteOf(row.suite),
    status: runStatus(row.status),
    sessionId: text(row.sessionId),
    sourceSessionId: text(row.sourceSessionId),
    startedAt: text(row.startedAt),
    endedAt: text(row.endedAt),
    error: text(row.error),
    metrics: metrics
      ? {
          toolCalls: typeof metrics.toolCalls === "number" ? metrics.toolCalls : undefined,
          toolErrorCount: typeof metrics.toolErrorCount === "number" ? metrics.toolErrorCount : undefined,
          elapsedMs: typeof metrics.elapsedMs === "number" ? metrics.elapsedMs : undefined,
        }
      : undefined,
  }
}

function modelsOf(id: string, name: string) {
  const slash = id.indexOf("/")
  if (slash <= 0) return { id, name: name || id, provider: "" }
  return { id: id.slice(slash + 1), name: name || id.slice(slash + 1), provider: id.slice(0, slash) }
}

function urlOf(row: Record<string, unknown> | undefined, mid: string) {
  const opts = dict(row?.options)
  const fromOpts = text(opts?.baseURL) || text(opts?.baseUrl) || text(opts?.endpoint)
  if (fromOpts) return fromOpts
  const models = dict(row?.models)
  const model = dict(models?.[mid])
  const api = dict(model?.api)
  return text(api?.url)
}

interface EvalModelCfg {
  id: string
  name: string
  modelId: string
  apiUrl: string
  hasKey: boolean
  createdAt?: string
}

function mapCfg(value: unknown): EvalModelCfg | undefined {
  const row = dict(value)
  const id = row ? text(row.id) : undefined
  const name = row ? text(row.name) : undefined
  const modelId = row ? text(row.modelId) : undefined
  const apiUrl = row ? text(row.apiUrl) : undefined
  if (!row || !id || !name || !modelId || !apiUrl) return undefined
  return {
    id,
    name,
    modelId,
    apiUrl,
    hasKey: row.hasKey === true,
    createdAt: text(row.createdAt),
  }
}

function bindModels(ids: string[], names: string[], listed?: unknown) {
  const body = dict(listed)
  const map: Record<string, Record<string, unknown>> = {}
  const all = body && Array.isArray(body.all) ? body.all : []
  for (const item of all) {
    const row = dict(item)
    const pid = row ? text(row.id) : undefined
    if (row && pid) map[pid] = row
  }
  const providers = body ? dict(body.providers) : undefined
  if (providers) {
    for (const pid of Object.keys(providers)) {
      const row = dict(providers[pid])
      if (row && !map[pid]) map[pid] = row
    }
  }
  return ids.map((id, index) => {
    const ref = modelsOf(id, names[index] || id)
    const apiUrl = urlOf(map[ref.provider], ref.id)
    return apiUrl ? { ...ref, apiUrl } : ref
  })
}

async function postJob(body: Record<string, unknown>, id?: string): Promise<{ ok: boolean; job?: EvalJob; message?: string }> {
  const path = "/api/v1/eval/jobs"
  const url = id ? `${path}/${encodeURIComponent(id)}` : body.suite ? `${path}/builtin` : path
  return call(id ? "PUT" : "POST", url, body)
    .then((json) => {
      const row = dict(json)
      const job = mapJob(row?.job)
      if (job) return { ok: true, job }
      return { ok: false, message: "invalid job" }
    })
    .catch((err: unknown) => ({
      ok: false,
      message: err instanceof Error ? err.message : "save failed",
    }))
}

export async function list(kind: EvalKind): Promise<EvalSet[]> {
  const json = await call("GET", `/api/v1/eval/datasets?kind=${kind}`)
  const row = dict(json)
  const items = Array.isArray(row?.items) ? row.items : []
  return items.map(mapSet).filter((item): item is EvalSet => item !== undefined)
}

export async function remove(id: string): Promise<{ ok: boolean; message?: string }> {
  return call("DELETE", `/api/v1/eval/datasets/${encodeURIComponent(id)}`)
    .then(() => ({ ok: true }))
    .catch((err: unknown) => ({
      ok: false,
      message: err instanceof Error ? err.message : "delete failed",
    }))
}

export async function review(id: string, action: "approve" | "reject"): Promise<{ ok: boolean; message?: string }> {
  return call("POST", `/api/v1/eval/datasets/${encodeURIComponent(id)}/review`, { action })
    .then(() => ({ ok: true }))
    .catch((err: unknown) => ({
      ok: false,
      message: err instanceof Error ? err.message : "review failed",
    }))
}

export async function catalog(): Promise<EvalSet[]> {
  const kinds: EvalKind[] = ["view", "skillsbench", "evalscope"]
  const groups = await Promise.all(kinds.map((kind) => list(kind)))
  return groups.flat().filter((item) => !item.id.startsWith("business-"))
}

export async function listModels(cache: unknown): Promise<EvalModel[]> {
  const msg = dict(cache)
  const providers = dict(msg?.providers)
  if (!providers) return []
  const connected = strings(msg?.connected)
  const out: EvalModel[] = []
  for (const pid of Object.keys(providers)) {
    const provider = dict(providers[pid])
    const models = dict(provider?.models)
    if (!provider || !models) continue
    const source = text(provider.source) || ""
    const live = connected.includes(pid) || (pid === KILO_PROVIDER_ID && source === "config")
    if (!live) continue
    const pname = text(provider.name) || pid
    for (const mid of Object.keys(models)) {
      if (pid === KILO_PROVIDER_ID && SMALL.has(mid)) continue
      const model = dict(models[mid])
      const name = (model ? text(model.name) : undefined) || mid
      out.push({ id: `${pid}/${mid}`, name: `${pname} / ${name}` })
    }
  }
  return out
}

export async function listJobs(): Promise<EvalJob[]> {
  const json = await call("GET", "/api/v1/eval/jobs")
  const row = dict(json)
  const items = Array.isArray(row?.items) ? row.items : []
  return items.map(mapJob).filter((item): item is EvalJob => item !== undefined)
}

export async function listRuns(query?: {
  kind?: "domain" | "skillsbench" | "evalscope"
  page?: number
  limit?: number
}): Promise<{
  items: EvalRun[]
  total: number
  page: number
  limit: number
  kind?: "domain" | "skillsbench" | "evalscope"
}> {
  const params = new URLSearchParams()
  if (query?.kind) params.set("kind", query.kind)
  if (query?.page) params.set("page", String(query.page))
  if (query?.limit) params.set("limit", String(query.limit))
  const qs = params.toString()
  const json = await call("GET", qs ? `/api/v1/eval/runs?${qs}` : "/api/v1/eval/runs")
  const row = dict(json)
  const items = Array.isArray(row?.items) ? row.items : []
  return {
    items: items.map(mapRun).filter((item): item is EvalRun => item !== undefined),
    total: typeof row?.total === "number" ? row.total : items.length,
    page: typeof row?.page === "number" ? row.page : query?.page || 1,
    limit: typeof row?.limit === "number" ? row.limit : query?.limit || 20,
    kind: runKind(row?.kind) ?? query?.kind,
  }
}

export async function listCfgs(): Promise<EvalModelCfg[]> {
  const json = await call("GET", "/api/v1/eval/models")
  const row = dict(json)
  const items = Array.isArray(row?.items) ? row.items : []
  return items.map(mapCfg).filter((item): item is EvalModelCfg => item !== undefined)
}

export async function saveCfg(input: {
  id?: string
  name: string
  modelId: string
  apiUrl: string
  apiKey?: string
}): Promise<{ ok: boolean; item?: EvalModelCfg; message?: string }> {
  const path = input.id ? `/api/v1/eval/models/${encodeURIComponent(input.id)}` : "/api/v1/eval/models"
  const method = input.id ? "PUT" : "POST"
  const body: Record<string, unknown> = {
    name: input.name,
    modelId: input.modelId,
    apiUrl: input.apiUrl,
  }
  if (input.apiKey) body.apiKey = input.apiKey
  return call(method, path, body)
    .then((json) => {
      const row = dict(json)
      const item = mapCfg(row?.item)
      if (item) return { ok: true, item }
      return { ok: false, message: "invalid model" }
    })
    .catch((err: unknown) => ({
      ok: false,
      message: err instanceof Error ? err.message : "save failed",
    }))
}

export async function dropCfg(id: string): Promise<{ ok: boolean; message?: string }> {
  return call("DELETE", `/api/v1/eval/models/${encodeURIComponent(id)}`)
    .then(() => ({ ok: true }))
    .catch((err: unknown) => ({
      ok: false,
      message: err instanceof Error ? err.message : "delete failed",
    }))
}

export async function saveJob(input: {
  id?: string
  name?: string
  datasetIds: string[]
  modelId?: string
  modelIds?: string[]
  modelNames?: string[]
  evalModelIds?: string[]
  suite?: "domain" | "builtin" | "skillsbench"
  mode: "now" | "later"
  at?: string
  cron?: string
  play?: "call" | "node"
  listed?: unknown
  image?: string
}): Promise<{ ok: boolean; job?: EvalJob; message?: string }> {
  const evalIds = input.evalModelIds?.length ? input.evalModelIds : []
  if (input.suite === "builtin" || input.suite === "skillsbench" || evalIds.length > 0) {
    if (evalIds.length === 0) return { ok: false, message: "no model" }
    if (!input.datasetIds.length) return { ok: false, message: "no datasets" }
    if (input.mode === "later" && !input.at && !input.cron) return { ok: false, message: "no schedule" }
    return postJob({
      suite: input.suite,
      name: input.name,
      datasetIds: input.datasetIds,
      evalModelIds: evalIds,
      mode: input.mode,
      at: input.at,
      cron: input.cron,
    }, input.id)
  }
  const ids = input.modelIds?.length ? input.modelIds : input.modelId ? [input.modelId] : []
  if (ids.length === 0) return { ok: false, message: "no model" }
  const names = input.modelNames?.length ? input.modelNames : ids
  const models = bindModels(ids, names, input.listed)
  try {
    const sets = input.datasetIds
    if (sets.length === 0) return { ok: false, message: "no datasets" }
    if (input.mode === "later" && !input.at && !input.cron) return { ok: false, message: "no schedule" }
    return postJob({
      ...(input.suite === "domain" ? { suite: "domain", name: input.name } : {}),
      datasetIds: sets,
      models,
      modelIds: ids,
      modelNames: names,
      mode: input.mode,
      ...(input.at ? { at: input.at } : {}),
      ...(input.cron ? { cron: input.cron } : {}),
      ...(input.play ? { play: input.play } : {}),
      ...(input.image ? { image: input.image } : {}),
    }, input.suite === "domain" ? input.id : undefined)
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "save failed" }
  }
}

export async function listImages(): Promise<{ items: string[]; message?: string }> {
  return call("GET", "/api/v1/eval/jobs/images")
    .then((json) => {
      const row = dict(json)
      if (!Array.isArray(row?.images)) throw new Error("invalid image list")
      const items = row.images.map((item: unknown) => text(dict(item)?.full_name))
      return { items: items.filter((item: string | undefined): item is string => Boolean(item)) }
    })
    .catch((err: unknown) => ({ items: [], message: err instanceof Error ? err.message : "image list failed" }))
}

export async function dropResult(target: EvalRemoval) {
  return call("DELETE", "/api/v1/eval/results", { ...target, source: "real" })
    .then(() => ({ ok: true }))
    .catch((err: unknown) => ({
      ok: false,
      message: err instanceof Error ? err.message : "delete failed",
    }))
}

export async function dropJob(id: string): Promise<{ ok: boolean; message?: string }> {
  return call("DELETE", `/api/v1/eval/jobs/${encodeURIComponent(id)}`)
    .then(() => ({ ok: true }))
    .catch((err: unknown) => ({
      ok: false,
      message: err instanceof Error ? err.message : "delete failed",
    }))
}

export async function runJob(id: string): Promise<{ ok: boolean; job?: EvalJob; message?: string }> {
  return call("POST", `/api/v1/eval/jobs/${encodeURIComponent(id)}/run`)
    .then((json) => {
      const row = dict(json)
      const job = mapJob(row?.job)
      if (job) return { ok: true, job }
      return { ok: false, message: "invalid job" }
    })
    .catch((err: unknown) => ({
      ok: false,
      message: err instanceof Error ? err.message : "run failed",
    }))
}

export async function jobLog(id: string): Promise<{ text: string; message?: string }> {
  return call("GET", `/api/v1/eval/jobs/${encodeURIComponent(id)}/logs`)
    .then((json) => {
      const row = dict(json)
      return { text: text(row?.text) || "" }
    })
    .catch((err: unknown) => ({
      text: "",
      message: err instanceof Error ? err.message : "log failed",
    }))
}

function asReport(value: unknown): EvalReport | undefined {
  const row = dict(value)
  if (!row || row.suite !== "builtin" || !Array.isArray(row.models)) return undefined
  return row as unknown as EvalReport
}

function asAgent(value: unknown): AgentReport | undefined {
  const row = dict(value)
  const suite = row ? dict(row.suite) : undefined
  if (!row || !Array.isArray(row.rows)) return undefined
  if (row.view !== "replay" && !suite) return undefined
  return row as unknown as AgentReport
}

function asChoices(value: unknown): AgentChoices | undefined {
  const row = dict(value)
  if (!row || !Array.isArray(row.agents) || !Array.isArray(row.models) || !Array.isArray(row.suites)) return undefined
  return row as unknown as AgentChoices
}

export async function scores(id?: string, source?: "real" | "mock"): Promise<{ report?: EvalReport; message?: string }> {
  const params = new URLSearchParams()
  if (id) params.set("jobId", id)
  if (source) params.set("source", source)
  const path = "/api/v1/eval/results" + (params.size ? `?${params}` : "")
  return call("GET", path)
    .then((json) => {
      const row = dict(json)
      if (source && row?.source !== source) throw new EvalError("请更新并重启评测服务以支持数据源切换")
      const report = asReport(row?.report ?? json)
      if (report) return { report }
      return {}
    })
    .catch((err: unknown) => ({
      message: err instanceof Error ? err.message : "results failed",
    }))
}

export async function modelHistory(input: { modelId: string; provider: string; source: "real" | "mock" }) {
  const params = new URLSearchParams(input)
  return call("GET", `/api/v1/eval/results/history?${params}`)
    .then((json) => {
      const row = dict(json)
      if (row?.source !== input.source || !Array.isArray(row?.points) || !Array.isArray(row.datasets))
        throw new EvalError("invalid model history")
      return { history: row as unknown as EvalModelHistory }
    })
    .catch((err: unknown) => ({ message: err instanceof Error ? err.message : "model history failed" }))
}

export async function syncScores(start: boolean): Promise<{ status: string; message: string }> {
  const data = dict(await call(start ? "POST" : "GET", "/api/v1/eval/results/sync"))
  if (!data || typeof data.status !== "string") throw new EvalError("invalid sync response")
  return { status: data.status, message: text(data.message) || "" }
}

export function agentView(view?: AgentView): AgentView {
  if (view === "agents" || view === "replay") return view
  return "models"
}

export async function agentScores(query: {
  source?: "real" | "mock"
  view?: AgentView
  agentId?: string
  modelId?: string
  suiteId?: string
}): Promise<{ report?: AgentReport; choices?: AgentChoices; message?: string }> {
  const params = new URLSearchParams()
  if (query.source) params.set("source", query.source)
  params.set("view", agentView(query.view))
  if (query.agentId) params.set("agentId", query.agentId)
  if (query.modelId) params.set("modelId", query.modelId)
  if (query.suiteId) params.set("suiteId", query.suiteId)
  return call("GET", `/api/v1/eval/agent/compare?${params}`)
    .then((json) => {
      const row = dict(json)
      if (query.source && row?.source !== query.source) throw new EvalError("请更新并重启评测服务以支持数据源切换")
      const report = asAgent(row?.report)
      const choices = asChoices(row?.choices)
      return {
        ...(report ? { report } : {}),
        ...(choices ? { choices } : {}),
      }
    })
    .catch((err: unknown) => ({
      message: err instanceof Error ? err.message : "results failed",
    }))
}

function mapRule(value: unknown): EvalRule | undefined {
  const row = dict(value)
  const id = row ? text(row.id) : undefined
  const name = row ? text(row.name) : undefined
  const pattern = row ? text(row.pattern) : undefined
  if (!row || !id || !name || !pattern) return undefined
  const secs = row.scheduleIerval
  const run = dict(row.lastRunStats)
  return {
    id,
    name,
    pattern,
    description: text(row.description),
    enabled: row.enabled === true,
    sandboxIds: text(row.sandboxIds),
    scheduleIerval: typeof secs === "number" && Number.isFinite(secs) ? secs : 0,
    runRequestedTime: text(row.runRequestedTime),
    lastRunTime: text(row.lastRunTime),
    lastRunSandboxId: text(row.lastRunSandboxId),
    lastRunStatus: text(row.lastRunStatus),
    lastRunStats: run
      ? { runRequestedTime: text(run.runRequestedTime), stats: dict(run.stats), error: text(run.error) }
      : undefined,
    createdAt: text(row.createdAt) ?? text(row.createdTime),
    updatedAt: text(row.updatedAt) ?? text(row.updatedTime),
    deleted: row.deleted === true,
  }
}

function mapScan(value: unknown): EvalScan | undefined {
  const row = dict(value)
  const id = row ? text(row.id) : undefined
  const box = row ? text(row.sandboxId) : undefined
  const sid = row ? text(row.sessionId) : undefined
  const status = row?.status
  if (!row || !id || !box || !sid) return undefined
  if (status !== "queued" && status !== "done" && status !== "failed") return undefined
  return {
    id,
    sandboxId: box,
    executionSandboxId: text(row.executionSandboxId),
    sessionId: sid,
    maxMessages: typeof row.maxMessages === "number" ? row.maxMessages : 100,
    status,
    requestedTime: text(row.requestedTime),
    ackedTime: text(row.ackedTime),
    collectionId: text(row.collectionId),
    stats: dict(row.stats),
    error: text(row.error),
  }
}

export async function listRules(): Promise<EvalRule[]> {
  const json = await manageCall("GET", "/api/v1/rules?enabledOnly=false&includeDeleted=false")
  const row = dict(json)
  const items = Array.isArray(row?.rules) ? row.rules : []
  return items.map(mapRule).filter((item): item is EvalRule => item !== undefined)
}

export async function saveRule(input: {
  id?: string
  name: string
  pattern: string
  description?: string
  sandboxIds?: string
  scheduleIerval?: number
  enabled?: boolean
  runNow?: boolean
}): Promise<{ ok: boolean; rule?: EvalRule; ran?: boolean; message?: string }> {
  const path = input.id ? `/api/v1/rules/${encodeURIComponent(input.id)}` : "/api/v1/rules"
  const method = input.id ? "PUT" : "POST"
  const runNow = !input.id && input.runNow === true
  return manageCall(method, path, {
    name: input.name,
    pattern: input.pattern,
    description: input.description ?? "",
    sandboxIds: input.sandboxIds ?? "",
    scheduleIerval: input.scheduleIerval ?? 0,
    enabled: input.enabled ?? true,
    runNow,
  })
    .then((json) => {
      const rule = mapRule(json)
      if (rule) return { ok: true, rule, ran: runNow && Boolean(rule.runRequestedTime) }
      return { ok: false, message: "invalid rule" }
    })
    .catch((err: unknown) => ({
      ok: false,
      message: err instanceof Error ? err.message : "save failed",
    }))
}

export async function runRule(id: string): Promise<{ ok: boolean; rule?: EvalRule; message?: string }> {
  return manageCall("POST", `/api/v1/rules/${encodeURIComponent(id)}/run`)
    .then((json) => {
      const rule = mapRule(json)
      if (rule) return { ok: true, rule }
      return { ok: false, message: "invalid rule" }
    })
    .catch((err: unknown) => ({
      ok: false,
      message: err instanceof Error ? err.message : "run failed",
    }))
}

export async function dropRule(id: string): Promise<{ ok: boolean; message?: string }> {
  return manageCall("DELETE", `/api/v1/rules/${encodeURIComponent(id)}`)
    .then(() => ({ ok: true }))
    .catch((err: unknown) => ({
      ok: false,
      message: err instanceof Error ? err.message : "delete failed",
    }))
}

export async function importRecords(input: {
  action: "list" | "detail" | "delete"
  kind?: "session" | "time"
  id?: string
  page?: number
  limit?: number
}) {
  if (input.action === "list") {
    const params = new URLSearchParams({ page: String(input.page ?? 1), limit: String(input.limit ?? 20) })
    return manageCall("GET", `/api/v1/imports?${params}`)
  }
  if (!input.kind || !input.id) throw new EvalError("import record is required")
  return manageCall(input.action === "delete" ? "DELETE" : "GET",
    `/api/v1/imports/${input.kind}/${encodeURIComponent(input.id)}`)
}

export async function scanBatch(id?: string, filters?: unknown) {
  const path = "/api/v1/scan-batches"
  if (filters) return manageCall("POST", path, filters)
  return manageCall("GET", id ? `${path}?id=${encodeURIComponent(id)}` : path)
}

export async function scanSession(input: {
  sandboxId: string
  sessionId: string
  maxMessages?: number
  image?: string
}): Promise<{ ok: boolean; scan?: EvalScan; message?: string }> {
  return manageCall("POST", input.image ? "/api/v1/scan-copies" : "/api/v1/scans", {
    sandboxId: input.sandboxId,
    sessionId: input.sessionId,
    maxMessages: input.maxMessages ?? 100,
    ...(input.image ? { image: input.image } : {}),
  })
    .then((json) => {
      const scan = mapScan(json)
      if (scan) return { ok: true, scan }
      return { ok: false, message: "invalid scan" }
    })
    .catch((err: unknown) => ({
      ok: false,
      message: err instanceof Error ? err.message : "scan failed",
    }))
}

export async function getScan(id: string): Promise<{ ok: boolean; scan?: EvalScan; message?: string }> {
  return manageCall("GET", `/api/v1/scans/${encodeURIComponent(id)}`)
    .then((json) => {
      const scan = mapScan(json)
      if (scan) return { ok: true, scan }
      return { ok: false, message: "invalid scan" }
    })
    .catch((err: unknown) => ({
      ok: false,
      message: err instanceof Error ? err.message : "scan failed",
    }))
}

export async function listScans(): Promise<EvalScan[]> {
  const json = await manageCall("GET", "/api/v1/scans?limit=20")
  const row = dict(json)
  const items = Array.isArray(row?.scans) ? row.scans : []
  return items.map(mapScan).filter((item): item is EvalScan => item !== undefined)
}
