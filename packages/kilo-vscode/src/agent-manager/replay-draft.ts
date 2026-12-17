import type { KiloClient } from "@kilocode/sdk/v2/client"
import { plan, type Msg } from "./replay-plan"

export async function load(
  client: KiloClient,
  input: { sessionID: string; messageID: string; partID: string; directory: string },
) {
  const { data } = await client.session.messages(
    { sessionID: input.sessionID, directory: input.directory },
    { throwOnError: true },
  )
  const result = plan(data as Msg[], input.messageID, input.partID)
  if (!result.ok) throw new Error(result.error)
  return result.value.scripts[0]
}
