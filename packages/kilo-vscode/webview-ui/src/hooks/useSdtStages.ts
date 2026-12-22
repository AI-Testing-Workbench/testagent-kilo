// testagent_change - new file
/**
 * Hook: 当用户在输入框中输入 /sdt-run（或 /sdt-yolo-run）时，自动查询任务的阶段列表，
 * 并弹出下拉选择框让用户选择阶段。选择后回填到输入框（保持用户敲的命令名）。
 */

import { createEffect, createSignal, onCleanup } from "solid-js"
import type { ExtensionMessage, WebviewMessage } from "../types/messages"

const STAGES_DEBOUNCE_MS = 200

interface VSCodeContext {
  postMessage: (message: WebviewMessage) => void
  onMessage: (handler: (message: ExtensionMessage) => void) => () => void
}

export interface StageOption {
  stage_id: string
  stage_name: string
  description: string
}

export interface StagesError {
  code: string
  message: string
  detail?: string
}

export interface SdtStages {
  stagesResults: () => StageOption[]
  stagesIndex: () => number
  showStages: () => boolean
  loading: () => boolean
  error: () => StagesError | undefined
  retry: () => void
  onInput: (val: string, cursor: number) => void
  onKeyDown: (
    e: KeyboardEvent,
    textarea: HTMLTextAreaElement | undefined,
    setText: (text: string) => void,
    onSelect?: () => void,
  ) => boolean
  selectStage: (
    stage: StageOption,
    textarea: HTMLTextAreaElement,
    setText: (text: string) => void,
    onSelect?: () => void,
  ) => void
  setStagesIndex: (index: number) => void
  closeStages: () => void
  /** 用户发消息时调用，取消 pending 请求并忽略 in-flight 响应 */
  cancelPending: () => void // testagent_change - add cancelPending to SdtStages
}

/** 匹配以 /sdt-run 或 /sdt-yolo-run 开头的文本（捕获命令名，命令后须为空白或结尾） */
const SDT_RUN_PATTERN = /^\/(sdt-run|sdt-yolo-run)(?:\s|$)/

/**
 * Hook: 当用户在输入框中输入 /sdt-run（或 /sdt-yolo-run）时，自动查询任务的阶段列表，
 * 并弹出下拉选择框让用户选择阶段。选择后回填到输入框。
 */
export function useSdtStages(vscode: VSCodeContext, sessionID?: () => string | undefined): SdtStages {
  const [stagesResults, setStagesResults] = createSignal<StageOption[]>([])
  const [stagesIndex, setStagesIndex] = createSignal(0)
  const [showStages, setShowStages] = createSignal(false)
  const [loading, setLoading] = createSignal(false)
  const [error, setError] = createSignal<StagesError>()

  let searchTimer: ReturnType<typeof setTimeout> | undefined
  let searchCounter = 0

  // 关闭 dropdown 时重置 index
  createEffect(() => {
    if (!showStages()) setStagesIndex(0)
  })

  // 键盘移动高亮时，把当前项滚动进 dropdown 可视区
  createEffect(() => {
    if (!showStages()) return
    stagesIndex()
    if (typeof document === "undefined") return
    queueMicrotask(() => {
      const el = document.querySelector(
        ".stages-dropdown .stages-item--active",
      ) as HTMLElement | null
      el?.scrollIntoView({ block: "nearest" })
    })
  })

  // 监听 extension 返回的阶段列表
  const unsubscribe = vscode.onMessage((message) => {
    if (message.type !== "stagesResult") return
    if (message.requestId === `stages-search-${searchCounter}`) {
      setStagesResults(message.stages ?? [])
      setError(message.ok ? undefined : (message.error ?? { code: "command-failed", message: "阶段列表查询失败" }))
      setLoading(false)
      setStagesIndex(0)
      setShowStages(true)
    }
  })

  onCleanup(() => {
    unsubscribe()
    if (searchTimer) clearTimeout(searchTimer)
  })

  // 向 extension 请求阶段列表
  const requestStages = () => {
    if (searchTimer) clearTimeout(searchTimer)
    setError(undefined)
    setShowStages(true)
    searchTimer = setTimeout(() => {
      searchCounter++
      setLoading(true)
      const id = sessionID?.()
      vscode.postMessage({
        type: "requestStages",
        requestId: `stages-search-${searchCounter}`,
        ...(id ? { sessionID: id } : {}),
      })
    }, STAGES_DEBOUNCE_MS)
  }

  const retry = () => {
    setStagesResults([])
    setLoading(false)
    requestStages()
  }

  const closeStages = () => {
    setShowStages(false)
    setStagesResults([])
    setError(undefined)
    setLoading(false)
    // testagent_change start - cancelPending:
    // 递增 counter，使所有 in-flight 响应的 requestId 失效
    searchCounter++
    if (searchTimer) {
      clearTimeout(searchTimer)
      searchTimer = undefined
    }
    // testagent_change end
  }

  // testagent_change start - add cancelPending to SdtStages
  /** 用户在 handleSend 中调用：取消 pending 请求并忽略 in-flight 响应 */
  const cancelPending = () => {
    closeStages()
  }
  // testagent_change end

  // 用户当前输入的 sdt run 类命令名（回填时保持用户敲的命令，不写死 /sdt-run）
  let runCmd = "sdt-run"

  /** 选择某个阶段后，将输入框内容替换为 /<runCmd> <stage_id> */
  const selectStage = (
    stage: StageOption,
    textarea: HTMLTextAreaElement,
    setText: (text: string) => void,
    onSelect?: () => void,
  ) => {
    const text = `/${runCmd} ${stage.stage_id}`
    textarea.value = text
    setText(text)

    const pos = text.length
    textarea.setSelectionRange(pos, pos)
    textarea.focus()

    closeStages()
    onSelect?.()
  }

  const onInput = (val: string, _cursor: number) => {
    // 仅当 /sdt-run（或 /sdt-yolo-run）后面没有参数时（刚选择命令/刚输入完），才触发下拉列表
    const m = SDT_RUN_PATTERN.exec(val)
    if (m) {
      runCmd = m[1] as typeof runCmd
      const rest = val.trim().slice(m[1].length + 1).trim()
      if (rest.length > 0) {
        // 已经有阶段参数了（用户已选择了一个 stage 或在手动输入），关闭下拉框
        if (showStages()) closeStages()
        return
      }

      // 首次检测到命令且无参数时请求阶段列表
      if (stagesResults().length === 0 && !loading()) {
        setShowStages(true)
        requestStages()
      } else if (stagesResults().length > 0) {
        // 已有缓存数据，直接显示下拉框
        setShowStages(true)
      }
    } else {
      closeStages()
    }
  }

  const onKeyDown = (
    e: KeyboardEvent,
    textarea: HTMLTextAreaElement | undefined,
    setText: (text: string) => void,
    onSelect?: () => void,
  ): boolean => {
    if (!showStages()) return false
    if (e.isComposing) return false

    if (e.key === "ArrowDown") {
      e.preventDefault()
      setStagesIndex((i) => Math.min(i + 1, Math.max(stagesResults().length - 1, 0)))
      return true
    }
    if (e.key === "ArrowUp") {
      e.preventDefault()
      setStagesIndex((i) => Math.max(i - 1, 0))
      return true
    }
    if (e.key === "Enter" || e.key === "Tab") {
      const result = stagesResults()[stagesIndex()]
      if (!result) return false
      e.preventDefault()
      if (textarea) selectStage(result, textarea, setText, onSelect)
      return true
    }
    if (e.key === "Escape") {
      e.preventDefault()
      e.stopPropagation()
      closeStages()
      return true
    }

    return false
  }

  return {
    stagesResults,
    stagesIndex,
    showStages,
    loading,
    error,
    retry,
    onInput,
    onKeyDown,
    selectStage,
    setStagesIndex,
    closeStages,
    cancelPending, // testagent_change - add cancelPending to SdtStages
  }
}