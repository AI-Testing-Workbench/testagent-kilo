/**
 * AssistantMessage component
 * Renders all parts of an assistant message as a flat list — no context grouping.
 * Unlike the upstream AssistantParts, this renders each read/glob/grep/list tool
 * individually for maximum verbosity in the VS Code sidebar context.
 *
 * Active questions render inline via QuestionDock; permissions are in the bottom dock.
 */

import { Component, For, Show, createMemo, createSignal, onCleanup } from "solid-js"
import { Dynamic } from "solid-js/web"
import { Part, PART_MAPPING, ToolRegistry } from "@kilocode/kilo-ui/message-part"
import { BasicTool } from "@kilocode/kilo-ui/basic-tool"
import { Markdown } from "@kilocode/kilo-ui/markdown"
import { Tooltip } from "@kilocode/kilo-ui/tooltip"
import type {
  AssistantMessage as SDKAssistantMessage,
  Part as SDKPart,
  Message as SDKMessage,
  ToolPart,
} from "@kilocode/sdk/v2"
import { useData } from "@kilocode/kilo-ui/context/data"
import { useDialog } from "@kilocode/kilo-ui/context/dialog"
import { useSession } from "../../context/session"
import { useLanguage } from "../../context/language"
import { useConfig } from "../../context/config"
import { useServer } from "../../context/server"
import { useVSCode } from "../../context/vscode"
import { useWorktreeMode } from "../../context/worktree-mode"
import { QuestionDock } from "./QuestionDock"
import { SuggestBar } from "./SuggestBar"
import { ReplayRunDialog } from "./ReplayRunDialog"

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

type Step = {
  id: string
  snapshot?: string
  replay: boolean
  parts: SDKPart[]
}

function groupSteps(all: SDKPart[] | undefined): Step[] {
  if (!all?.length) return []
  return all.reduce<Step[]>((out, part) => {
    const last = out[out.length - 1]
    if (part.type === "step-start") {
      const rec = part as SDKPart & { snapshot?: string }
      out.push({ id: part.id, snapshot: rec.snapshot, replay: false, parts: [] })
      return out
    }
    if (part.type === "step-finish") {
      if (last) last.replay = true
      return out
    }
    if (!isRenderable(part)) return out
    if (!last) {
      out.push({ id: part.id, replay: false, parts: [part] })
      return out
    }
    last.parts.push(part)
    return out
  }, [])
}

function promptOf(parts: SDKPart[] | undefined) {
  if (!parts?.length) return ""
  return parts
    .flatMap((part) => {
      if (part.type !== "text") return []
      const rec = part as SDKPart & { text?: string; synthetic?: boolean; ignored?: boolean }
      if (rec.synthetic || rec.ignored || !rec.text) return []
      return [rec.text]
    })
    .join("")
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
    return <TestflowResultCard input={input() as TestflowResultInput} output={String(state?.output ?? "")} />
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
  kind: "init" | "new" | "list" | "switch" | "validate" | "config-update" | "branch" | "stages" | "error" | "help"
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
  if (kind === "validate") {
    const taskName = String(payload.taskName ?? "")
    const passed = Boolean(payload.passed)
    const configFile = payload.configFile ? String(payload.configFile) : ""
    const errors = Array.isArray(payload.errors) ? (payload.errors as string[]) : []
    if (passed) {
      return [
        `任务 \`${taskName}\` 的流程配置校验通过。`,
        configFile ? `\n**配置**: \`${configFile}\`` : "",
      ].join("")
    }
    return [
      `任务 \`${taskName}\` 的流程配置校验失败：`,
      "",
      errors.map((e) => `- ${e}`).join("\n"),
    ].join("\n")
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
  // kind === "error"
  return `❌ **${String(payload.command ?? "命令")} 执行失败**\n\n\`\`\`\n${String(payload.error ?? "")}\n\`\`\``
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

function buildResultStatusClass(kind: string): string {
  if (kind === "error") return "testflow-result-error"
  if (kind === "validate") return "testflow-result-warning"
  return "testflow-result-success"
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
      case "validate": return "校验流程配置"
      case "config-update": return "更新项目配置"
      case "error": return "命令执行失败"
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
        titleClass: `testflow-result-title ${buildResultStatusClass(kind())}`,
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
  const language = useLanguage()
  const { config } = useConfig()
  const dialog = useDialog()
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

  const steps = createMemo(() => groupSteps(data.store.part?.[props.message.id] as SDKPart[] | undefined))
  const canReplay = () => !props.readonly && session.status() === "idle" && !session.revert()
  const enabled = () => config().experimental?.replay === true
  const [open, setOpen] = createSignal<string>()
  const prompt = createMemo(() =>
    promptOf(
      (data.store.part?.[props.message.parentID] ?? session.getParts(props.message.parentID)) as SDKPart[] | undefined,
    ),
  )
  const first = createMemo(() => {
    const msgs = session.messages()
    const head = msgs.find((item) => item.role === "assistant" && item.parentID === props.message.parentID)
    if (head && head.id !== props.message.id) return
    return steps()[0]?.id
  })
  const hide = (event: MouseEvent) => {
    const node = event.target
    if (node instanceof Element && node.closest(".assistant-step-replay-wrap")) return
    setOpen(undefined)
  }
  document.addEventListener("click", hide)
  onCleanup(() => document.removeEventListener("click", hide))

  return (
    <>
      <For each={steps()}>
        {(step) => (
          <div class="assistant-step">
            <Show when={step.replay && canReplay() && enabled()}>
              <div class="assistant-step-head">
                <div class="assistant-step-replay-wrap">
                  <button
                    type="button"
                    class="assistant-step-replay-btn"
                    disabled={!step.snapshot}
                    title={step.snapshot ? language.t("replay.from.hint") : language.t("replay.disabled.noSnapshot")}
                    onClick={(event) => {
                      event.stopPropagation()
                      if (!step.snapshot) return
                      setOpen((id) => (id === step.id ? undefined : step.id))
                    }}
                  >
                    {language.t("replay.from")}
                  </button>
                <Show when={open() === step.id && step.snapshot}>
                  <div class="assistant-step-replay-menu">
                    <button
                      type="button"
                      title={language.t("replay.live.hint")}
                      onClick={() => {
                        setOpen(undefined)
                        session.replayStep(props.message.id, step.id, step.snapshot, "live", "step")
                      }}
                    >
                      {language.t("replay.live")}
                    </button>
                    <button
                      type="button"
                      title={language.t("replay.loop.step.hint")}
                      onClick={() => {
                        setOpen(undefined)
                        session.replayStep(props.message.id, step.id, step.snapshot, "loop", "step")
                      }}
                    >
                      {language.t("replay.loop.step")}
                    </button>
                    <button
                      type="button"
                      title={language.t("replay.loop.rest.hint")}
                      onClick={() => {
                        setOpen(undefined)
                        session.replayStep(props.message.id, step.id, step.snapshot, "loop", "rest")
                      }}
                    >
                      {language.t("replay.loop.rest")}
                    </button>
                    <button
                      type="button"
                      class="assistant-step-replay-edit"
                      title={language.t("replay.edit.hint")}
                      onClick={() => {
                        const snap = step.snapshot
                        if (!snap) return
                        setOpen(undefined)
                        dialog.show(() => (
                          <ReplayRunDialog
                            draft={{
                              sessionID: props.message.sessionID,
                              messageID: props.message.id,
                              partID: step.id,
                              snapshot: snap,
                              head: first() === step.id,
                              prompt: prompt(),
                            }}
                            onClose={() => dialog.close()}
                          />
                        ))
                      }}
                    >
                      {language.t("replay.edit")}
                    </button>
                  </div>
                </Show>
                </div>
              </div>
            </Show>
            <For each={step.parts}>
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
            <Show when={isTestflow || isTestflowLog || isUpstreamSuppressed || activeQuestion() || activeSuggestion() || PART_MAPPING[part.type]}>
              {/* testagent_change start - testflow tools render outside tool-part-wrapper */}
              <Show when={isTestflowLog} fallback={
                <Show when={isTestflow} fallback={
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
                  <TestflowToolCard part={part as unknown as ToolPart} />
                </Show>
              }>
                <pre class="testflow-log">{(part as SDKPart & { text: string }).text}</pre>
              </Show>
              {/* testagent_change end */}
            </Show>
          )
        }}
            </For>
          </div>
        )}
      </For>
    </>
  )
}
