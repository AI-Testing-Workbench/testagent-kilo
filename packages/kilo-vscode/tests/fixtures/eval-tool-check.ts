import { mock } from "bun:test"
import { strict as assert } from "node:assert"
import { createRequire } from "node:module"
import { resolve } from "node:path"
import { listen } from "../../src/testagent/eval-mcp"

mock.module("vscode", () => ({ env: { appRoot: process.env.TESTAGENT_EVAL_TEST_ROOT } }))
const { definitions, execute } = await import("../../src/testagent/eval-tools")
const datasets = await execute("datasets", {})
assert.match(JSON.stringify(datasets), /gsm8k/)
const models = await execute("models", {})
assert.doesNotMatch(JSON.stringify(models), /secret|private\.example/)
await assert.rejects(execute("start_model_evaluation", { name: "Test", datasetIds: ["unknown"], modelIds: ["cfg-1"] }), /Unknown model benchmark/)
const result = await execute("start_model_evaluation", { name: "Test", datasetIds: ["gsm8k"], modelIds: ["cfg-1"] })
assert.doesNotMatch(JSON.stringify(result), /private\.example/)
assert.deepEqual(await execute("model_results", {}), { source: "real", job: undefined, report: null })

const require = createRequire(resolve(import.meta.dir, "../../../testagent-core/packages/opencode/package.json"))
const { Client } = require("@modelcontextprotocol/sdk/client/index.js")
const { StreamableHTTPClientTransport } = require("@modelcontextprotocol/sdk/client/streamableHttp.js")
const server = await listen(definitions, execute)
const client = new Client({ name: "test", version: "1" })
try {
  await client.connect(new StreamableHTTPClientTransport(new URL(server.url), {
    requestInit: { headers: { Authorization: `Bearer ${server.token}` } },
  }))
  const response = await client.callTool({ name: "models", arguments: {} })
  assert.match(response.content[0].text, /cfg-1/)
  assert.doesNotMatch(response.content[0].text, /secret|private\.example/)
} finally {
  await client.close()
  server.close()
}
