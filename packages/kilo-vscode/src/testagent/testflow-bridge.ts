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
 *   log            -> appended in arrival order as a testflow log part
 *   error          -> text part  (appended in arrival order)
 *   done           -> closes the assistant message (sessionStatus idle)
 */

import { randomUUID } from "crypto"

const uid = () => randomUUID()

/**
 * 去掉框架日志行首的标记：CLI 侧会带 "!" / "ℹ" / "⚠" / "✖" / "✓" / "i"（info）等。
 * 一条日志可能连着带多个标记（如 "! ! …"、"! ⚠ …"），所以整组要重复匹配，
 * 否则只会去掉第一个；卡片里只保留正文，状态由卡片头部表达。
 */
const MARK_RE = /^[ \t]*(?:(?:[!！‼⁉❗❕]+|[ℹ⚠✖✓❌]\ufe0f?|i(?=[ \t]))[ \t]*)+/gm
const strip = (text: string) => text.replace(MARK_RE, "").trimEnd()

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
  /** 取当前 session 最近一条 user 消息 ID：框架日志跟随最新一轮对话落位 */
  lastUser?: () => string | null
  post: (msg: unknown) => void
}

export class TestflowMessageBridge {
  private sessionID = ""
  private userMsgID = ""
  private asstMsgID = ""
  private logPartID = ""
  private logText = ""
  /** 缓冲的非 error 框架日志，flush() 时统一追加到阶段输出结尾。
   *  注意：当前 runner 只把 stderr 以 onLog("error") 喂入，非 error 分支
   *  （JSON log 事件）尚未接线，该缓冲是预留路径；接线后日志将变为
   *  「收尾时统一出现」，届时请同步改 onLog 上方「即时落」的注释 */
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
  private lastUser: (() => string | null) | null = null
  /** 命令开始时已存在的最后一条真实 user 消息：之后出现新 user 消息才算「新一轮」 */
  private tailUser: string | null = null
  /** 当前 shell 的归属 user 消息（封存时沿用，避免消息被移动到别的轮次） */
  private shellParent = ""
  /** 当前 shell 的 createdAt，保证新消息时间戳单调递增 */
  private shellAt = 0
  /** 已同步的真实消息签名（user|assistant）：变化时框架日志要另起一条消息 */
  private realKey = ""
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
    this.lastUser = opts.lastUser ?? null
    this.tailUser = this.lastUser?.() ?? null
    this.shellParent = ""
    this.shellAt = 0
    this.realKey = this.key()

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
    // assistant 消息壳惰性创建：直到确实有内容要写入时才开消息，
    // 保证框架日志能按到达顺序落在对应的 AI 输出之后
    this.asstMsgID = ""
    this.shellAt = now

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

    // 2. Mark session as busy
    this.post({ type: "sessionStatus", sessionID: this.sessionID, status: "busy" })
  }

  /** 真实消息签名：user 消息或 assistant 输出变化时，框架日志需要另起一条消息跟随其后 */
  private key(): string {
    return `${this.lastUser?.() ?? ""}|${this.anchor?.() ?? ""}`
  }

  /** 框架日志归属的 user 消息：出现新的真实 user 消息时跟随它，否则回到命令自身 */
  private parent(): string {
    const latest = this.lastUser?.() ?? null
    if (latest && latest !== this.tailUser) return latest
    return this.userMsgID
  }

  /** 惰性开启一条 assistant 消息壳（确保新消息时间戳单调递增） */
  private open(): void {
    this.asstMsgID = uid()
    this.logPartID = ""
    this.logText = ""
    this.shellParent = this.parent()
    this.shellAt = Math.max(Date.now(), this.shellAt + 1)
    this.post?.({
      type: "messageCreated",
      message: {
        id: this.asstMsgID,
        sessionID: this.sessionID,
        role: "assistant",
        parentID: this.shellParent,
        createdAt: new Date(this.shellAt).toISOString(),
        time: { created: this.shellAt },
      },
    })
  }

  /** 封存当前消息壳：标记完成，后续内容另起一条消息 */
  private seal(finish: "stop" | "error" = "stop"): void {
    if (!this.asstMsgID) return
    // createdAt 沿用开启时间（不然后续按 createdAt 重排时消息会跳位），completed 取当前时间
    const done = Math.max(Date.now(), this.shellAt + 1)
    this.post?.({
      type: "messageCreated",
      message: {
        id: this.asstMsgID,
        sessionID: this.sessionID,
        role: "assistant",
        parentID: this.shellParent,
        createdAt: new Date(this.shellAt).toISOString(),
        time: { created: this.shellAt, completed: done },
        finish,
      },
    })
    this.shellAt = done
    this.asstMsgID = ""
    this.logPartID = ""
    this.logText = ""
  }

  /**
   * 写入前校准消息壳：
   * 真实 AI 输出/新一轮用户消息已经出现（签名变化）→ 封存旧壳，日志另起一条跟在它后面；
   * 这样日志、失败提示、重试的 agent 操作会按真实到达顺序排布。
   */
  private sync(): void {
    const current = this.key()
    if (current !== this.realKey) {
      this.realKey = current
      this.seal()
    }
    if (!this.asstMsgID) this.open()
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
    this.sync()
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
    // 阶段收尾：封存本阶段的消息壳，下一阶段的内容在真正写入时才另起一条
    this.flush()
    this.seal()
    this.pending = []
    this.realKey = this.key()
  }

  onResponsePart(sessionID: string, messageID: string, sequence: number, part: any): void {
    void sessionID
    void messageID
    // 阶段首个事件可能直接是 response_part（此前无 progress/log/text）：
    // 惰性壳还没开时 asstMsgID 为空串，直接 post 会在 webview 被静默丢弃
    // （handlePartUpdated 的 no-messageID 分支只打 warn）。先校准/开壳再转发。
    this.sync()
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
    // error 级（stderr）即时落在当前位置；非 error 级（预留路径，见 pending 字段注释）
    // 进缓冲、收尾统一追加。结尾只保留结果卡（错误卡 / 阶段失败红字）
    if (level === "error") {
      this.lastError = message
      this.appendLog(message)
      return
    }
    this.pending.push(message)
  }

  onText(text: string): void {
    this.appendLog(text)
  }

  onError(error: string): void {
    if (error.trim()) this.lastError = error
    this.appendLog(error)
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
      "sandbox-blocked": "无人值守已拦截",
      error: "命令执行失败",
      help: "命令帮助",
    }
    const title = titles[kind] ?? "命令结果"
    // 阶段失败（latestProgress.errorMessage 非空表示已由 sdt_progress 上报）：
    // 结果卡挂到阶段输出（最后一条 assistant 消息）的结尾，
    // 不要单独开一条位于 /sdt 命令下的消息
    const stageFailure = kind === "error" && !!this.latestProgress?.errorMessage
    const anchor = stageFailure ? this.anchor?.() ?? null : null
    if (anchor) {
      // 顺序：本阶段框架日志 → 结果卡，全部落在阶段输出结尾；
      // 错误详情已完整展示在「命令执行失败」卡片里，不再重复输出红字行
      this.flush(anchor)
    } else {
      // 有真实 AI 输出在前时另起一条消息，保证卡片落在当前时间点
      this.sync()
    }
    const target = anchor ?? this.asstMsgID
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

    // 封存最后一条消息（带完成时间），本轮对话到此结束
    this.seal(exitCode === 0 ? "stop" : "error")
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
    const body = strip(text)
    if (!body.trim()) return
    this.post?.({
      type: "partUpdated",
      sessionID: this.sessionID,
      messageID,
      part: {
        type: "text",
        id: uid(),
        messageID,
        text: body,
        testflow: true,
      },
    })
  }

  private appendLog(text: string): void {
    const body = strip(text)
    if (!body.trim()) return
    // 校准消息壳：真实的 AI 输出已经出现时另起一条消息，日志按到达顺序紧跟其后
    this.sync()
    this.logText = this.logText ? `${this.logText}\n${body}` : body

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
