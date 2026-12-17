import { randomBytes } from "node:crypto"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"

type Definition = { readonly name: string; readonly description: string; readonly inputSchema: object }
type Handler = (name: string, args: unknown) => Promise<unknown>

export async function listen(definitions: readonly Definition[], execute: Handler) {
  const token = randomBytes(32).toString("hex")
  const respond = (res: ServerResponse, status: number, body?: unknown) => {
    if (body === undefined) return res.writeHead(status).end()
    return res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body))
  }
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    if (req.headers.authorization !== `Bearer ${token}` || req.headers.origin) return respond(res, 403)
    if (req.url !== "/mcp") return respond(res, 404)
    if (req.method !== "POST") return respond(res, 405)
    const chunks: Buffer[] = []
    const size = { bytes: 0 }
    for await (const chunk of req) {
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size.bytes += data.length
      if (size.bytes > 1024 * 1024) return respond(res, 413)
      chunks.push(data)
    }
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"))
    if (!body || typeof body !== "object" || Array.isArray(body)) return respond(res, 400)
    const msg = body as { jsonrpc?: string; id?: string | number; method?: string; params?: Record<string, unknown> }
    if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return respond(res, 400)
    if (msg.id === undefined) return respond(res, 202)
    const result = async () => {
      if (msg.method === "initialize") return { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "testagent-evaluation", version: "1.0.0" } }
      if (msg.method === "ping") return {}
      if (msg.method === "tools/list") return { tools: definitions }
      if (msg.method === "tools/call") {
        try {
          if (typeof msg.params?.name !== "string") throw new Error("Tool name is required")
          const data = await execute(msg.params.name, msg.params.arguments)
          return { content: [{ type: "text", text: JSON.stringify(data) }] }
        } catch (err) {
          return { isError: true, content: [{ type: "text", text: err instanceof Error ? err.message : "Evaluation tool failed" }] }
        }
      }
      return undefined
    }
    const data = await result()
    if (data === undefined) return respond(res, 200, { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not found" } })
    return respond(res, 200, { jsonrpc: "2.0", id: msg.id, result: data })
  }
  const server = createServer((req, res) => {
    void handle(req, res).catch(() => respond(res, 400))
  })
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject)
      resolve()
    })
  })
  server.unref()
  const addr = server.address()
  if (!addr || typeof addr === "string") throw new Error("Could not start evaluation tools")
  return { url: `http://127.0.0.1:${addr.port}/mcp`, token, close: () => server.close() }
}
