/**
 * TaskHeader component
 * Sticky header above the chat messages showing session title、
 * cost, context usage, and a compact button.
 * Also shows todo progress when the session has todos.
 *
 * When expanded, shows the task timeline (colored bars representing
 * session activity) and a context window progress bar.
 */

import { Component, For, Show, createMemo, createSignal, onMount, onCleanup } from "solid-js"
import { IconButton } from "@kilocode/kilo-ui/icon-button"
import { Tooltip } from "@kilocode/kilo-ui/tooltip"
import { Icon } from "@kilocode/kilo-ui/icon"
import { Checkbox } from "@kilocode/kilo-ui/checkbox"
import { InlineInput } from "@kilocode/kilo-ui/inline-input"
import { useSession } from "../../context/session"
import { collapseCostBreakdown, buildTimingSegments, fmtDuration } from "../../context/session-utils"
import { useLanguage } from "../../context/language"
import { useVSCode } from "../../context/vscode"
import { TaskTimeline } from "./TaskTimeline"
import { CloudLogo } from "../shared/CloudLogo"
import type { TodoItem, ExtensionMessage } from "../../types/messages"

interface TaskHeaderProps {
  readonly?: boolean
}

export const TaskHeader: Component<TaskHeaderProps> = (props) => {
  const session = useSession()
  const language = useLanguage()

  const title = createMemo(() => session.currentSession()?.title ?? language.t("command.session.new"))
  const hasMessages = createMemo(() => session.messages().length > 0)
  const busy = createMemo(() => session.status() === "busy")
  const stop = () => session.abort()

  // Skill banner dismiss state
  const [dismissed, setDismissed] = createSignal(false)

  // Title editing state
  const [editing, setEditing] = createSignal(false)
  const [draft, setDraft] = createSignal("")
  const editable = createMemo(() => {
    const id = session.currentSessionID()
    return !!id && !id.startsWith("cloud:")
  })
  const startEdit = () => {
    setDraft(title())
    setEditing(true)
  }
  const saveEdit = () => {
    setEditing(false)
    const id = session.currentSessionID()
    if (!id || id.startsWith("cloud:")) return
    const value = draft().trim()
    if (!value || value === title()) return
    session.renameSession(id, value)
  }
  const cancelEdit = () => setEditing(false)

  const fmt = (n: number) => new Intl.NumberFormat(language.locale(), { style: "currency", currency: "USD" }).format(n)

  const breakdown = () => session.costBreakdown()

  const cost = createMemo(() => {
    const total = breakdown().reduce((sum, e) => sum + e.cost, 0)
    if (total === 0) return undefined
    return fmt(total)
  })

  const costTooltip = createMemo(() => {
    const items = breakdown()
    if (items.length <= 1) return <span>{language.t("context.usage.sessionCost")}</span>
    const collapsed = collapseCostBreakdown(items, (n) =>
      language.t("context.usage.olderSessions", { count: String(n) }),
    )
    return (
      <div style={{ "text-align": "left", "white-space": "nowrap" }}>
        <For each={collapsed}>{(e) => <div>{`${e.label}: ${fmt(e.cost)}`}</div>}</For>
      </div>
    )
  })

  const tokens = createMemo(() => {
    const tk = session.familyTokens()
    if (!tk) return undefined
    const has = tk.input > 0 || tk.output > 0 || tk.cache.read > 0 || tk.cache.write > 0
    if (has) return tk
    return undefined
  })

  const timing = createMemo(() => session.familyTiming())

  const liveTiming = timing

  const fmtNum = (n: number): string => {
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
    if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
    return String(n)
  }

  const vscode = useVSCode()
  const [expanded, setExpanded] = createSignal(true)
  const [timingOpen, setTimingOpen] = createSignal(true)

  // Read initial value from VS Code settings
  onMount(() => vscode.postMessage({ type: "requestTimelineSetting" }))
  const handler = (e: MessageEvent<ExtensionMessage>) => {
    if (e.data.type === "timelineSettingLoaded") setExpanded(e.data.visible)
  }
  window.addEventListener("message", handler)
  onCleanup(() => window.removeEventListener("message", handler))

  const toggle = () => {
    const next = !expanded()
    setExpanded(next)
    vscode.postMessage({ type: "updateSetting", key: "showTaskTimeline", value: next })
  }

  const todos = createMemo(() => session.todos())
  const hasTodos = createMemo(() => todos().length > 0)
  const doneCount = createMemo(() => todos().filter((t: TodoItem) => t.status === "completed").length)
  const totalCount = createMemo(() => todos().length)
  const allDone = createMemo(() => doneCount() === totalCount() && totalCount() > 0)

  const todoSummary = createMemo(() => {
    const done = doneCount()
    const total = totalCount()
    if (total === 0) return ""
    if (done === total) return language.t("task.todos.allDone", { count: String(total) })
    return language.t("task.todos.progress", { done: String(done), total: String(total) })
  })

  const [todosOpen, setTodosOpen] = createSignal(false)
  const [copied, setCopied] = createSignal(false)
  const [timingCopied, setTimingCopied] = createSignal(false)

  const copySid = (sid: string) => {
    navigator.clipboard.writeText(sid)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  return (
    <Show when={hasMessages()}>
      <div data-component="task-header">
        <div data-slot="task-header-title" title={title()}>
          <CloudLogo cloudId="th-cm" class="testagent-avatar-inline" blink="th-blink" />
          <Show when={editing()} fallback={<span class="task-header-title-text">{title()}</span>}>
            <InlineInput
              ref={(el) => requestAnimationFrame(() => el?.focus())}
              value={draft()}
              onInput={(e) => setDraft(e.currentTarget.value)}
              onKeyDown={(e) => {
                e.stopPropagation()
                if (e.key === "Enter") {
                  e.preventDefault()
                  saveEdit()
                }
                if (e.key === "Escape") {
                  e.preventDefault()
                  cancelEdit()
                }
              }}
              onBlur={saveEdit}
              class="task-header-title-input"
            />
          </Show>
          <Show when={!editing() && editable()}>
            <Tooltip value={language.t("common.rename")} placement="bottom" gutter={4}>
              <IconButton
                icon="edit"
                size="small"
                variant="ghost"
                aria-label={language.t("common.rename")}
                class="task-header-title-edit"
                onClick={startEdit}
              />
            </Tooltip>
          </Show>
        </div>

        <div data-slot="task-header-stats">
          <Show when={hasMessages() && session.currentSessionID()}>
            <Tooltip value={copied() ? "已复制" : (session.currentSessionID() ?? "")} placement="bottom">
              <button
                data-slot="task-header-sessionid"
                onClick={() => {
                  const sid = session.currentSessionID()
                  if (sid) copySid(sid)
                }}
                style={{
                  background: "none",
                  border: "none",
                  cursor: "pointer",
                  color: "var(--vscode-descriptionForeground)",
                  "font-size": "11px",
                  padding: "0 4px",
                  display: "inline-flex",
                  "align-items": "center",
                  gap: "2px",
                }}
              >
                {(session.currentSessionID() ?? "").slice(0, 20)}...
                <Icon name={copied() ? "check" : "copy"} size="small" />
              </button>
            </Tooltip>
          </Show>
          <Show when={hasMessages()}>
            <button
              data-slot="task-header-expand"
              onClick={toggle}
              aria-expanded={expanded()}
              aria-label="Toggle timeline"
            >
              <Icon name="chevron-down" size="small" style={expanded() ? { transform: "rotate(180deg)" } : undefined} />
            </button>
          </Show>
        </div>
      </div>
      {/* Expanded graph section: timeline + context bar + token breakdown */}
      <Show when={expanded() && session.messages().some((m) => m.role === "assistant")}>
        <div data-component="task-header-graph">
          <TaskTimeline />
          <Show when={tokens()}>
            {(tk) => (
              <div class="task-header-tokens">
                <span class="task-header-tokens-label" style={{ "margin-right": "10px" }}>
                  任务累计消耗tokens
                </span>
                <Show when={tk().input > 0}>
                  <Tooltip
                    value={
                      <Show when={tk().breakdown} fallback="会话全部turn累计的输入tokens">
                        {(br) => (
                          <div style={{ "text-align": "left", "white-space": "nowrap" }}>
                            <div>系统提示词: {fmtNum(br().system)}</div>
                            <div>对话历史: {fmtNum(br().messages)}</div>
                            <div>工具定义: {fmtNum(br().tools)}</div>
                            <hr
                              style={{
                                margin: "2px 0",
                                border: "none",
                                "border-top": "1px solid currentColor",
                                opacity: 0.3,
                              }}
                            />
                            <div>合计: {fmtNum(tk().input)}</div>
                          </div>
                        )}
                      </Show>
                    }
                    placement="bottom"
                  >
                    <span class="task-header-tokens-value">
                      <Icon name="arrow-up" size="small" />
                      输入:{fmtNum(tk().input)}
                    </span>
                  </Tooltip>
                </Show>
                <Show when={tk().output > 0}>
                  <Tooltip value="会话全部turn累计的输出tokens，包含：AI 的回复文本、生成的代码、工具调用（function calls）、推理过程">
                    <span class="task-header-tokens-value">
                      <Icon name="arrow-down-to-line" size="small" />
                      输出:{fmtNum(tk().output)}
                    </span>
                  </Tooltip>
                </Show>
                <Show when={tk().cache?.write && tk().cache!.write > 0}>
                  <span class="task-header-tokens-value">
                    <Icon name="arrow-up" size="small" />
                    写入缓存: {fmtNum(tk().cache!.write)}
                  </span>
                </Show>
                <Show when={tk().cache?.read && tk().cache!.read > 0}>
                  <span class="task-header-tokens-value">
                    <Icon name="arrow-down-to-line" size="small" />
                    读取缓存: {fmtNum(tk().cache!.read)}
                  </span>
                </Show>
                <span style={{ "margin-left": "4px", opacity: 0.5 }}>|</span>
                <span class="task-header-tokens-value" style={{ "font-weight": 600 }}>
                  总计:{" "}
                  {fmtNum(tk().total ?? tk().input + tk().output + (tk().cache?.read ?? 0) + (tk().cache?.write ?? 0))}
                </span>
                <Show when={liveTiming()}>
                  <button
                    data-slot="task-header-expand"
                    aria-expanded={timingOpen()}
                    aria-controls="task-header-timing"
                    title={timingOpen() ? "收起累计执行耗时统计" : "展开累计执行耗时统计"}
                    onClick={() => setTimingOpen((open) => !open)}
                  >
                    {timingOpen() ? "▲" : "▼"}
                  </button>
                </Show>
              </div>
            )}
          </Show>
          <Show when={timingOpen() ? liveTiming() : undefined}>
            {(t) => {
              const segments = () => buildTimingSegments(t())
              const pct = (v: number) => (t().total > 0 ? `(${((v / t().total) * 100).toFixed(1)}%)` : "")
              const copyTiming = () => {
                const info = t()
                const overhead = info.total - info.llm - info.tool - info.wait
                const lines = [
                  `累计耗时统计: ${fmtDuration(info.total)}`,
                  "累计各轮实际执行时间，不包含轮次间等待；重叠的父子会话时间只计一次",
                  `实际执行: ${fmtDuration(info.actual)} ${pct(info.actual)}`,
                  `工具执行: ${fmtDuration(info.tool)} ${pct(info.tool)}`,
                  `LLM 耗时: ${fmtDuration(info.llm)} ${pct(info.llm)}`,
                  "累计所有模型回复消息的模型处理时长，即模型开始生成到生成完成所用的时间",
                ]
                if (info.wait > 0) {
                  lines.push(
                    `等待用户: ${fmtDuration(info.wait)} ${pct(info.wait)}`,
                    "累计所有需要用户回答或因输入无效而暂停的等待时间，并加上权限确认的等待时长",
                  )
                  if (info.permissionWait > 0)
                    lines.push(`权限等待: ${fmtDuration(info.permissionWait)} ${pct(info.permissionWait)}`)
                  if (info.questionWait > 0)
                    lines.push(`问题等待: ${fmtDuration(info.questionWait)} ${pct(info.questionWait)}`)
                }
                if (overhead > 0) {
                  lines.push(
                    `其他开销: ${fmtDuration(overhead)} ${pct(overhead)}`,
                    "通常包含网络延迟、消息存储、session 管理等其他未单独统计的开销",
                  )
                }
                lines.push(
                  "LLM、工具和等待明细按每次执行分别累加，并行时分类之和可能高于累计耗时；本轮耗时仅统计当前一轮",
                )
                navigator.clipboard.writeText(lines.join("\n"))
                setTimingCopied(true)
                setTimeout(() => setTimingCopied(false), 2000)
              }
              return (
                <div
                  id="task-header-timing"
                  class="task-header-tokens"
                  style={{ "margin-top": "6px", "line-height": "1.4" }}
                >
                  <div style={{ display: "flex", "align-items": "center", gap: "4px", "flex-wrap": "wrap" }}>
                    <span class="task-header-tokens-label" style={{ "margin-right": "10px" }}>
                      累计执行耗时统计
                    </span>
                    <For each={segments()}>
                      {(seg, index) => {
                        const isTool = seg.key === "tool"
                        const breakdown = t().toolBreakdown
                        const toolEntries = (() => {
                          if (!isTool || !breakdown) return []
                          return Object.entries(breakdown).sort((a, b) => b[1] - a[1])
                        })()
                        return (
                          <>
                            {index() !== 0 && <span style={{ opacity: 0.4 }}>|</span>}
                            <Show
                              when={isTool && toolEntries.length > 0}
                              fallback={
                                <span style={{ color: seg.color, "font-size": "11px" }}>
                                  {seg.label}: {fmtDuration(seg.duration)}
                                </span>
                              }
                            >
                              <Tooltip
                                value={
                                  <div style={{ "text-align": "left", "white-space": "nowrap" }}>
                                    <For each={toolEntries}>
                                      {(entry) => (
                                        <div>
                                          {entry[0]}: {fmtDuration(entry[1])}
                                        </div>
                                      )}
                                    </For>
                                  </div>
                                }
                                placement="bottom"
                              >
                                <span style={{ color: seg.color, "font-size": "11px" }}>
                                  {seg.label}: {fmtDuration(seg.duration)}
                                </span>
                              </Tooltip>
                            </Show>
                          </>
                        )
                      }}
                    </For>
                    <span style={{ opacity: 0.4 }}>|</span>
                    <Tooltip
                      contentStyle={{ "max-width": "440px" }}
                      value={
                        timingCopied() ? (
                          "已复制"
                        ) : (
                          <div style={{ "text-align": "left" }}>
                            <div>累计耗时统计: {fmtDuration(t().total)}</div>
                            <div style={{ "font-size": "10px", opacity: 0.6, "margin-top": "4px" }}>
                              累计各轮实际执行时间，不包含轮次间等待；重叠的父子会话时间只计一次
                            </div>
                            <hr
                              style={{
                                margin: "2px 0",
                                border: "none",
                                "border-top": "1px solid currentColor",
                                opacity: 0.3,
                              }}
                            />

                            <div>
                              ● 实际执行: {fmtDuration(t().actual)} {pct(t().actual)}
                            </div>
                            <div>
                              ● 工具执行: {fmtDuration(t().tool)} {pct(t().tool)}
                              <div>
                                ● LLM 耗时: {fmtDuration(t().llm)} {pct(t().llm)}
                                <span style={{ "font-size": "10px", opacity: 0.6, "margin-left": "10px" }}>
                                  累计所有模型回复消息的模型处理时长，即模型开始生成到生成完成所用的时间
                                </span>
                              </div>
                            </div>
                            <Show when={t().wait > 0}>
                              <div>
                                ● 等待用户: {fmtDuration(t().wait)} {pct(t().wait)}{" "}
                                <span style={{ "font-size": "10px", opacity: 0.6, "margin-left": "10px" }}>
                                  累计所有需要用户回答或因输入无效而暂停的等待时间，并加上权限确认的等待时长
                                </span>
                              </div>
                              <Show when={t().permissionWait > 0}>
                                <div style={{ "margin-left": "12px" }}>
                                  权限等待: {fmtDuration(t().permissionWait)} {pct(t().permissionWait)}
                                </div>
                              </Show>
                              <Show when={t().questionWait > 0}>
                                <div style={{ "margin-left": "12px" }}>
                                  问题等待: {fmtDuration(t().questionWait)} {pct(t().questionWait)}
                                </div>
                              </Show>
                            </Show>
                            <Show when={t().total > t().llm + t().tool + t().wait}>
                              <div>
                                ● 其他开销: {fmtDuration(t().total - t().llm - t().tool - t().wait)}{" "}
                                {pct(t().total - t().llm - t().tool - t().wait)}
                                <span style={{ "font-size": "10px", opacity: 0.6, "margin-left": "10px" }}>
                                  通常包含网络延迟、消息存储、session 管理等其他未单独统计的开销
                                </span>
                              </div>
                            </Show>
                            <hr
                              style={{
                                margin: "4px 0",
                                border: "none",
                                "border-top": "1px solid currentColor",
                                opacity: 0.3,
                              }}
                            />
                            <div
                              style={{ "font-size": "10px", opacity: 0.6, "margin-top": "4px", "text-wrap": "wrap" }}
                            >
                              LLM、工具和等待明细按每次执行分别累加，并行时分类之和可能高于累计耗时；本轮耗时仅统计当前一轮
                            </div>
                          </div>
                        )
                      }
                      placement="bottom"
                    >
                      <button
                        class="task-header-tokens-value"
                        style={{
                          "font-weight": 600,
                          color: "inherit",
                          background: "none",
                          border: "none",
                          padding: 0,
                          cursor: "pointer",
                        }}
                        aria-label="复制累计耗时统计"
                        onClick={copyTiming}
                      >
                        累计耗时: {fmtDuration(t().total)}
                      </button>
                    </Tooltip>
                  </div>
                </div>
              )
            }}
          </Show>
          <Show when={session.skills().length > 10 && !dismissed()}>
            <div class="skill-banner">
              <Icon name="warning" size="small" />
              <span class="skill-banner-text">当前已加载{session.skills().length}个技能，请注意技能数量</span>
              <button class="skill-banner-close" onClick={() => setDismissed(true)} aria-label="关闭提示">
                <Icon name="close" size="small" />
              </button>
            </div>
          </Show>
        </div>
      </Show>
      <Show when={hasTodos()}>
        <div data-component="task-header-todos">
          <button
            data-slot="task-header-todos-trigger"
            onClick={() => setTodosOpen((v) => !v)}
            aria-expanded={todosOpen()}
          >
            <Icon name="checklist" size="small" />
            <span data-slot="task-header-todos-summary" data-all-done={allDone() ? "" : undefined}>
              {todoSummary()}
            </span>
            <Icon
              name="chevron-down"
              size="small"
              data-slot="task-header-todos-arrow"
              data-open={todosOpen() ? "" : undefined}
            />
          </button>
          <Show when={todosOpen()}>
            <div data-slot="task-header-todos-list">
              <For each={todos()}>
                {(todo: TodoItem) => (
                  <Checkbox readOnly checked={todo.status === "completed"}>
                    <span
                      data-slot="task-header-todo-content"
                      data-completed={todo.status === "completed" ? "" : undefined}
                    >
                      {todo.content}
                    </span>
                  </Checkbox>
                )}
              </For>
            </div>
          </Show>
        </div>
      </Show>
    </Show>
  )
}
