import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { runInNewContext } from "node:vm"
import { createKiloClient } from "@kilocode/sdk/v2/client"
import { Node, Project, SyntaxKind } from "ts-morph"
import * as vscode from "vscode"
import { KiloProvider } from "../../src/KiloProvider"
import manifest from "../../package.json"

type Call = { method: string; path: string; dir: string | null }
type Message = { type: string; [key: string]: unknown }
type Command = () => ReturnType<KiloProvider["reload"]>
type State = {
  connectionState: string
  isWebviewReady: boolean
  panel?: { active: boolean }
  contextSessionID?: string
  sessionStatusMap: Map<string, "busy" | "retry" | "idle">
  cachedConfigMessage: Message | null
  handleEvent: (event: Message) => void | Promise<void>
  handleUpdateConfig: (patch: object) => Promise<void>
  removeSkill: (location: string) => Promise<boolean>
  removePlugin: (location: string) => Promise<boolean>
}

const roots: string[] = []
const servers: ReturnType<typeof Bun.serve>[] = []
const providers: KiloProvider[] = []
const notices: string[] = []
const errors: string[] = []
const original = {
  showInformationMessage: vscode.window.showInformationMessage,
  showErrorMessage: vscode.window.showErrorMessage,
}

beforeEach(() => {
  Object.assign(vscode.window, {
    showInformationMessage: (message: string) => notices.push(message),
    showErrorMessage: (message: string) => errors.push(message),
  })
})

afterEach(async () => {
  Object.assign(vscode.window, original)
  notices.length = errors.length = 0
  for (const provider of providers.splice(0)) KiloProvider.instances.delete(provider)
  await Promise.all(servers.splice(0).map((server) => server.stop(true)))
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

function fixture(dir?: string, respond?: (call: Call) => Response | undefined | Promise<Response | undefined>) {
  const calls: Call[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url)
      const call = { method: req.method, path: url.pathname, dir: url.searchParams.get("directory") }
      calls.push(call)
      const res = await respond?.(call)
      if (res) return res
      if (req.method === "POST") return Response.json({ success: true })
      if (url.pathname === "/provider") return Response.json({ all: [], connected: [], default: {} })
      if (["/command", "/skill", "/agent"].includes(url.pathname)) return Response.json([])
      return Response.json({})
    },
  })
  servers.push(server)
  const client = createKiloClient({ baseUrl: server.url.origin, directory: "/default" })
  const connection = { getClient: () => client, resolveEventSessionId: () => undefined }
  const view = (projectDirectory?: string) => {
    const sent: Message[] = []
    const provider = new KiloProvider({} as never, connection as never, undefined, { projectDirectory })
    providers.push(provider)
    provider.postMessage = (msg) => sent.push(msg as Message)
    const state = provider as unknown as State
    state.connectionState = "connected"
    return { provider, state, sent }
  }
  return { server, calls, view, ...view(dir) }
}

function commands(provider: KiloProvider, dir: string) {
  // 只运行 activate 中实际的重载路由和命令注册，不启动扩展的其他服务。
  const file = new Project().addSourceFileAtPath(join(import.meta.dir, "../../src/extension.ts"))
  const activate = file.getFunctionOrThrow("activate")
  const calls = activate.getDescendantsOfKind(SyntaxKind.CallExpression).filter((call) => {
    const id = call.getArguments()[0]
    return (
      call.getExpression().getText() === "vscode.commands.registerCommand" &&
      Node.isStringLiteral(id) &&
      id.getLiteralValue().startsWith("testagent.new.reload")
    )
  })
  const src = [activate.getVariableStatementOrThrow("reload"), ...calls].map((node) => node.getText()).join(";\n")
  const handlers = new Map<string, Command>()
  const editor = vscode.Uri.file(join(dir, "file.ts"))
  runInNewContext(new Bun.Transpiler({ loader: "ts" }).transformSync(src), {
    KiloProvider,
    provider,
    vscode: {
      window: { activeTextEditor: { document: { uri: editor } } },
      workspace: {
        getWorkspaceFolder: (uri: vscode.Uri) =>
          uri.fsPath === editor.fsPath ? { uri: vscode.Uri.file(dir) } : undefined,
      },
      commands: { registerCommand: (id: string, fn: Command) => handlers.set(id, fn) },
    },
  })
  return (id: string) => {
    const run = handlers.get(id)
    if (!run) throw new Error(`未注册扩展命令：${id}`)
    return run()
  }
}

const updated = (directory: string) => ({
  type: "config.updated",
  properties: { directory, plugin: true, mcp: true, provider: true },
})

describe("扩展配置热重载", () => {
  it("在当前会话的工作树重载技能，并从相同目录读取技能和命令", async () => {
    const dir = "/repo/第二个 worktree"
    const { provider, state, calls, sent } = fixture()
    provider.setSessionDirectory("s", dir)
    state.contextSessionID = "s"

    expect(await provider.reload("skills")).toEqual({ success: true })
    expect(calls.filter((c) => c.method !== "GET")).toEqual([{ method: "POST", path: "/skill/reload", dir }])
    expect(
      calls
        .filter((c) => c.method === "GET")
        .map((c) => c.path)
        .sort(),
    ).toEqual(["/command", "/skill"])
    expect(calls.every((c) => c.dir === dir)).toBe(true)
    expect(sent.map((m) => m.type).sort()).toEqual(["commandsLoaded", "skillsLoaded"])
    expect(notices).toHaveLength(1)
  })

  it("外部无参命令按编辑器或活动面板选目录，原样返回成功或后端拒绝的结果", async () => {
    const dir = "/projects/编辑器目录"
    const { provider, view, calls, sent } = fixture("/sidebar", (c) =>
      c.path === "/mcp/reload" ? Response.json({ success: false }) : undefined,
    )
    const execute = commands(provider, dir)
    const skills = "testagent.new.reloadSkills"
    const mcp = "testagent.new.reloadMcp"
    expect(manifest.contributes.commands.map((c) => c.command)).toEqual(expect.arrayContaining([skills, mcp]))
    expect(await execute(skills)).toEqual({ success: true })
    expect(calls[0]).toEqual({ method: "POST", path: "/skill/reload", dir })
    expect(
      calls
        .slice(1)
        .map((c) => `${c.method} ${c.path}`)
        .sort(),
    ).toEqual(["GET /command", "GET /skill"])
    expect(calls.every((c) => c.dir === dir)).toBe(true)
    expect(sent).toBeEmpty()

    calls.length = 0
    const tree = "/projects/面板工作树"
    const panel = view(tree)
    panel.state.panel = { active: true }
    const result = await execute(mcp)
    expect(result).toEqual({ success: false, error: expect.stringContaining("任务结束后重试") })
    expect(calls).toEqual([
      { method: "GET", path: "/session/status", dir: tree },
      { method: "POST", path: "/mcp/reload", dir: tree },
    ])
    expect(errors).toEqual([result.error!])
    expect(notices).toEqual([expect.stringContaining(dir)])
    expect(panel.sent).toBeEmpty()
  })

  it.each([500, 404, 405])("HTTP %i 时立即停止，不回退到销毁或宣布成功", async (status) => {
    const { provider, calls } = fixture("/second", (c) =>
      c.path === "/skill/reload" ? Response.json({ message: "无法执行" }, { status }) : undefined,
    )
    const result = await provider.reload("skills")
    expect(result.success).toBe(false)
    expect(result.error).toContain(`HTTP ${status}`)
    expect(result.error?.includes("升级")).toBe(status !== 500)
    if (status === 500) expect(result.error).toContain("无法执行")
    expect(calls).toEqual([{ method: "POST", path: "/skill/reload", dir: "/second" }])
    expect(notices).toEqual([])
    expect(errors).toEqual([result.error!])
  })

  it("服务端明确拒绝技能重载时不读回，也不提示升级或成功", async () => {
    const { provider, calls, sent } = fixture("/second", () => Response.json({ success: false }))
    const result = await provider.reload("skills")
    expect(result).toEqual({ success: false, error: expect.stringContaining("服务端未执行重载") })
    expect(result.error).not.toContain("升级")
    expect(calls).toEqual([{ method: "POST", path: "/skill/reload", dir: "/second" }])
    expect(errors).toEqual([result.error!])
    expect(notices).toBeEmpty()
    expect(sent).toBeEmpty()
  })

  it("网络故障不伪装为端点缺失或成功", async () => {
    const { provider, server } = fixture("/second")
    await server.stop(true)
    const result = await provider.reload("skills")
    expect(result.success).toBe(false)
    expect(result.error).not.toContain("升级")
    expect(errors).toHaveLength(1)
    expect(notices).toEqual([])
  })

  it("重载后的读取失败也不提示成功", async () => {
    const { provider, calls } = fixture("/second", (c) =>
      c.path === "/skill" ? Response.json({ message: "读取失败" }, { status: 500 }) : undefined,
    )
    expect(await provider.reload("skills")).toMatchObject({
      success: false,
      error: expect.stringContaining("读取失败"),
    })
    expect(calls.some((c) => c.path.endsWith("/dispose"))).toBe(false)
    expect(notices).toEqual([])
  })

  it.each(["busy", "retry"] as const)("%s 时阻止强制 MCP 重连，旧版技能端点也不销毁实例", async (status) => {
    const { provider, state, calls } = fixture("/second", () => Response.json({}, { status: 404 }))
    state.sessionStatusMap.set("s", status)
    expect((await provider.reload("mcp")).success).toBe(false)
    expect(calls).toBeEmpty()
    expect((await provider.reload("skills")).success).toBe(false)
    expect(calls.map((c) => c.path)).toEqual(["/skill/reload"])
    expect(notices).toEqual([])
  })

  it("手动 MCP 只向面板目录强制重连一次，不更新全局配置", async () => {
    const dir = "/projects/second"
    const { provider, state, calls, sent, view } = fixture(dir)
    const same = view(dir)
    const other = view("/projects/third")
    state.panel = { active: true }
    same.state.isWebviewReady = other.state.isWebviewReady = true
    const shown = Promise.withResolvers<void>()
    same.provider.postMessage = (msg) => {
      if ((msg as Message).type === "mcpStatusLoaded") shown.resolve()
    }
    const execute = commands(provider, "/projects/third")
    expect(await execute("testagent.new.reloadMcp")).toEqual({ success: true })
    await shown.promise
    expect(calls.filter((c) => c.method !== "GET")).toEqual([{ method: "POST", path: "/mcp/reload", dir }])
    expect(calls.every((c) => c.dir === dir)).toBe(true)
    expect(sent.map((m) => m.type).sort()).toEqual(["commandsLoaded", "configLoaded", "mcpStatusLoaded"])
    expect(other.sent).toBeEmpty()
  })

  it("新面板还没收到状态事件时也尊重目标目录中等待重试的会话", async () => {
    const dir = "/worktree"
    const { provider, calls } = fixture(dir, (c) =>
      c.path === "/session/status"
        ? Response.json({ other: { type: "retry", attempt: 1, message: "等待", next: 100 } })
        : undefined,
    )
    expect((await provider.reload("mcp")).success).toBe(false)
    expect(calls).toEqual([{ method: "GET", path: "/session/status", dir }])
    expect(notices).toBeEmpty()
  })

  it("配置及插件状态事件过滤其他目录，匹配时只发同目录的读取请求", async () => {
    const dir = "/projects/second"
    const { state, calls, sent } = fixture(dir)
    state.sessionStatusMap.set("s", "retry")
    const plugin = (directory: string) => ({
      type: "global.config.updated",
      properties: { directory, reason: "plugin-status" },
    })
    await state.handleEvent(updated("/repo"))
    await state.handleEvent(plugin("/repo"))
    if (process.platform !== "win32") await state.handleEvent(updated(dir.toUpperCase()))
    expect(calls).toBeEmpty()

    await state.handleEvent(updated(dir))
    expect(calls.map((c) => c.path).sort()).toEqual([
      "/agent",
      "/command",
      "/config",
      "/mcp",
      "/provider",
      "/provider/auth",
      "/skill",
    ])
    expect(calls.every((c) => c.dir === dir && c.method === "GET")).toBe(true)
    expect(sent.some((m) => m.type === "configUpdated")).toBe(false)
    calls.length = 0
    await state.handleEvent(plugin(dir))
    expect(calls.some((c) => c.path === "/config")).toBe(true)
    expect(calls.some((c) => c.path === "/provider")).toBe(true)
    expect(calls.every((c) => c.dir === dir && c.method === "GET")).toBe(true)
    expect(notices).toBeEmpty()
  })

  it("自动重载完成仅在匹配目录提示一次，其他面板和重复投递不再弹窗", async () => {
    const dir = "/projects/second"
    const { state, view, calls } = fixture(dir)
    const same = view(dir)
    const other = view("/projects/other")
    const event = {
      id: "evt-auto-first",
      type: "global.config.updated",
      properties: { directory: dir, reason: "hot-reload-complete" },
    }
    await other.state.handleEvent(event)
    expect(notices).toBeEmpty()
    await state.handleEvent(event)
    await same.state.handleEvent({ ...event })
    const message = `TestAgent 配置已自动重载：${dir}`
    expect(notices).toEqual([message])
    await same.state.handleEvent({ ...event, id: "evt-auto-next" })
    expect(notices).toEqual([message, message])
    expect(calls).toBeEmpty()
  })

  it("通过符号链接打开的面板接受服务端真实路径的事件", async () => {
    const root = await mkdtemp(join(tmpdir(), "kilo-link-"))
    roots.push(root)
    const dir = join(root, "project")
    const link = join(root, "alias")
    await mkdir(dir)
    await symlink(dir, link, "junction")
    const { state, calls } = fixture(link)
    await state.handleEvent(updated(await realpath(dir)))
    expect(calls.length).toBeGreaterThan(0)
    expect(calls.every((c) => c.dir === link)).toBe(true)
  })

  it("目录切换时，进行中的手动命令仍读原目录且不覆盖新目录的界面", async () => {
    const dir = "/before"
    const started = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<Response>()
    const { provider, calls, sent } = fixture(dir, (c) => {
      if (c.path !== "/skill/reload") return
      started.resolve()
      return finish.promise
    })
    const reload = provider.reload("skills")
    await started.promise
    provider.setProjectDirectory("/after")
    finish.resolve(Response.json({ success: true }))
    expect((await reload).success).toBe(true)
    expect(
      calls
        .slice(1)
        .map((c) => `${c.method} ${c.path}`)
        .sort(),
    ).toEqual(["GET /command", "GET /skill"])
    expect(calls.every((c) => c.dir === dir)).toBe(true)
    expect(sent.map((m) => m.type)).toEqual(["workspaceDirectoryChanged"])
  })

  it("设置面板删除受管技能或插件后不销毁任何实例", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kilo-remove-"))
    roots.push(dir)
    const skill = join(dir, ".testagent", "skills", "sample")
    const plugins = join(dir, ".testagent", "plugins")
    await mkdir(skill, { recursive: true })
    await mkdir(plugins)
    const file = join(skill, "SKILL.md")
    const plugin = join(plugins, "sample.ts")
    await writeFile(file, "sample")
    await writeFile(plugin, "export default {}")
    const { state, calls } = fixture(dir)
    state.sessionStatusMap.set("s", "retry")
    expect(await state.removeSkill(file)).toBe(true)
    expect(await state.removePlugin(plugin)).toBe(true)
    expect(await Bun.file(file).exists()).toBe(false)
    expect(await Bun.file(plugin).exists()).toBe(false)
    expect(calls).toBeEmpty()
  })

  it("全局 MCP 保存等待 PATCH，随后只读取；事件不能提前确认保存", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kilo-global-"))
    roots.push(dir)
    const started = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<Response>()
    const { state, calls, sent } = fixture(dir, (c) => {
      if (c.method !== "PATCH") return
      started.resolve()
      return finish.promise
    })
    const save = state.handleUpdateConfig({ mcp: { sample: { enabled: false } } })
    await started.promise
    expect(calls.map((c) => c.path)).toEqual(["/global/config"])
    await state.handleEvent(updated(dir))
    expect(sent.some((m) => m.type === "configUpdated")).toBe(false)
    finish.resolve(Response.json({}))
    await save
    expect(calls.filter((c) => c.method !== "GET").map((c) => [c.method, c.path])).toEqual([
      ["PATCH", "/global/config"],
    ])
    expect(calls.filter((c) => c.method === "GET").every((c) => c.dir === dir)).toBe(true)
    expect(sent.filter((m) => m.type === "configUpdated")).toHaveLength(1)
  })

  it("项目写盘立即确认保存，连接状态仅由对应目录的监听事件刷新", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kilo-project-"))
    roots.push(dir)
    await mkdir(join(dir, ".testagent"))
    const file = join(dir, ".testagent", "testagent.json")
    const base = { mcp: { sample: { type: "local", command: ["sample"], enabled: true } }, model: "custom/model" }
    await writeFile(file, JSON.stringify(base))
    const { state, calls, sent } = fixture(dir, async (c) => {
      if (c.path === "/config") return Response.json(JSON.parse(await readFile(file, "utf8")))
    })
    state.cachedConfigMessage = { type: "configLoaded", config: base }
    await state.handleUpdateConfig({ mcp: { sample: { enabled: false } } })
    const saved = JSON.parse(await readFile(file, "utf8"))
    expect(saved.mcp.sample.enabled).toBe(false)
    expect(saved.model).toBe(base.model)
    expect(sent).toEqual([{ type: "configUpdated", config: saved }])
    expect(calls).toBeEmpty()
    await state.handleEvent(updated(dir))
    expect(sent).toContainEqual({ type: "mcpStatusLoaded", status: {} })
    expect(calls.every((c) => c.method === "GET" && c.dir === dir)).toBe(true)
  })

  it("保存嵌套工作树的根配置时，不会误写父仓库或全局配置", async () => {
    const root = await mkdtemp(join(tmpdir(), "kilo-tree-"))
    roots.push(root)
    const dir = join(root, "worktrees", "test")
    await mkdir(dir, { recursive: true })
    await mkdir(join(root, ".testagent"))
    await writeFile(join(dir, ".git"), "gitdir: other")
    const parent = join(root, ".testagent", "testagent.json")
    const file = join(dir, "testagent.json")
    const src = JSON.stringify({ mcp: { sample: { enabled: true } } })
    await writeFile(parent, src)
    await writeFile(file, src)
    const { state, calls } = fixture(dir)
    state.cachedConfigMessage = { type: "configLoaded", config: JSON.parse(src) }
    await state.handleUpdateConfig({ mcp: { sample: { enabled: false } } })
    expect(JSON.parse(await readFile(file, "utf8")).mcp.sample.enabled).toBe(false)
    expect(await readFile(parent, "utf8")).toBe(src)
    expect(calls).toBeEmpty()
  })

  it("全局保存失败只报告失败，不确认保存也不发强制重载", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kilo-fail-"))
    roots.push(dir)
    const { state, calls, sent } = fixture(dir, () => Response.json({ message: "应用失败" }, { status: 500 }))
    await state.handleUpdateConfig({ mcp: { sample: { enabled: false } } })
    expect(sent).toEqual([expect.objectContaining({ type: "configUpdateFailed", message: "应用失败" })])
    expect(calls.map((c) => [c.method, c.path])).toEqual([["PATCH", "/global/config"]])
  })
})
