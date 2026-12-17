import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const root = mkdtempSync(join(tmpdir(), "testagent-eval-tools-"))
const sent: unknown[] = []
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    const url = new URL(req.url)
    if (url.pathname === "/api/v1/eval/models") return Response.json({ items: [{ id: "cfg-1", name: "Model", modelId: "model-1", apiUrl: "https://private.example", apiKey: "secret", hasKey: true }] })
    if (url.pathname === "/api/v1/eval/datasets") return Response.json({ items: [{ id: "data-1", title: "Dataset", kind: "skillsbench" }] })
    if (url.pathname === "/api/v1/eval/jobs/builtin") {
      const body = await req.json()
      sent.push(body)
      return Response.json({ job: { id: "job-1", name: "Test", suite: "builtin", status: "running", datasetIds: ["gsm8k"], modelIds: ["model-1"], models: [{ apiUrl: "https://private.example" }] } })
    }
    if (url.pathname === "/api/v1/eval/jobs") return Response.json({ items: [] })
    if (url.pathname === "/api/v1/eval/results") return Response.json({ source: "real", report: null })
    return new Response("not found", { status: 404 })
  },
})

beforeAll(() => {
  writeFileSync(join(root, "product.json"), JSON.stringify({ testagentEvalUrl: `http://127.0.0.1:${server.port}` }))
})
afterAll(() => {
  server.stop(true)
  unlinkSync(join(root, "product.json"))
  rmdirSync(root)
})

describe("evaluation tools", () => {
  test("uses real platform requests, validates IDs, and never returns model credentials", async () => {
    const child = Bun.spawn([process.execPath, "run", join(import.meta.dir, "../fixtures/eval-tool-check.ts")], {
      env: { ...process.env, TESTAGENT_EVAL_TEST_ROOT: root },
      stdout: "pipe",
      stderr: "pipe",
    })
    const error = await new Response(child.stderr).text()
    expect({ exit: await child.exited, error }).toEqual({ exit: 0, error: "" })
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ suite: "builtin", mode: "now", datasetIds: ["gsm8k"], evalModelIds: ["cfg-1"] })
  })
})
