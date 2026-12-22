import type { KiloClient } from "@kilocode/sdk/v2/client"
import { definitions, execute } from "./eval-tools"
import { listen } from "./eval-mcp"

const name = "testagent-evaluation"
const state: { server?: ReturnType<typeof listen> } = {}
const marker = { permission: "testagent-eval-assistant", pattern: "session-v1", action: "deny" } as const

export async function prepare(client: KiloClient, directory: string) {
  const current = await client.mcp.status({ directory }, { throwOnError: true })
  if (state.server && current.data?.[name]?.status === "connected") return
  state.server ??= listen(definitions, execute).catch((err: unknown) => {
    state.server = undefined
    throw err
  })
  const server = await state.server
  const result = await client.mcp.add({
    name,
    directory,
    config: { type: "remote", url: server.url, enabled: true, oauth: false, headers: { Authorization: `Bearer ${server.token}` } },
  }, { throwOnError: true })
  const status = result.data?.[name]
  if (status?.status !== "connected") throw new Error(status?.status === "failed" ? status.error : "Evaluation tools are unavailable")
}

export async function session(client: KiloClient, directory: string, id?: string) {
  if (id) {
    const found = await client.session.get({ sessionID: id, directory }, { throwOnError: true }).catch(() => undefined)
    if (found?.data?.permission?.some((rule) => rule.permission === marker.permission && rule.pattern === marker.pattern && rule.action === marker.action)) return found.data
  }
  const created = await client.session.create({ directory, title: "评测助手", permission: [marker] }, { throwOnError: true })
  if (!created.data) throw new Error("Could not create evaluation assistant session")
  return created.data
}
