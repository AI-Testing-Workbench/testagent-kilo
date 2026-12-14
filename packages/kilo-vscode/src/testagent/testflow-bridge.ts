// testagent_change - new file
/**
 * TestflowMessageBridge
 *
 * Translates testflow process events into the same messageCreated / partUpdated
 * messages that the opencode SSE pipeline produces, so the existing MessageList /
 * AssistantMessage / ToolRegistry rendering path handles testflow output natively.
 *
 * Event -> webview message mapping:
 *   progress       -> tool part  (tool: "testflow-progress", state: completed)
 *   response_part  -> tool/text  (forwarded to AssistantMessage for native rendering)
 *   new_assistant  -> closes current assistant message, opens a new one
 *   text           -> text part  (appended to the assistant message)
 *   log            -> buffered, flushed to the stage output tail with a "! " prefix
 *                     (so the /sdt command message only keeps its config/result cards)
 *   error          -> text part  (prefixed with "! ")
 *   done           -> closes the assistant message (sessionStatus idle)
 */

import { randomUUID } from "crypto"

const uid = () => randomUUID()

export interface BridgeOpts {
  sessionID: string
  userText: string
  /** When provided, reuse this ID for the user message instead of generating a new one.
   *  This prevents a duplicate turn when the webview already created an optimistic message. */
  userMessageID?: string
  /** --unattended：卡片展示无人值守徽标（自动推进 + 全权限） */
  unattended?: boolean
  /** 取当前 session 最近一条 assistant 消息 ID：阶段失败信息挂到该消息结尾 */
  anchor?: () => string | null
  post: (msg: unknown) => void
}

export class TestflowMessageBridge {
  private sessionID = ""
  private userMsgID = ""
  private asstMsgID = ""
  private logPartID = ""
  private logText = ""
  /** 缓冲的框架日志（stderr 的 "!" 行），阶段结束时统一追加到阶段输出结尾 */
  private pending: string[] = []
  private runID = ""
  private sequence = 0
  private startedAt = 0
  private latestProgress: {
    taskName: string
    branch: string | null
    totalCount: number
    completedCount: number
    percent: number
    currentStageID: string | null
    currentStageIndex: number | null
    stages: unknown[]
    nextHint: string | null
    exceptionHint: string | null
    errorMessage: string | null
  } | null = null
  private finished = false
  private lastError: string | null = null
  private unattended = false
  private anchor: (() => string | null) | null = null
  private post: ((msg: unknown) => void) | null = null

  start(opts: BridgeOpts): void {
    this.sessionID = opts.sessionID
    this.post = opts.post
    this.logPartID = ""
    this.logText = ""
    this.pending = []
    this.runID = uid()
    this.sequence = 0
    this.startedAt = Date.now()
    this.latestProgress = null
    this.finished = false
    this.lastError = null
    this.unattended = opts.unattended === true
    this.anchor = opts.anchor ?? null

    this.post({
      type: "sdt.started",
      sessionID: opts.sessionID,
      runID: this.runID,
      taskName: opts.userText,
      startedAt: this.startedAt,
      unattended: this.unattended,
    })

    const now = this.startedAt
    this.userMsgID = opts.userMessageID ?? uid()
    this.asstMsgID = uid()

    // 1. Inject/confirm the user message.
    //    If userMessageID was provided, the webview already has an optimistic entry with this ID.
    //    Posting messageCreated with the same ID merges (updates) it rather than adding a duplicate.
    //    We include the text part inline so handleMessageCreated's wasOptimistic branch (which clears
    //    parts) is immediately followed by re-hydration from message.parts.
    const userTextPart = {
      type: "text" as const,
      id: uid(),
      messageID: this.userMsgID,
      text: opts.userText,
    }
    this.post({
      type: "messageCreated",
      message: {
        id: this.userMsgID,
        sessionID: this.sessionID,
        role: "user",
        createdAt: new Date(now).toISOString(),
        time: { created: now },
        // Always include parts so the store is hydrated even when wasOptimistic clears them.
        parts: [userTextPart],
      },
    })

    // 2. Inject the assistant message shell (no parts yet)
    this.post({
      type: "messageCreated",
      message: {
        id: this.asstMsgID,
        sessionID: this.sessionID,
        role: "assistant",
        parentID: this.userMsgID,
        createdAt: new Date(now + 1).toISOString(),
        time: { created: now + 1 },
      },
    })

    // 3. Mark session as busy
    this.post({ type: "sessionStatus", sessionID: this.sessionID, status: "busy" })
  }

  onProgress(
    taskName: string,
    stages: any[],
    completedCount: number,
    totalCount: number,
    percent: number,
    nextHint: string,
    exceptionHint: string | null,
  ): void {
    const partID = uid()
    this.post?.({
      type: "partUpdated",
      sessionID: this.sessionID,
      messageID: this.asstMsgID,
      part: {
        type: "tool",
        id: partID,
        callID: uid(),
        sessionID: this.sessionID,
        messageID: this.asstMsgID,
        tool: "testflow-progress",
        state: {
          status: "completed",
          input: { taskName, stages, completedCount, totalCount, percent, nextHint, exceptionHint },
          title: `任务清单 [${taskName}]`,
          metadata: {},
          time: { start: Date.now(), end: Date.now() },
        },
      },
    })
  }

  receiveProgress(
    taskName: string,
    stages: unknown[],
    completedCount: number,
    totalCount: number,
    percent: number,
    nextHint: string | null,
    exceptionHint: string | null,
    currentStageID: string | null = null,
    currentStageIndex: number | null = null,
    errorMessage: string | null = null,
    branch: string | null = null,
  ): void {
    this.latestProgress = {
      taskName,
      branch,
      stages,
      completedCount,
      totalCount,
      percent,
      nextHint,
      exceptionHint,
      currentStageID,
      currentStageIndex,
      errorMessage,
    }
    this.sequence += 1
    this.post?.({
      type: "sdt.progress",
      sessionID: this.sessionID,
      runID: this.runID,
      sequence: this.sequence,
      taskName,
      branch,
      totalCount,
      completedCount,
      percent,
      currentStageID,
      currentStageIndex,
      stages,
      nextHint,
      exceptionHint,
      errorMessage,
      unattended: this.unattended,
    })
  }

  onFinished(status: "completed" | "failed" | "aborted", detail: string | null = null): void {
    if (this.finished) return
    this.finished = true
    const latest = this.latestProgress
    this.post?.({
      type: "sdt.finished",
      sessionID: this.sessionID,
      runID: this.runID,
      status,
      finishedAt: Date.now(),
      taskName: latest?.taskName ?? "",
      totalCount: latest?.totalCount ?? 0,
      currentStageID: latest?.currentStageID ?? null,
      currentStageIndex: latest?.currentStageIndex ?? null,
      completedCount: latest?.completedCount ?? 0,
      percent: latest?.percent ?? 0,
      stages: latest?.stages ?? [],
      detail,
      errorMessage: latest?.errorMessage ?? detail,
      unattended: this.unattended,
    })
  }

  onNewAssistant(): void {
    // 阶段成功收尾：把本阶段的框架日志统一追加到阶段输出结尾
    this.flush()
    const now = Date.now()
    // Close the current assistant message
    this.post?.({
      type: "messageCreated",
      message: {
        id: this.asstMsgID,
        sessionID: this.sessionID,
        role: "assistant",
        parentID: this.userMsgID,
        createdAt: new Date(now).toISOString(),
        time: { created: now, completed: now },
        finish: "stop",
      },
    })

    // Create a new assistant message shell
    this.asstMsgID = uid()
    this.logPartID = ""
    this.logText = ""
    this.pending = []

    this.post?.({
      type: "messageCreated",
      message: {
        id: this.asstMsgID,
        sessionID: this.sessionID,
        role: "assistant",
        parentID: this.userMsgID,
        createdAt: new Date(now + 1).toISOString(),
        time: { created: now + 1 },
      },
    })
  }

  onResponsePart(sessionID: string, messageID: string, sequence: number, part: any): void {
    void sessionID
    void messageID
    // Check if this is a task tool part - trigger child session sync if so
    if (part.type === 'tool' && part.tool === 'task') {
      const childSessionId = part.state?.metadata?.sessionId
      if (childSessionId) {
        this.post?.({
          type: "testflow.syncChildSession",
          sessionID: childSessionId,
        })
      }
    }

    // Forward part to webview
    this.post?.({
      type: "partUpdated",
      sessionID: this.sessionID,
      messageID: this.asstMsgID,
      sequence,
      part: {
        ...part,
        id: part.id || uid(),
        messageID: this.asstMsgID,
      },
    })
  }

  onLog(level: string, message: string): void {
    if (!message.trim()) return
    if (level === "error") this.lastError = message
    // "!" 框架日志先缓冲，阶段结束时统一追加到阶段输出结尾，
    // 避免 /sdt 命令开头的消息里堆满框架日志
    this.pending.push(`${level === "error" ? "! " : ""}${message}`)
  }

  onText(text: string): void {
    this.appendLog(text)
  }

  onError(error: string): void {
    if (error.trim()) this.lastError = error
    this.appendLog(`! ${error}`)
  }

  /**
   * 一锤子命令的最终结果。bridge 将其转为一个 tool: "testflow-result" 的
   * completed part 渲染成结果卡，渲染细节由 webview 端按 `kind` 分支处理。
   */
  onResult(payload: Record<string, unknown>): void {
    const kind = (payload.kind as string) ?? "unknown"
    // 早于任何 sdt_progress 的错误（如配置解析失败）记下来，
    // 由 onDone 交给 sdt.finished，卡片红色错误行才有内容可展示
    if (kind === "error" && typeof payload.error === "string" && payload.error.trim()) {
      this.lastError = payload.error
    }
    const titles: Record<string, string> = {
      init: "初始化 TestFlow 框架",
      new: "创建测试任务",
      list: "任务列表",
      switch: "切换默认任务",
      branch: "执行分支",
      stages: "阶段列表",
      validate: "校验流程配置",
      "config-update": "更新项目配置",
      error: "命令执行失败",
      help: "命令帮助",
    }
    const title = titles[kind] ?? "命令结果"
    // 阶段失败（latestProgress.errorMessage 非空表示已由 sdt_progress 上报）：
    // 红字与结果卡都挂到阶段输出（最后一条 assistant 消息）的结尾，
    // 不要单独开一条位于 /sdt 命令下的消息
    const stageFailure = kind === "error" && !!this.latestProgress?.errorMessage
    const target = stageFailure ? (this.anchor?.() ?? this.asstMsgID) : this.asstMsgID
    if (stageFailure) {
      // 顺序：本阶段框架日志 → 结果卡，全部落在阶段输出结尾；
      // 错误详情已完整展示在「命令执行失败」卡片里，不再重复输出红字行
      this.flush(target)
    }
    this.post?.({
      type: "partUpdated",
      sessionID: this.sessionID,
      messageID: target,
      part: {
        type: "tool",
        id: uid(),
        callID: uid(),
        sessionID: this.sessionID,
        messageID: target,
        tool: "testflow-result",
        state: {
          status: "completed",
          input: { kind, ...payload },
          output: JSON.stringify(payload, null, 2),
          title,
          metadata: {},
          time: { start: Date.now(), end: Date.now() },
        },
      },
    })
  }

  onDone(exitCode: number, summary?: string): void {
    // 收尾前把剩余框架日志统一追加到阶段输出结尾
    this.flush()
    if (summary) this.appendLog(summary)
    // 失败且无显式摘要时，把此前记录的错误文本交给 sdt.finished：
    // 配置解析等早失败不会发 sdt_progress，卡片只能从这里拿到红色错误内容
    const detail = summary ?? (exitCode === 0 ? null : this.lastError)
    this.onFinished(exitCode === 0 ? "completed" : "failed", detail)

    const now = Date.now()
    // Close the assistant message with a completed timestamp
    this.post?.({
      type: "messageCreated",
      message: {
        id: this.asstMsgID,
        sessionID: this.sessionID,
        role: "assistant",
        parentID: this.userMsgID,
        createdAt: new Date(now).toISOString(),
        time: { created: now, completed: now },
        finish: exitCode === 0 ? "stop" : "error",
      },
    })
    // Mark session idle
    this.post?.({ type: "sessionStatus", sessionID: this.sessionID, status: "idle" })
  }

  /**
   * 把缓冲的 "!" 框架日志统一追加到阶段输出（最后一条 assistant 消息）的结尾；
   * 没有锚点（如配置校验等未产生 AI 输出的命令）时回退到命令消息。
   */
  private flush(messageID?: string | null): void {
    if (this.pending.length === 0) return
    const text = this.pending.join("\n")
    this.pending = []
    const target = messageID ?? this.anchor?.() ?? null
    if (target) {
      this.appendText(target, text)
      return
    }
    this.appendLog(text)
  }

  /** 向指定消息末尾追加一段 testflow 文本（用于把阶段失败红字挂到阶段输出结尾） */
  private appendText(messageID: string, text: string): void {
    if (!text.trim()) return
    this.post?.({
      type: "partUpdated",
      sessionID: this.sessionID,
      messageID,
      part: {
        type: "text",
        id: uid(),
        messageID,
        text,
        testflow: true,
      },
    })
  }

  private appendLog(text: string): void {
    if (!text.trim()) return
    this.logText = this.logText ? `${this.logText}\n${text}` : text

    if (!this.logPartID) {
      this.logPartID = uid()
    }

    this.post?.({
      type: "partUpdated",
      sessionID: this.sessionID,
      messageID: this.asstMsgID,
      part: {
        type: "text",
        id: this.logPartID,
        messageID: this.asstMsgID,
        text: this.logText,
        // Mark as testflow log so the webview can render it with pre-wrap styling
        testflow: true,
      },
    })
  }
}
