/**
 * AssistantMessage component
 * Renders all parts of an assistant message as a flat list — no context grouping.
 * Unlike the upstream AssistantParts, this renders each read/glob/grep/list tool
 * individually for maximum verbosity in the VS Code sidebar context.
 *
 * Active questions render inline via QuestionDock; permissions are in the bottom dock.
 */

import { Component, For, JSX, Show, createMemo, createSignal, onCleanup } from "solid-js"
import { Dynamic } from "solid-js/web"
import { Part, PART_MAPPING, ToolRegistry } from "@kilocode/kilo-ui/message-part"
import { BasicTool } from "@kilocode/kilo-ui/basic-tool"
import { Collapsible } from "@kilocode/kilo-ui/collapsible"
import { Markdown } from "@kilocode/kilo-ui/markdown"
import { Tooltip } from "@kilocode/kilo-ui/tooltip"
import type {
  AssistantMessage as SDKAssistantMessage,
  Part as SDKPart,
  Message as SDKMessage,
  ToolPart,
} from "@kilocode/sdk/v2"
import { useData } from "@kilocode/kilo-ui/context/data"
import { useSession } from "../../context/session"
import { useServer } from "../../context/server"
import { useVSCode } from "../../context/vscode"
import { useWorktreeMode } from "../../context/worktree-mode"
import { QuestionDock } from "./QuestionDock"
import { SuggestBar } from "./SuggestBar"
import { AutoAnsweredCard } from "./AutoAnsweredCard"

// Tools that the upstream message-part renderer suppresses (returns null for).
// We render these ourselves via ToolRegistry when they complete,
// so the user can see what the AI set up.
export const UPSTREAM_SUPPRESSED_TOOLS = new Set(["todowrite", "todoread"])

// testagent_change start - testflow tools bypass ToolPartDisplay entirely
// so they render without the McpTool card wrapper.
const TESTFLOW_TOOLS = new Set(["testflow-progress", "testflow-result"])

function checkTestflowLog(part: SDKPart): boolean {
  return part.type === "text" && !!(part as SDKPart & { testflow?: boolean }).testflow
}

function isRenderable(part: SDKPart): boolean {
  if (part.type === "tool") {
    const tool = (part as SDKPart & { tool: string }).tool
    const state = (part as SDKPart & { state: { status: string } }).state
    if (UPSTREAM_SUPPRESSED_TOOLS.has(tool)) {
      // Show todo parts only when completed (permissions are now in the dock)
      return state.status === "completed"
    }
    // Always render question tool parts — active ones get the inline QuestionDock
    return true
  }
  if (part.type === "text") return !!(part as SDKPart & { text: string }).text?.trim()
  if (part.type === "reasoning") return !!(part as SDKPart & { text: string }).text?.trim()
  return !!PART_MAPPING[part.type]
}
function matchToolRequest<T extends { tool?: { callID: string; messageID: string } }>(
  part: SDKPart,
  name: string,
  requests: T[],
): T | undefined {
  if (part.type !== "tool") return undefined
  const tp = part as unknown as ToolPart
  if (tp.tool !== name) return undefined
  return requests.find((r) => r.tool?.callID === tp.callID && r.tool?.messageID === tp.messageID)
}

interface AssistantMessageProps {
  message: SDKAssistantMessage
  readonly?: boolean
  showAssistantCopyPartID?: string | null
  userMessageID?: string
}

function TodoToolCard(props: { part: ToolPart }) {
  const render = ToolRegistry.render(props.part.tool)
  const state = props.part.state as any
  return (
    <Show when={render}>
      {(renderFn) => (
        <Dynamic
          component={renderFn()}
          input={state?.input ?? {}}
          metadata={state?.metadata ?? {}}
          tool={props.part.tool}
          output={state?.output}
          status={state?.status}
          defaultOpen
          reveal={false}
        />
      )}
    </Show>
  )
}

// testagent_change start - inline testflow tool renderers (bypasses ToolPartDisplay + ToolRegistry)
function TestflowToolCard(props: { part: ToolPart }) {
  const state = props.part.state as any
  const input = () => (state?.input ?? {}) as Record<string, any>
  const status = () => state?.status as string | undefined

  // testflow-result
  if (props.part.tool === "testflow-result") {
    const payload = input() as TestflowResultInput
    // validate / error / 沙箱拦截走独立状态卡，其余 kind 仍用通用结果卡
    if (payload.kind === "validate") return <TestflowValidateCard input={payload} />
    if (payload.kind === "error") return <TestflowErrorCard input={payload} />
    if (payload.kind === "sandbox-blocked") return <TestflowSandboxBlockedCard input={payload} />
    return <TestflowResultCard input={payload} output={String(state?.output ?? "")} />
  }

  // testflow-progress
  if (props.part.tool === "testflow-progress") {
    const progInput = () => input() as {
      taskName: string
      stages: {
        stage_id: string
        stage_name: string
        status: string
        execute_end_time: string | null
        status_icon: string
        status_text: string
      }[]
      completedCount: number
      totalCount: number
      percent: number
      nextHint: string
      exceptionHint: string | null
    }

    const statusIcon = (s: string) => {
      if (s === "completed") return "✓"
      if (s === "executing" || s === "awaiting_access") return "›"
      if (s === "skipped") return "⏭"
      if (s === "exception") return "✗"
      return "○"
    }

    const statusText = (s: string) => {
      if (s === "completed") return "完成"
      if (s === "executing" || s === "awaiting_access") return "进行中"
      if (s === "skipped") return "跳过"
      if (s === "exception") return "异常"
      return "待开始"
    }

    const fmtTime = (iso: string | null) => {
      if (!iso) return null
      const d = new Date(iso)
      const mm = (d.getMonth() + 1).toString().padStart(2, "0")
      const dd = d.getDate().toString().padStart(2, "0")
      const hh = d.getHours().toString().padStart(2, "0")
      const mi = d.getMinutes().toString().padStart(2, "0")
      return `${mm}-${dd} ${hh}:${mi}`
    }

    return (
      <div class="testflow-progress">
        <div class="testflow-progress-title">任务清单 [{progInput().taskName}]</div>
        <div class="testflow-progress-separator">━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━</div>
        <For each={progInput().stages}>
          {(stage) => (
            <div class="testflow-progress-stage">
              <span class="testflow-progress-icon">{statusIcon(stage.status)}</span>
              <span class="testflow-progress-id">{stage.stage_id}</span>
              <span class="testflow-progress-name">{stage.stage_name}</span>
              <span class="testflow-progress-status">{statusText(stage.status)}</span>
              <Show when={stage.execute_end_time}>
                <span class="testflow-progress-time">{fmtTime(stage.execute_end_time)}</span>
              </Show>
            </div>
          )}
        </For>
        <div class="testflow-progress-separator">━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━</div>
        <div class="testflow-progress-footer">
          <div class="testflow-progress-progress">
            进度: {progInput().completedCount}/{progInput().totalCount} ({progInput().percent}%)
          </div>
          <Show when={progInput().exceptionHint}>
            <div class="testflow-progress-exception">{progInput().exceptionHint}</div>
          </Show>
          <Show when={progInput().nextHint}>
            <div class="testflow-progress-next">
              <span>下一步：</span>
              <span class="testflow-progress-hint">{progInput().nextHint}</span>
            </div>
          </Show>
        </div>
      </div>
    )
  }

  return null
}

// ---------------------------------------------------------------------------
// testflow-result
// 一锤子命令（init/new/list/switch/validate/config-update）结果卡片
// config-update 的 report 字段来自 printChangeReport 的树形报告输出
// ---------------------------------------------------------------------------

type TestflowResultInput = {
  kind: "init" | "new" | "list" | "switch" | "validate" | "config-update" | "branch" | "stages" | "sandbox-blocked" | "error" | "help"
  [k: string]: unknown
}

function buildResultMarkdown(kind: string, payload: Record<string, unknown>): string {
  if (kind === "init") {
    const baseDir = String(payload.baseDir ?? "")
    const nextStep = String(payload.nextStep ?? "")
    const created = Array.isArray(payload.createdDirs) ? (payload.createdDirs as string[]) : []
    const tree = created.length
      ? created.map((line) => `  ${line}`).join("\n")
      : "  (无)"
    return [
      `📂 **基目录** \`${baseDir}\``,
      "",
      "**目录结构**",
      "```",
      tree,
      "```",
      "",
      `**下一步**: \`${nextStep}\``,
    ].join("\n")
  }
  if (kind === "new") {
    const taskName = String(payload.taskName ?? "")
    const taskDir = String(payload.taskDir ?? "")
    const created = Number(payload.created ?? 0)
    const existed = Number(payload.existed ?? 0)
    return [
      `📁 **任务** \`${taskName}\``,
      "",
      `**目录**: \`${taskDir}\``,
      "",
      `**新建**: ${created} 项 · **已存在跳过**: ${existed} 项`,
    ].join("\n")
  }
  if (kind === "list") {
    const tasks = Array.isArray(payload.tasks) ? (payload.tasks as Array<{ sdtTaskId: string; taskId: string | null }>) : []
    if (tasks.length === 0) return "_当前没有任务_"
    const lines = tasks.map((t, i) => {
      const id = t.taskId ? ` _(TMS: ${t.taskId})_` : ""
      return `${i + 1}. \`${t.sdtTaskId}\`${id}`
    })
    return `共 **${tasks.length}** 个任务：\n\n${lines.join("\n")}`
  }
  if (kind === "switch") {
    return `当前默认任务已切换为 \`${String(payload.current ?? "")}\``
  }
  if (kind === "config-update") {
    const report = String(payload.report ?? "")
    if (report.trim()) return report
    // 没有树形报告时的兜底
    const changed = Boolean(payload.changed)
    if (!changed) return "所有配置已是最新，无需更新。"
    const dirsCreated = Number(payload.dirsCreated ?? 0)
    const filesUpdated = Number(payload.filesUpdated ?? 0)
    const parts: string[] = []
    if (dirsCreated > 0) parts.push(`📁 新增目录: ${dirsCreated} 个`)
    if (filesUpdated > 0) parts.push(`📄 更新文件: ${filesUpdated} 个`)
    return parts.join("\n")
  }
  if (kind === "branch") {
    return renderBranchResult(payload)
  }
  if (kind === "help") {
    return `${String(payload.text ?? "")}`
  }
  // error 由 TestflowErrorCard 渲染，其余未覆盖的 kind 不产出正文
  return ""
}

// branch 命令族的 result 渲染（list 为各 branch 的阶段概览，其余为新绑定回执）
type BranchStageSummary = {
  stage_id: string
  stage_status: string
  execute_start_time: string | null
  execute_end_time: string | null
  execute_command: string | null
}

type BranchSummary = {
  branch: string
  created_at: string
  current_stage: string | null
  process_status: string
  stages: BranchStageSummary[]
}

function renderBranchList(taskName: string, branches: BranchSummary[]): string {
  if (branches.length === 0) {
    return `任务 \`${taskName}\` 还没有 branch（任务可能尚未登记到项目库）`
  }
  // 裁掉年份（`MM-DD HH:mm:ss`），完整时刻保留在 JSON 输出里
  const clock = (s: string | null) => (s ? s.slice(5) : "")
  // 超长文本截断到 max 字符并加省略号
  const fit = (s: string | null | undefined, max = 500) =>
    s ? (s.length > max ? `${s.slice(0, max)}…` : s) : ""
  const stageLine = (s: BranchStageSummary): string => {
    const span =
      s.execute_start_time && s.execute_end_time
        ? ` · ${clock(s.execute_start_time)} → ${clock(s.execute_end_time)}`
        : s.execute_start_time
          ? ` · ${clock(s.execute_start_time)} 起`
          : " · 未执行"
    const cmd = s.execute_command ? ` · 命令 \`${fit(s.execute_command)}\`` : ""
    return ` \`${s.stage_id}\` · \`${s.stage_status}\`${span}${cmd}`
  }
  const blocks = branches.map((b) => {
    const current = b.current_stage ? `\`${b.current_stage}\`` : "——"
    const stages = b.stages.length
      ? b.stages.map(stageLine).join("\n")
      : " _暂无阶段记录_"
    return `**${b.branch}** · 状态 \`${b.process_status}\` · 当前阶段 ${current}\n${stages}`
  })
  return `任务 \`${taskName}\` 共 **${branches.length}** 个 branch\n${blocks.join("\n\n")}`
}

function renderBranchResult(payload: Record<string, unknown>): string {
  const taskName = String(payload.taskName ?? "")
  const action = String(payload.action ?? "")
  if (action === "list") {
    const branches = Array.isArray(payload.branches) ? (payload.branches as BranchSummary[]) : []
    return renderBranchList(taskName, branches)
  }
  const branch = String(payload.branch ?? "")
  if (action === "fork") {
    const source = String(payload.source ?? "")
    return `任务 \`${taskName}\` 的 branch \`${source}\` 已复制为 \`${branch}\``
  }
  if (action === "new") {
    return `任务 \`${taskName}\` 已新建 branch \`${branch}\``
  }
  return `任务 \`${taskName}\` 已切换到 branch \`${branch}\``
}

// 状态卡外壳：模板里「校验流程配置 / 命令执行失败」共用同一排版
//（胶囊 + 标题 + 说明 + 正文），失败时整卡换语义红色。
const TestflowStatusCard: Component<{
  ok: boolean
  badge: string
  title: string
  defaultOpen?: boolean
  children: JSX.Element
}> = (props) => {
  const [open, setOpen] = createSignal(props.defaultOpen ?? true)

  return (
    <Collapsible open={open()} onOpenChange={setOpen}>
      <article class="testflow-status-card" classList={{ "testflow-status-card--danger": !props.ok }}>
        <Collapsible.Trigger class="testflow-status-card__header" title="展开/收起">
          <span class="testflow-status-card__badge">{props.badge}</span>
          <span class="testflow-status-card__name">{props.title}</span>
          <span class="testflow-status-card__meta">该命令操作不涉及上下文对话</span>
          <Collapsible.Arrow class="testflow-status-card__toggle" />
        </Collapsible.Trigger>
        <Collapsible.Content>
          <div class="testflow-status-card__body">{props.children}</div>
        </Collapsible.Content>
      </article>
    </Collapsible>
  )
}

// 框架日志卡：直接复用校验卡的排版（头部一行 + 正文一行），不折叠，只替换文案与语义色；
// 行首的 "!" / "ℹ" 等标记已在 bridge 侧剥掉
const TestflowLogCard: Component<{ text: string }> = (props) => (
  <article class="testflow-status-card testflow-status-card--warn">
    <header class="testflow-status-card__header">
      <span class="testflow-status-card__badge">○ 运行中</span>
      <span class="testflow-status-card__name">[SDT]执行日志</span>
      <span class="testflow-status-card__meta">该文本来自于阶段执行日志</span>
    </header>
    <div class="testflow-status-card__body">
      <div class="testflow-status-card__summary testflow-log">{props.text}</div>
    </div>
  </article>
)

const TestflowValidateCard: Component<{ input: TestflowResultInput }> = (props) => {
  const passed = () => props.input.passed === true
  const config = () => String(props.input.configFile ?? "")
  const errors = () => (Array.isArray(props.input.errors) ? (props.input.errors as string[]) : [])

  return (
    <TestflowStatusCard
      ok={passed()}
      badge={passed() ? "✓ 校验通过" : "❌校验失败"}
      title="[SDT]校验流程配置"
      defaultOpen={false}
    >
      <div class="testflow-status-card__summary">
        任务 <strong>{String(props.input.taskName ?? "")}</strong> 的流程配置校验{passed() ? "通过" : "失败"}。
      </div>
      <Show when={config() || errors().length > 0}>
        <div class="testflow-status-card__row">
          <span class="testflow-status-card__label">配置</span>
          <Show when={config()}>
            <code class="testflow-status-card__code">{config()}</code>
          </Show>
          <Show when={!passed()}>
            <div class="testflow-status-card__errors">
              <For each={errors()}>{(error) => <div class="testflow-status-card__error">{error}</div>}</For>
            </div>
          </Show>
        </div>
      </Show>
    </TestflowStatusCard>
  )
}

// 命令执行失败卡：失败信息不再是大段原始 stderr——validate 只给文档指引
//（具体出错内容在上方 validate 卡的配置行里）；run 系命令的门禁详情保留多段换行，
// 其余一锤子命令压成一段单行文案。
const TestflowErrorCard: Component<{ input: TestflowResultInput }> = (props) => {
  const command = () => String(props.input.command ?? "命令")
  // run / yolo-run / next / continue 的失败详情是「阶段 → 规则 → 文件」多段结构
  const multiline = () => ["run", "yolo-run", "next", "continue"].includes(command())
  const detail = () => {
    if (command() === "validate") return "流程配置文件不符合要求，具体格式参考SDT框架用户文档"
    const raw = String(props.input.error ?? "").replace(/`/g, "'").trim()
    return multiline() ? raw : raw.replace(/\s+/g, " ")
  }

  return (
    <TestflowStatusCard ok={false} badge="✕ 执行失败" title="[SDT]命令执行失败">
      <div class="testflow-status-card__summary">
        命令 <strong>{command()}</strong> 执行失败
      </div>
      <Show when={detail()}>
        <div class="testflow-status-card__row">
          <span class="testflow-status-card__label">失败信息</span>
          <span class="testflow-status-card__text">{detail()}</span>
        </div>
      </Show>
    </TestflowStatusCard>
  )
}

// 无人值守沙箱拦截卡：与命令执行失败同壳同语义红，但语义是「策略性拦截」——
// badge 用 🛡 区分，正文给原因与建议（新卡片体系的状态卡排版，无新增 CSS）
const TestflowSandboxBlockedCard: Component<{ input: TestflowResultInput }> = (props) => {
  const command = () => String(props.input.command ?? "命令")

  return (
    <TestflowStatusCard ok={false} badge="🛡 已拦截" title="[SDT]无人值守已拦截">
      <div class="testflow-status-card__summary">
        命令 <strong>{command()}</strong> 未执行：当前环境不是沙箱。
      </div>
      <div class="testflow-status-card__row">
        <span class="testflow-status-card__label">原因</span>
        <span class="testflow-status-card__text">无人值守会授予全部操作权限自动执行，仅在沙箱（TESTAGENT_CLOUD_MODE=1）内开放</span>
      </div>
      <div class="testflow-status-card__row">
        <span class="testflow-status-card__label">建议</span>
        <span class="testflow-status-card__text">使用 /sdt-run 有值守执行；沙箱内可继续使用 /sdt-yolo-run</span>
      </div>
    </TestflowStatusCard>
  )
}

const TestflowResultCard: Component<{ input: TestflowResultInput; output: string }> = (props) => {
  const kind = () => props.input.kind
  const title = () => (() => {
    switch (kind()) {
      case "init": return "初始化 SDT 框架"
      case "new": return "创建测试任务"
      case "list": return "任务列表"
      case "switch": return "切换默认任务"
      case "branch": return "执行分支"
      case "stages": return "阶段列表"
      case "config-update": return "更新项目配置"
      case "help": return "命令帮助"
      default: return "命令结果"
    }
  })()
  const body = () => buildResultMarkdown(kind(), props.input as Record<string, unknown>)

  return (
    <BasicTool
      icon="mcp"
      status="completed"
      defaultOpen={true}
      trigger={{
        title: title(),
        titleClass: "testflow-result-title testflow-result-success",
        subtitle: "该命令操作不涉及上下文对话",
        subtitleClass: "testflow-result-subtitle",
      }}
    >
      <div data-component="tool-output" data-scrollable class="testflow-result-body">
        <Markdown text={body()} />
      </div>
    </BasicTool>
  )
}

// testagent_change end

export const AssistantMessage: Component<AssistantMessageProps> = (props) => {
  const data = useData()
  const session = useSession()
  const server = useServer()
  const vscode = useVSCode()
  const worktreeMode = useWorktreeMode()
  const [liked, setLiked] = createSignal(false)
  const [loaded, setLoaded] = createSignal(false)
  const [pending, setPending] = createSignal(false)
  const [err, setErr] = createSignal<string>()

  const unsubscribe = vscode.onMessage((message) => {
    if (message.type !== "messageLikeState" && message.type !== "messageLikeResult") return
    if (message.messageID !== props.message.id) return
    if (message.type === "messageLikeState") {
      setLiked(message.liked)
      setLoaded(true)
      return
    }
    setPending(false)
    setLiked(message.liked)
    setLoaded(true)
    setErr(message.error)
  })
  onCleanup(unsubscribe)
  vscode.postMessage({ type: "requestMessageLikeState", messageID: props.message.id })

  const toggle = () => {
    const userId = server.userId()
    if (!userId || !loaded() || pending()) return
    const next = !liked()
    setPending(true)
    setErr(undefined)
    vscode.postMessage({
      type: "toggleMessageLike",
      userId,
      messageID: props.message.id,
      userMessageID: props.userMessageID ?? "",
      sessionID: props.message.sessionID,
      liked: next,
    })
  }

  const assistantActions = () => (
    <Show when={props.message.time?.completed && !props.readonly && !worktreeMode}>
      <Tooltip value={err() ?? (liked() ? "取消点赞" : "点赞")} placement="right" gutter={4}>
        <button
          data-component="icon-button"
          data-icon="assistant-like"
          data-size="normal"
          data-variant="ghost"
          data-slot="assistant-like"
          data-liked={liked() ? "" : undefined}
          disabled={!server.userId() || !loaded() || pending()}
          aria-label={liked() ? "取消点赞" : "点赞"}
          aria-pressed={liked()}
          onClick={toggle}
        >
          <svg data-slot="icon-svg" viewBox="0 0 24 24" aria-hidden="true">
            <path
              d="M7.5 10.5H4.75A1.75 1.75 0 0 0 3 12.25v6A1.75 1.75 0 0 0 4.75 20h2.5m.25-9.5 4.1-7.1a1.5 1.5 0 0 1 2.8.8v4.3h4.1a2 2 0 0 1 1.95 2.45l-1.6 7A2.5 2.5 0 0 1 16.4 20H7.5V10.5Zm0 0V20"
              fill={liked() ? "currentColor" : "none"}
              stroke="currentColor"
              stroke-width="1.6"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </button>
      </Tooltip>
    </Show>
  )

  const parts = createMemo(() => {
    const stored = data.store.part?.[props.message.id]
    if (!stored) return []
    return (stored as SDKPart[]).filter((part) => isRenderable(part))
  })

  return (
    <>
      <For each={parts()}>
        {(part) => {
          // testagent_change start - testflow tools bypass ToolPartDisplay entirely
          const isTestflow =
            part.type === "tool" && TESTFLOW_TOOLS.has((part as SDKPart & { tool: string }).tool)
          const isTestflowLog = checkTestflowLog(part)
          // testagent_change end

          // Upstream PART_MAPPING["tool"] returns null for todowrite/todoread,
          // so we detect them here and render via ToolRegistry directly.
          const isUpstreamSuppressed =
            part.type === "tool" && UPSTREAM_SUPPRESSED_TOOLS.has((part as SDKPart & { tool: string }).tool)

          // Active question tool parts render the interactive QuestionDock inline
          // testagent_change start - archived tool calls are history, not live question/suggestion prompts
          const activeQuestion = createMemo(() =>
            props.readonly ? undefined : matchToolRequest(part, "question", session.questions()),
          )

          // 自动应答的 question part（无人值守）：框架已代答，渲染只读卡片。
          // 判定靠 metadata.autoAnswered === true —— 交互模式工具不返回该标记，分支不命中。
          // 有意不受 readonly 限制（归档回看时仍要能看到「当时框架答了什么」）。
          const autoAnswered = createMemo(() => {
            const state = (part as unknown as ToolPart).state as { metadata?: Record<string, unknown> } | undefined
            if (state?.metadata?.autoAnswered !== true) return undefined
            return part as unknown as ToolPart
          })

          // Active suggestion tool parts render the interactive SuggestBar inline
          const activeSuggestion = createMemo(() =>
            props.readonly ? undefined : matchToolRequest(part, "suggest", session.suggestions()),
          )
          // testagent_change end

          // testagent_change: shell timeout renders the tool part with a yellow warning variant
          const isTimedOut = createMemo(() => {
            const state = (part as unknown as ToolPart).state
            return state?.status === "completed" && state?.metadata?.timeout === true
          })

          return (
            <Show when={isTestflow || isTestflowLog || isUpstreamSuppressed || autoAnswered() || activeQuestion() || activeSuggestion() || PART_MAPPING[part.type]}>
              {/* testagent_change start - testflow tools render outside tool-part-wrapper */}
              <Show when={isTestflowLog} fallback={
                <Show when={isTestflow} fallback={
                  <Show
                    when={autoAnswered()}
                    fallback={
                      <Show
                        when={activeQuestion()}
                        fallback={
                      <div
                        data-component="tool-part-wrapper"
                        data-part-type={part.type}
                        data-tool={part.type === "tool" ? (part as unknown as ToolPart).tool : undefined}
                        data-running={
                          part.type === "tool" &&
                          ["pending", "running"].includes(
                            (part as unknown as ToolPart).state?.status ?? "",
                          )
                            ? "true"
                            : undefined
                        }
                        data-variant={
                          (part as unknown as ToolPart).state?.status === "error"
                            ? "error"
                            : isTimedOut()
                              ? "timeout"
                              : undefined
                        }
                      >
                        <Show
                          when={activeSuggestion()}
                          fallback={
                            <Show
                              when={isUpstreamSuppressed}
                              fallback={
                                <Part
                                  part={part}
                                  message={props.message as SDKMessage}
                                  showAssistantCopyPartID={props.showAssistantCopyPartID}
                                  assistantActions={assistantActions()}
                                  animate={
                                    part.type === "tool" &&
                                    ((part as unknown as ToolPart).state?.status === "pending" ||
                                      (part as unknown as ToolPart).state?.status === "running")
                                  }
                                />
                              }
                            >
                              <TodoToolCard part={part as unknown as ToolPart} />
                            </Show>
                          }
                        >
                          {(req) => <SuggestBar request={req()} />}
                        </Show>
                      </div>
                    }
                  >
                    {(req) => <QuestionDock request={req()} />}
                  </Show>
                }>
                  <AutoAnsweredCard part={part as unknown as ToolPart} />
                </Show>
              }>
                <TestflowToolCard part={part as unknown as ToolPart} />
              </Show>
            }>
                <TestflowLogCard text={(part as SDKPart & { text: string }).text} />
            </Show>
              {/* testagent_change end */}
            </Show>
          )
        }}
      </For>
    </>
  )
}
