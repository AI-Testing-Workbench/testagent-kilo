import * as fsp from "node:fs/promises"
import * as path from "node:path"
import { snapshot as stage, SkillArtifactError } from "./SkillArtifactMaterializer"
import type { SkillEvaluationRequest } from "./skill-evaluation"

export const LOCAL_EVALUATION_COMMAND = "testagent.new.agentManager.prepareLocalSkillEvaluation"

export interface LocalEvaluationRequest {
  apiVersion: 1
  skillId: string
  skillName: string
  versions: Array<{ versionId: string; version: string; skillDirectory: string }>
  model: { providerID: string; modelID: string }
  prompt: string
}

export type LocalEvaluationResponse =
  | { accepted: true; count: number }
  | { accepted: false; error: { code: string; message: string } }

export function failure(code: string, message: string): LocalEvaluationResponse {
  return { accepted: false, error: { code, message } }
}

function required(value: unknown): value is string {
  return typeof value === "string" && Boolean(value.trim())
}

export function parse(
  input: unknown,
): { ok: true; value: LocalEvaluationRequest } | { ok: false; error: LocalEvaluationResponse } {
  if (!input || typeof input !== "object") return { ok: false, error: failure("invalid_request", "请求不能为空。") }
  const data = input as Record<string, unknown>
  if (data.apiVersion !== 1) return { ok: false, error: failure("api_version_unsupported", "不支持的接口版本。") }
  if (!required(data.skillId) || !required(data.skillName) || typeof data.prompt !== "string") {
    return { ok: false, error: failure("invalid_request", "需要提供 Skill ID、名称和提示词。") }
  }
  if (data.skillName.trim() === "." || data.skillName.trim() === "..") {
    return { ok: false, error: failure("invalid_request", "Skill 名称不能是 . 或 ..。") }
  }
  if (!data.model || typeof data.model !== "object")
    return { ok: false, error: failure("invalid_request", "需要提供模型。") }
  const model = data.model as Record<string, unknown>
  if (!required(model.providerID) || !required(model.modelID)) {
    return { ok: false, error: failure("invalid_request", "需要提供模型提供商和模型 ID。") }
  }
  if (!Array.isArray(data.versions) || data.versions.length < 1 || data.versions.length > 2) {
    return { ok: false, error: failure("invalid_versions", "请选择一个或两个 Skill 版本。") }
  }
  const versions = data.versions.map((item: unknown) => {
    if (!item || typeof item !== "object") return undefined
    const value = item as Record<string, unknown>
    if (
      typeof value.versionId !== "string" ||
      !value.versionId.trim() ||
      typeof value.version !== "string" ||
      !value.version.trim()
    )
      return undefined
    if (typeof value.skillDirectory !== "string" || !value.skillDirectory.trim()) return undefined
    return {
      versionId: value.versionId.trim(),
      version: value.version.trim(),
      skillDirectory: value.skillDirectory.trim(),
    }
  })
  if (versions.some((item) => !item))
    return { ok: false, error: failure("invalid_versions", "每个版本都需要 ID、名称和目录。") }
  const items = versions as LocalEvaluationRequest["versions"]
  if (new Set(items.map((item) => item.versionId)).size !== items.length) {
    return { ok: false, error: failure("invalid_versions", "版本 ID 不能重复。") }
  }
  if (items.some((item) => !path.isAbsolute(item.skillDirectory))) {
    return { ok: false, error: failure("skill_directory_invalid", "Skill 目录必须使用绝对路径。") }
  }
  return {
    ok: true,
    value: {
      apiVersion: 1,
      skillId: data.skillId.trim(),
      skillName: data.skillName.trim(),
      versions: items,
      model: { providerID: model.providerID.trim(), modelID: model.modelID.trim() },
      prompt: data.prompt,
    },
  }
}

export async function snapshot(input: LocalEvaluationRequest, storage: string): Promise<SkillEvaluationRequest> {
  await fsp.mkdir(storage, { recursive: true })
  const root = await fsp.mkdtemp(path.join(storage, "local-skill-evaluation-"))
  const cleanup = () => fsp.rm(root, { recursive: true, force: true })
  try {
    const versions = []
    for (const [index, item] of input.versions.entries()) {
      const artifactPath = path.join(root, String(index))
      try {
        const rel = path.relative(item.skillDirectory, root)
        if (!rel || (!rel.startsWith(".." + path.sep) && rel !== ".." && !path.isAbsolute(rel))) {
          throw new SkillArtifactError("skill_artifact_invalid", "Skill 目录不能包含评测快照目录。")
        }
        const digest = await stage(item.skillDirectory, artifactPath)
        versions.push({ versionId: item.versionId, version: item.version, artifactPath, digest })
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        const code =
          err instanceof SkillArtifactError ||
          (err instanceof Error && "code" in err && (err.code === "ENOENT" || err.code === "EACCES"))
            ? "skill_directory_invalid"
            : "skill_snapshot_failed"
        throw Object.assign(new Error(`版本 ${item.version}：${message}`), { code })
      }
    }
    return {
      apiVersion: 1,
      skillId: input.skillId,
      skillName: input.skillName,
      model: input.model,
      prompt: input.prompt,
      versions,
      cleanup,
    }
  } catch (err) {
    await cleanup()
    throw err
  }
}
