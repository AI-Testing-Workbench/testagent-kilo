// testagent_change - new file
import { spawn } from "../util/process"
import type { ChildProcess } from "child_process"
import * as readline from "readline"
import * as path from "path"
import { TestflowMessageBridge } from "./testflow-bridge"

// Strip ANSI escape codes (colors, cursor moves, etc.) from terminal output
const ANSI_RE = /[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><~]/g
const stripAnsi = (s: string) => s.replace(ANSI_RE, "")

/**
 * 一锤子命令的子命令名集合。这些命令不跑 AI、不发 progress 事件，
 * 而是发 `result` 事件（一个），由 bridge 渲染成结果卡。对应的
 * stdout/stderr 实时日志会被丢弃，避免和卡片内容重复。
 */
const ONE_SHOT_COMMANDS = new Set(["init", "new", "list", "switch", "validate", "stages", "config", "branch"])

export interface SdtRunnerOpts {
  cmd: string
  args: string[]
  cwd: string
  env: Record<string, string | undefined>
  sessionID: string
  userText: string
  /** Reuse the webview's optimistic message ID to avoid creating a duplicate user message turn. */
  userMessageID?: string
  /** --unattended：卡片展示无人值守徽标 */
  unattended?: boolean
  /** 取本 session 最近一条 assistant 消息 ID：阶段失败信息挂到该消息结尾 */
  anchor?: () => string | null
  /** 取本 session 最近一条 user 消息 ID：框架日志跟随最新一轮对话落位 */
  lastUser?: () => string | null
  /**
   * branch 命令族的绑定回调：result 事件携带 branch 时调用，
   * 宿主据此更新本 session 的 currentBranch（下一次 spawn 注入 SDT_BRANCH）。
   */
  onBranch?: (branch: string) => void
  post: (msg: unknown) => void
}

type JsonLine = Record<string, unknown>

export class SdtRunner {
  private proc: ChildProcess | null = null
  private bridge = new TestflowMessageBridge()
  private running = false
  private note: string | undefined
  private onBranch: ((branch: string) => void) | undefined

  run(opts: SdtRunnerOpts): void {
    console.log('[TestAgent] SdtRunner.run called:', { cmd: opts.cmd, args: opts.args, cwd: opts.cwd, sessionID: opts.sessionID })

    if (this.running) {
      console.log('[TestAgent] SdtRunner already running, aborting')
      return
    }

    console.log('[TestAgent] Starting testflow process...')
    this.running = true
    this.note = undefined
    this.onBranch = opts.onBranch
    this.bridge.start({
      sessionID: opts.sessionID,
      userText: opts.userText,
      userMessageID: opts.userMessageID,
      unattended: opts.unattended,
      anchor: opts.anchor,
      lastUser: opts.lastUser,
      post: opts.post,
    })

    // Use bundled testflow binary from extension's bin/ directory
    const extDir = path.resolve(__dirname, '..')
    const testflowBin = path.join(extDir, 'bin', process.platform === 'win32' ? 'testflow.exe' : 'testflow')

    const testflowResDir = path.join(extDir, 'bin', 'testflow-res')
    this.proc = spawn(testflowBin, [opts.cmd, ...opts.args], {
      cwd: opts.cwd,
      env: { ...process.env, ...opts.env, KILO_INTEGRATION: "1", _TESTFLOW_RESOURCES_DIR: testflowResDir },
      stdio: ["pipe", "pipe", "pipe"],
    })

    const isOneShot = ONE_SHOT_COMMANDS.has(opts.cmd)
    const rl = readline.createInterface({ input: this.proc.stdout!, terminal: false })
    rl.on("line", (line) => {
      if (!line.trim()) return
      try {
        const event = JSON.parse(line) as JsonLine
        this.dispatch(event)
      } catch {
        // 一锤子命令的实时日志丢进卡片反而是噪声，忽略；其他命令照旧回流到 chat
        if (!isOneShot) {
          console.log('[TestAgent] testflow non-JSON output:', line)
          this.bridge.onText(stripAnsi(line))
        }
      }
    })

    this.proc.stderr?.on("data", (chunk: Buffer) => {
      const text = stripAnsi(chunk.toString().trim())
      if (isOneShot) {
        if (text) console.log('[TestAgent] testflow stderr (one-shot):', text)
        return
      }
      console.log('[TestAgent] testflow stderr:', text)
      if (text) this.bridge.onLog("error", text)
    })

    this.proc.on("close", (code) => {
      console.log('[TestAgent] testflow process closed:', code)
      this.bridge.onDone(code ?? 0, this.note)
      this.cleanup()
    })

    this.proc.on("error", (err) => {
      console.log('[TestAgent] testflow process error:', err.message)
      this.bridge.onError(err.message)
      this.bridge.onDone(1)
      this.cleanup()
    })
  }

  /**
   * 执行一锤子查询命令并等待 result 事件返回。
   * 不启动 bridge，不创建用户/助手消息，仅返回解析后的 result payload。
   *
   * 与 run() 不同，queryOnce() 不检查 this.running 状态，是一个独立的、静默的查询工具。
   * 适用于在交互式流程中先查询再执行的多步场景。
   */
  async queryOnce(opts: SdtRunnerOpts): Promise<Record<string, unknown>> {
    const extDir = path.resolve(__dirname, '..')
    const testflowBin = path.join(extDir, 'bin', process.platform === 'win32' ? 'testflow.exe' : 'testflow')
    const testflowResDir = path.join(extDir, 'bin', 'testflow-res')

    return new Promise((resolve, reject) => {
      const proc = spawn(testflowBin, [opts.cmd, ...opts.args], {
        cwd: opts.cwd,
        env: { ...process.env, ...opts.env, KILO_INTEGRATION: "1", _TESTFLOW_RESOURCES_DIR: testflowResDir },
        stdio: ["pipe", "pipe", "pipe"],
      })

      let result: Record<string, unknown> | null = null
      const rl = readline.createInterface({ input: proc.stdout!, terminal: false })

      rl.on("line", (line) => {
        if (!line.trim()) return
        try {
          const event = JSON.parse(line) as JsonLine
          if (event.type === "result") {
            const { type: _t, ...payload } = event
            void _t
            result = payload
          }
        } catch {
          // ignore non-JSON lines (e.g., spinner output)
        }
      })

      proc.on("close", (code) => {
        if (result) {
          resolve(result)
        } else {
          reject(new Error(`testflow ${opts.cmd} exited with code ${code} and no result event`))
        }
      })

      proc.on("error", (err) => {
        reject(err)
      })
    })
  }

  abort(): void {
    if (!this.proc) return
    this.note = "Aborted by user"
    try {
      this.proc.kill("SIGTERM")
    } catch {
      this.bridge.onDone(1, this.note)
      this.cleanup()
    }
  }

  private dispatch(event: JsonLine): void {
    const type = event.type as string
    switch (type) {
      case "result": {
        // 一锤子命令的最终结果：抽出 kind 之外的字段作为 payload
        const { type: _t, ...payload } = event
        void _t
        this.bridge.onResult(payload)
        // branch 命令族的 result 携带新绑定的 branch 名；sdt-new 携带 'default'（新任务只有
        // default branch）——两者都通知宿主更新本 session 的绑定，避免会话残留在 branch2 时
        // 新任务跑到不存在的 branch 下
        if (
          typeof payload.branch === "string" &&
          (payload.kind === "branch" || payload.kind === "new")
        ) {
          this.onBranch?.(payload.branch)
        }
        break
      }
      case "progress":
        this.bridge.onProgress(
          event.task_name as string,
          event.stages as any[],
          event.completed_count as number,
          event.total_count as number,
          event.percent as number,
          event.next_hint as string,
          event.exception_hint as string | null,
        )
        break
      case "sdt_progress":
        this.bridge.receiveProgress(
          event.task_name as string,
          event.stages as unknown[],
          event.completed_count as number,
          event.total_count as number,
          event.percent as number,
          event.next_hint as string | null,
          event.exception_hint as string | null,
          event.current_stage_id as string | null,
          event.current_stage_index as number | null,
          event.error_message as string | null,
          event.branch as string | null,
        )
        break
      case "finished":
        this.bridge.onFinished(event.status as "completed" | "failed" | "aborted", event.detail as string | null)
        break
      case "text":
        this.bridge.onText(event.text as string)
        break
      case "log":
        if (event.level === 'info') {
          console.info('[TestAgent] testflow info:', event.msg as string)
        } else if (event.level === 'warn') {
          console.warn('[TestAgent] testflow warn:', event.msg as string)
        } else if (event.level === 'error') {
          console.error('[TestAgent] testflow error:', event.msg as string)
        }
        break
      case "error":
        this.bridge.onError(event.error as string)
        break
      case "done":
        // handled by proc.on("close")
        break
      case "response_part":
        this.bridge.onResponsePart(
          event.sessionID as string,
          event.messageID as string,
          event.sequence as number,
          event.part as any,
        )
        break
      case "new_assistant":
        this.bridge.onNewAssistant()
        break
      default:
        this.bridge.onText(JSON.stringify(event))
    }
  }

  private cleanup(): void {
    this.running = false
    this.proc = null
    this.note = undefined
  }
}
