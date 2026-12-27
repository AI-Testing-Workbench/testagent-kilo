import * as vscode from "vscode"
import type { AgentManagerProvider } from "../agent-manager/AgentManagerProvider"
import {
  failure,
  LOCAL_EVALUATION_COMMAND,
  parse,
  snapshot,
  type LocalEvaluationResponse,
} from "../agent-manager/local-skill-evaluation"

export function registerLocalSkillEvaluation(context: vscode.ExtensionContext, provider: AgentManagerProvider): void {
  context.subscriptions.push(
    vscode.commands.registerCommand(
      LOCAL_EVALUATION_COMMAND,
      async (input: unknown): Promise<LocalEvaluationResponse> => {
        const parsed = parse(input)
        if (!parsed.ok) return parsed.error
        try {
          const state = await provider.openSkillEvaluationSession(parsed.value.skillId, false)
          if (!state.success)
            return failure("agent_manager_unavailable", state.error?.message ?? "无法检查 Agent Manager 状态。")
          if (state.running) return failure("evaluation_in_progress", "当前评测正在准备，请稍后重试。")
          const models = await provider.listSkillEvaluationModels()
          if (
            !models.some(
              (item) =>
                item.providerID === parsed.value.model.providerID && item.modelID === parsed.value.model.modelID,
            )
          ) {
            return failure("model_unavailable", "指定的模型不可用。")
          }
        } catch (err) {
          return failure("agent_manager_unavailable", err instanceof Error ? err.message : String(err))
        }
        const result = await snapshot(parsed.value, context.globalStorageUri.fsPath).then(
          (value) => ({ value }),
          (err: unknown) => ({ err }),
        )
        if ("err" in result) {
          const err = result.err
          const code =
            err instanceof Error && "code" in err && err.code === "skill_directory_invalid"
              ? "skill_directory_invalid"
              : "skill_snapshot_failed"
          return failure(code, err instanceof Error ? err.message : String(err))
        }
        const prepared = result.value
        try {
          provider.openPanel()
          if (await provider.prepareSkillEvaluation(prepared))
            return { accepted: true, count: prepared.versions.length }
          await prepared.cleanup?.()
          return failure("evaluation_in_progress", "当前评测正在准备，请稍后重试。")
        } catch (err) {
          await prepared.cleanup?.()
          return failure("agent_manager_unavailable", err instanceof Error ? err.message : String(err))
        }
      },
    ),
  )
}
