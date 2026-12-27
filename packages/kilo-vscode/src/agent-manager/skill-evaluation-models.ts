import type { KiloClient } from "@kilocode/sdk/v2/client"
import type { SkillEvaluationModelOption } from "./skill-evaluation"

export async function list(client: KiloClient, directory: string): Promise<SkillEvaluationModelOption[]> {
  const response = await client.provider.list({ directory }, { throwOnError: true })
  const defaults = response.data.default ?? {}
  const seen = new Set<string>()
  const models = response.data.all.flatMap((provider) =>
    Object.values(provider.models).flatMap((model) => {
      const providerID = model.providerID || provider.id
      const modelID = model.id
      const key = `${providerID}/${modelID}`
      if (seen.has(key)) return []
      seen.add(key)
      return [
        {
          providerID,
          modelID,
          name: model.name || modelID,
          providerName: provider.name || providerID,
          isDefault: defaults[providerID] === modelID,
        },
      ]
    }),
  )
  for (const [providerID, modelID] of Object.entries(defaults)) {
    const key = `${providerID}/${modelID}`
    if (seen.has(key)) continue
    seen.add(key)
    models.push({ providerID, modelID, name: modelID, providerName: providerID, isDefault: true })
  }
  return models.sort(
    (left, right) => Number(right.isDefault) - Number(left.isDefault) || left.name!.localeCompare(right.name!),
  )
}
