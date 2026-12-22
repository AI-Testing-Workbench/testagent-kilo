import { describe, expect, test } from "bun:test"
import { createRequire } from "node:module"
import { resolve } from "node:path"
import { listen } from "../../src/testagent/eval-mcp"

const require = createRequire(resolve(import.meta.dir, "../../../testagent-core/packages/opencode/package.json"))
const { Client } = require("@modelcontextprotocol/sdk/client/index.js")
const { StreamableHTTPClientTransport } = require("@modelcontextprotocol/sdk/client/streamableHttp.js")

describe("evaluation MCP transport", () => {
  test("connects with the existing MCP client, lists and invokes tools, and rejects unauthorized requests", async () => {
    const server = await listen(
      [{ name: "datasets", description: "List datasets", inputSchema: { type: "object", properties: {} } }],
      async (name, args) => ({ name, args }),
    )
    const client = new Client({ name: "test", version: "1" })
    const transport = new StreamableHTTPClientTransport(new URL(server.url), {
      requestInit: { headers: { Authorization: `Bearer ${server.token}` } },
    })
    try {
      await client.connect(transport)
      const tools = await client.listTools()
      expect(tools.tools.map((row: { name: string }) => row.name)).toEqual(["datasets"])
      const result = await client.callTool({ name: "datasets", arguments: {} })
      expect(JSON.parse(result.content[0].text)).toEqual({ name: "datasets", args: {} })
      expect((await fetch(server.url, { method: "POST" })).status).toBe(403)
    } finally {
      await client.close()
      server.close()
    }
  })
})
