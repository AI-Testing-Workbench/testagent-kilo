/**
 * AutoAnsweredCard — 无人值守 question 工具自动应答卡片（设计 §3.6）
 *
 * 无人值守下 question 工具不发布 Event.Asked、不挂起等人，而是由框架从依据里选出
 * 答案，返回 metadata { autoAnswered: true, decisions }。本卡片把这份数据渲染成
 * 只读形态，内嵌在消息流里、紧跟触发它的 assistant 消息之后：
 *
 * - 命中形态 ⚡ 框架已代答：问题 / 答案 / 依据 / 选了第几条
 * - 未命中形态 ⚠ 无依据可答：问题 / 说明 / 已核对的应答依据条数
 *
 * 外壳与交互版 question 工具卡完全同款 —— 外层用标准 tool-part-wrapper 标记
 * （kilo-vscode 主题 CSS 给它 8px 圆角 + 弱边框、标题行 sideBar 背景、箭头常显），
 * 内部用 BasicTool 提供伸缩交互与逐题详情。这样边框/背景与消息流里其他工具卡一致，
 * 不另起一套自绘外壳。
 *
 * 归档 / readonly 态仍渲染 —— 它是历史信息（「当时框架替他答了什么」），不是
 * 待办交互（设计 §3.6.3 有意区分 activeQuestion 受 readonly 限制、本卡不受）。
 */

import { Component, For, Show, createMemo } from "solid-js"
import { BasicTool } from "@kilocode/kilo-ui/basic-tool"
import type { ToolPart } from "@kilocode/sdk/v2"

/** 单题决策记录。与服务端 question-unattended 的 QuestionDecision 同形状。 */
interface AutoAnsweredDecision {
  question: string
  header?: string
  options?: { label: string; description?: string }[]
  outcome: "answered" | "unanswered"
  answer?: string
  basis?: string
  entryId?: string
  reason?: string
  candidateCount?: number
}

export const AutoAnsweredCard: Component<{ part: ToolPart }> = (props) => {
  const decisions = createMemo<AutoAnsweredDecision[]>(() => {
    const state = props.part.state as { metadata?: Record<string, unknown> } | undefined
    const raw = state?.metadata?.decisions
    return Array.isArray(raw) ? (raw as AutoAnsweredDecision[]) : []
  })

  const total = () => decisions().length
  const answeredCount = () => decisions().filter((d) => d.outcome === "answered").length
  const allAnswered = () => total() > 0 && answeredCount() === total()
  const noneAnswered = () => total() > 0 && answeredCount() === 0

  const title = () => {
    if (allAnswered()) return `⚡ 框架已代答 · ${total()} 个问题`
    if (noneAnswered()) return `⚠ 无依据可答 · ${total()} 个问题`
    // 混合：部分命中、部分无依据，标题如实反映两种数量
    return `⚡ 框架已代答 ${answeredCount()}/${total()} · ${total() - answeredCount()} 个无依据`
  }

  const subtitle = () => {
    if (allAnswered()) return "应答依据来自 question-answers.yaml"
    if (noneAnswered()) return "未命中题将基于合理假设继续，假设会写进产物"
    return "未命中题已按无依据处理"
  }

  return (
    <div
      data-component="tool-part-wrapper"
      data-part-type="tool"
      data-tool="question"
      data-auto-answered
    >
      <BasicTool
        icon="bubble-5"
        status="completed"
        defaultOpen={false}
        trigger={{
          title: title(),
          titleClass: noneAnswered() ? "auto-answered-title-miss" : "auto-answered-title-hit",
          subtitle: subtitle(),
        }}
      >
        <div class="auto-answered-body" data-component="auto-answered-card">
          <For each={decisions()}>
            {(d) => (
              <div class="auto-answered-item" data-outcome={d.outcome}>
                <div class="auto-answered-item-head">
                  <Show when={d.header}>
                    <span class="auto-answered-item-header">{d.header}</span>
                  </Show>
                  <span class="auto-answered-item-question">{d.question}</span>
                </div>

                <Show
                  when={d.outcome === "answered"}
                  fallback={
                    <div class="auto-answered-miss">
                      <span class="auto-answered-miss-reason">{d.reason || "没有能回答该问题的依据"}</span>
                      <Show when={d.candidateCount !== undefined}>
                        <span class="auto-answered-candidates">已核对 {d.candidateCount} 条应答依据</span>
                      </Show>
                    </div>
                  }
                >
                  <div class="auto-answered-hit">
                    <div class="auto-answered-row">
                      <span class="auto-answered-label">答案</span>
                      <span class="auto-answered-answer">{d.answer ?? "—"}</span>
                    </div>
                    <Show when={d.basis}>
                      <div class="auto-answered-row">
                        <span class="auto-answered-label">依据</span>
                        <span class="auto-answered-basis">{d.basis}</span>
                      </div>
                    </Show>
                    <Show when={d.entryId}>
                      <div class="auto-answered-row">
                        <span class="auto-answered-label">依据编号</span>
                        <span class="auto-answered-entry">{d.entryId}</span>
                      </div>
                    </Show>
                    <Show when={d.reason}>
                      <div class="auto-answered-row">
                        <span class="auto-answered-label">选择理由</span>
                        <span class="auto-answered-reason">{d.reason}</span>
                      </div>
                    </Show>
                  </div>
                </Show>
              </div>
            )}
          </For>
        </div>
      </BasicTool>
    </div>
  )
}
