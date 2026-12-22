/**
 * Session context
 * Manages session state, messages, and handles SSE events from the extension.
 * Also owns global (extension-lifetime) model selection (provider context is catalog-only).
 */

import { createContext, useContext, createSignal, createMemo, createEffect, onMount, onCleanup, batch } from "solid-js"
import type { ParentComponent, Accessor } from "solid-js"
import { createStore, produce, reconcile } from "solid-js/store"
import { useVSCode } from "./vscode"
import { useServer } from "./server"
import { useProvider } from "./provider"
import { useConfig } from "./config"
import { useLanguage } from "./language"
// testagent_change start - hydrate archives with the tested shared session adapter
import { preview } from "./archive-preview"
// testagent_change end
import { showToast } from "@kilocode/kilo-ui/toast"
import type {
  SessionInfo,
  Message,
  Part,
  PartDelta,
  SessionStatus,
  SessionStatusInfo,
  PermissionRequest,
  QuestionRequest,
  SuggestionRequest,
  TodoItem,
  ModelSelection,
  ContextUsage,
  AgentInfo,
  SkillInfo,
  ExtensionMessage,
  FileAttachment,
  SendMessageFailedMessage,
  McpStatusEntry,
  MessageLoadMode,
} from "../types/messages"
import { removeSessionPermissions, upsertPermission } from "./permission-queue"
import {
  computeStatus,
  calcContextUsage,
  buildFamilyCosts,
  buildFamilyLabels,
  buildCostBreakdown,
  buildFamilyTokens,
  buildFamilyTiming,
  buildTurnTiming,
  childID,
  type FamilyTokens,
  type TimingInfo,
} from "./session-utils"
import { Identifier } from "../utils/id"
import { resolveModelSelection } from "./model-selection"
import { resolveSessionAgent } from "./session-agent"
import { queuedUserMessageIDs } from "./session-queue"
import { PartStash } from "./part-stash"
import { KILO_AUTO, parseModelString } from "../../../src/shared/provider-model"
// testagent_change start - archive previews share the local ChatView without becoming writable sessions
import type { CloudArchiveData } from "../../../src/testagent/cloud/archive-data"
// testagent_change end
// testagent_change start 增加sdt进度卡片
import type { SdtProgressState } from "../types/sdt"
// testagent_change end
const RECENT_LIMIT = 5
const MESSAGE_PAGE_LIMIT = 80

type MessageMutation = Exclude<MessageLoadMode, "focus"> | "append" | "update"

interface MessagePageState {
  initialLoaded: boolean
  loadingInitial: boolean
  loadingOlder: boolean
  before?: string
  hasMore: boolean
  lastMutation?: MessageMutation
}

const emptyPageState: MessagePageState = {
  initialLoaded: false,
  loadingInitial: false,
  loadingOlder: false,
  hasMore: false,
}

// Store structure for messages and parts
interface SessionStore {
  sessions: Record<string, SessionInfo>
  messages: Record<string, Message[]> // sessionID -> messages
  parts: Record<string, Part[]> // messageID -> parts
  todos: Record<string, TodoItem[]> // sessionID -> todos
  modelSelections: Record<string, ModelSelection | null> // agentName -> model (global, extension-lifetime)
  sessionOverrides: Record<string, ModelSelection> // sessionID -> per-session model override (compare mode)
  agentSelections: Record<string, string> // sessionID -> agent name
  variantSelections: Record<string, string> // "providerID/modelID" -> variant name
  enableThinkings: Record<string, boolean> // "providerID" -> enabled
  recentModels: ModelSelection[]
  favoriteModels: ModelSelection[]
  sdtProgress: Record<string, SdtProgressState | undefined> // testagent_change start 增加sdt进度卡片
  dismissedSdtRuns: Set<string> // testagent_change - 记录被用户关闭的 runID
}

// testagent_change start - preserve a database session with the same ID while its archive is previewed
interface ArchivePreviewBackup {
  current?: string
  draft?: string
  session?: SessionInfo
  messages?: Message[]
  parts: Record<string, Part[] | undefined>
  todos?: TodoItem[]
  override?: ModelSelection
  agent?: string
  progress?: SdtProgressState
  status?: SessionStatusInfo
  busySince?: number
  page?: MessagePageState
  loaded: boolean
  revert: string | null
}
// testagent_change end

// testagent_change start - keep Core events for an underlying same-ID session away from the archive overlay
function archiveEventTargets(message: ExtensionMessage, id: string) {
  if ("sessionID" in message && message.sessionID === id) return true
  if (message.type === "sessionUpdated" || message.type === "sessionCreated") return message.session.id === id
  if (message.type === "messageCreated") return message.message.sessionID === id
  return false
}
// testagent_change end

interface SessionContextValue {
  // Current session
  currentSessionID: Accessor<string | undefined>
  currentSession: Accessor<SessionInfo | undefined>
  setCurrentSessionID: (id: string | undefined) => void

  // All sessions (sorted most recent first)
  sessions: Accessor<SessionInfo[]>

  // Session status
  status: Accessor<SessionStatus>
  statusInfo: Accessor<SessionStatusInfo>
  statusText: Accessor<string | undefined>
  busySince: Accessor<number | undefined>
  anyBusy: Accessor<boolean>
  loading: Accessor<boolean>
  loadingOlderMessages: Accessor<boolean>
  hasOlderMessages: Accessor<boolean>
  messageMutation: Accessor<MessageMutation | undefined>

  // Messages for current session
  messages: Accessor<Message[]>

  // User messages for current session (role === "user")
  userMessages: Accessor<Message[]>

  // All messages keyed by sessionID (includes child sessions)
  allMessages: () => Record<string, Message[]>

  // All parts keyed by messageID (includes child sessions)
  allParts: () => Record<string, Part[]>

  // All session statuses keyed by sessionID (for DataBridge)
  allStatusMap: () => Record<string, SessionStatusInfo>

  // Current session family data (self + subagents) for DataBridge
  familyData: (sessionID: string | undefined) => {
    messages: Record<string, Message[]>
    parts: Record<string, Part[]>
    status: Record<string, SessionStatusInfo>
  }

  // Parts for a specific message
  getParts: (messageID: string) => Part[]

  // Move stashed parts into the reactive store for the given message IDs.
  // Called by VscodeSessionTurn when the virtualizer renders a turn.
  hydrateParts: (messageIDs: string[]) => void

  // testagent_change start 增加sdt进度卡片 SDT progress card state for current session
  // testagent_change start 增加sdt进度卡片
  sdtProgress: Accessor<SdtProgressState | undefined>
  dismissSdtProgress: () => void
  // testagent_change end

  // Todos for current session
  todos: Accessor<TodoItem[]>

  // Pending permission requests (unscoped — all tracked sessions)
  permissions: Accessor<PermissionRequest[]>
  respondingPermissions: Accessor<Set<string>>

  // Pending question requests (unscoped — all tracked sessions)
  questions: Accessor<QuestionRequest[]>
  questionErrors: Accessor<Set<string>>
  suggestions: Accessor<SuggestionRequest[]>
  suggestionErrors: Accessor<Set<string>>
  respondingSuggestions: Accessor<Set<string>>

  // Scoped permissions/questions — filtered to a session's family (self + subagents)
  scopedPermissions: (sessionID: string | undefined) => PermissionRequest[]
  scopedQuestions: (sessionID: string | undefined) => QuestionRequest[]
  scopedSuggestions: (sessionID: string | undefined) => SuggestionRequest[]

  // Model selection (global, extension-lifetime)
  selected: Accessor<ModelSelection | null>
  selectModel: (providerID: string, modelID: string) => void
  hasModelOverride: Accessor<boolean>
  clearModelOverride: () => void

  // Cost and context usage for the current session
  costBreakdown: Accessor<Array<{ label: string; cost: number }>>
  contextUsage: Accessor<ContextUsage | undefined>
  familyTokens: Accessor<FamilyTokens | undefined>
  familyTiming: Accessor<TimingInfo | undefined>
  turnTiming: (start: number, end: number) => number | undefined

  // Skills loaded from the CLI backend
  skills: Accessor<SkillInfo[]>
  refreshSkills: () => void
  removeSkill: (location: string) => void

  // Agent/mode selection (per-session)
  agents: Accessor<AgentInfo[]>
  allAgents: Accessor<AgentInfo[]>
  removeMode: (name: string) => void
  removeMcp: (name: string) => void

  // MCP server status (runtime connect/disconnect)
  mcpStatus: Accessor<Record<string, McpStatusEntry>>
  mcpLoading: Accessor<string | null>
  connectMcp: (name: string) => void
  disconnectMcp: (name: string) => void
  refreshMcpStatus: () => void
  selectedAgent: Accessor<string>
  selectAgent: (name: string) => void
  getSessionAgent: (sessionID: string) => string
  getSessionModel: (sessionID: string) => ModelSelection | null
  setSessionModel: (sessionID: string, providerID: string, modelID: string) => void
  setSessionAgent: (sessionID: string, name: string) => void

  // Thinking variant for the selected model
  variantList: () => string[]
  currentVariant: () => string | undefined
  selectVariant: (value: string) => void

  // Enable-thinking toggle for a provider
  enableThinkings: () => Record<string, boolean>
  isThinkingEnabledForProvider: (providerID?: string) => boolean
  toggleThinkingForProvider: (providerID: string) => void

  // Model favorites
  favoriteModels: Accessor<ModelSelection[]>
  toggleFavorite: (providerID: string, modelID: string) => void

  // Revert/undo state for the current session
  revert: Accessor<SessionInfo["revert"]>
  revertedCount: Accessor<number>
  summary: Accessor<SessionInfo["summary"]>

  // Live worktree diff stats (polled from CLI backend)
  worktreeStats: Accessor<{ files: number; additions: number; deletions: number } | undefined>

  // testagent_change start - 检查点重置确认状态
  revertConfirm: Accessor<string | null>
  requestRevert: (messageID: string) => void
  cancelRevert: () => void
  confirmRevert: () => void
  // testagent_change end

  // Actions
  revertSession: (messageID: string) => void
  unrevertSession: () => void
  addOptimistic: (sid: string, messageID: string, text: string, files?: FileAttachment[]) => void
  sendMessage: (text: string, providerID?: string, modelID?: string, files?: FileAttachment[], draftID?: string) => void
  sendCommand: (
    command: string,
    args: string,
    providerID?: string,
    modelID?: string,
    files?: FileAttachment[],
    draftID?: string,
  ) => void
  continueTask: () => void // testagent_change - 添加继续任务方法
  replayStep: (
    messageID: string,
    partID: string,
    snapshot?: string,
    mode?: "tools" | "loop" | "live",
    span?: "step" | "rest",
    extra?: {
      prompt?: string
      note?: string
      script?: {
        text?: string
        tools: Array<{ tool: string; callID: string; input: Record<string, unknown> }>
      }
    },
  ) => void
  abort: (sessionID?: string, scope?: "session" | "tree") => void
  compact: () => void
  respondToPermission: (
    permissionId: string,
    response: "once" | "always" | "reject",
    approvedAlways: string[],
    deniedAlways: string[],
  ) => void
  replyToQuestion: (requestID: string, answers: string[][]) => void
  rejectQuestion: (requestID: string) => void
  acceptSuggestion: (requestID: string, index: number) => void
  dismissSuggestion: (requestID: string) => void
  createSession: () => void
  clearCurrentSession: () => void
  loadSessions: () => void
  loadOlderMessages: () => boolean
  selectSession: (id: string) => void
  deleteSession: (id: string) => void
  renameSession: (id: string, title: string) => void
  syncSession: (sessionID: string) => void

  // Cloud session preview
  cloudPreviewId: Accessor<string | null>
  selectCloudSession: (cloudSessionId: string) => void
  // testagent_change start - local archive preview is read-only and distinct from SaaS import-then-send
  archivePreview: Accessor<{ key: string; sessionID: string } | null>
  selectArchivePreview: (key: string, archive: CloudArchiveData) => void
  clearArchivePreview: () => void
  // testagent_change end
  draftSessionID: Accessor<string | undefined>
  setDraftSessionID: (id: string | undefined) => void
}

export const SessionContext = createContext<SessionContextValue>()

export const SessionProvider: ParentComponent = (props) => {
  const vscode = useVSCode()
  const server = useServer()
  const provider = useProvider()
  const { config } = useConfig()
  const language = useLanguage()

  // Current session ID
  const [currentSessionID, setCurrentSessionID] = createSignal<string | undefined>()
  const [draftSessionID, setDraftSessionID] = createSignal<string | undefined>()

  // Per-session status map — keyed by sessionID
  const [statusMap, setStatusMap] = createStore<Record<string, SessionStatusInfo>>({})
  const [busySinceMap, setBusySinceMap] = createStore<Record<string, number>>({})

  const idle: SessionStatusInfo = { type: "idle" }

  // Derived accessors for the current session (backwards compatible)
  const statusInfo = () => {
    const id = currentSessionID()
    return id ? (statusMap[id] ?? idle) : idle
  }
  const status = () => statusInfo().type as SessionStatus
  const busySince = () => {
    const id = currentSessionID()
    return id ? busySinceMap[id] : undefined
  }

  // True when any tracked session is in "busy" state
  const anyBusy = createMemo(() => {
    for (const info of Object.values(statusMap)) {
      if (info.type === "busy") return true
    }
    return false
  })

  const [loading, setLoading] = createSignal(false)
  const [loaded, setLoaded] = createSignal<Set<string>>(new Set())
  const [pages, setPages] = createStore<Record<string, MessagePageState>>({})

  // Parts stash: holds parts from messagesLoaded outside the reactive store
  // until a VscodeSessionTurn is rendered by the virtualizer and calls
  // hydrateParts(). This avoids writing parts for off-screen messages into
  // the store, which would trigger expensive DOM work for invisible content.
  const stash = new PartStash()

  // Pending permissions
  const [permissions, setPermissions] = createSignal<PermissionRequest[]>([])

  // Permission IDs that have been responded to but not yet confirmed by the server
  const [respondingPermissions, setRespondingPermissions] = createSignal<Set<string>>(new Set())

  // Pending permission start times; completed waits are persisted on message.time.permissionWait
  const permissionStartTimes = new Map<string, number>()

  // Pending questions
  const [questions, setQuestions] = createSignal<QuestionRequest[]>([])

  // Tracks question IDs that failed so the UI can reset sending state
  const [questionErrors, setQuestionErrors] = createSignal<Set<string>>(new Set())
  const [suggestions, setSuggestions] = createSignal<SuggestionRequest[]>([])
  const [suggestionErrors, setSuggestionErrors] = createSignal<Set<string>>(new Set())
  const [respondingSuggestions, setRespondingSuggestions] = createSignal<Set<string>>(new Set())

  // Tracks whether the user has explicitly set a model override per agent (to
  // prevent the default-sync effect from overwriting it).
  const [userSetAgents, setUserSetAgents] = createSignal<Record<string, boolean>>({})

  // Agents (modes) loaded from the CLI backend
  const [agents, setAgents] = createSignal<AgentInfo[]>([])
  const [allAgents, setAllAgents] = createSignal<AgentInfo[]>([])
  const [defaultAgent, setDefaultAgent] = createSignal("code")

  // Skills loaded from the CLI backend
  const [skills, setSkills] = createSignal<SkillInfo[]>([])

  const removeMode = (name: string) => {
    setAgents((prev) => prev.filter((a) => a.name !== name))
    // setAllAgents((prev) => prev.filter((a) => a.name !== name))

    // Clear stale selections so selectedAgentName() falls back to the default
    if (pendingAgentSelection() === name) {
      setPendingAgentSelection(null)
    }
    setStore(
      "agentSelections",
      produce((selections) => {
        for (const sid of Object.keys(selections)) {
          if (selections[sid] === name) delete selections[sid]
        }
      }),
    )

    vscode.postMessage({ type: "removeMode", name })
  }

  const removeMcp = (name: string) => {
    vscode.postMessage({ type: "removeMcp", name })
  }

  // MCP runtime status
  const [mcpStatus, setMcpStatus] = createSignal<Record<string, McpStatusEntry>>({})
  const [mcpLoading, setMcpLoading] = createSignal<string | null>(null)

  const connectMcp = (name: string) => {
    if (mcpLoading()) return
    if (!server.isConnected()) return
    setMcpLoading(name)
    vscode.postMessage({ type: "connectMcp", name })
  }

  const disconnectMcp = (name: string) => {
    if (mcpLoading()) return
    if (!server.isConnected()) return
    setMcpLoading(name)
    vscode.postMessage({ type: "disconnectMcp", name })
  }

  const refreshMcpStatus = () => {
    vscode.postMessage({ type: "requestMcpStatus" })
  }

  // Pending agent selection for before a session exists
  const [pendingAgentSelection, setPendingAgentSelection] = createSignal<string | null>(null)

  // Cloud session preview state
  const [cloudPreviewId, setCloudPreviewId] = createSignal<string | null>(null)
  // testagent_change start - selected local archive uses a synthetic read-only session identity
  const [archivePreview, setArchivePreview] = createSignal<{ key: string; sessionID: string } | null>(null)
  const [archiveBackup, setArchiveBackup] = createSignal<ArchivePreviewBackup>()
  const isArchiveSession = (id?: string) => {
    const preview = archivePreview()
    if (!preview) return false
    return (id ?? currentSessionID()) === preview.sessionID
  }
  // testagent_change end

  // Live worktree diff stats from extension polling
  const [worktreeStats, setWorktreeStats] = createSignal<
    { files: number; additions: number; deletions: number } | undefined
  >()

  // Tracks optimistic messageIDs that haven't been confirmed by the server yet.
  // Prevents handleMessagesLoaded from wiping them when it replaces the array.
  const pendingOptimistic = new Map<string, Set<string>>()

  // Sessions the extension created for one of our placeholder tabs. Their first
  // load must merge rather than replace — the command echo and the SDT cards
  // live only in this webview, so a backend snapshot would drop them.
  const locallyCreated = new Set<string>()

  // Store for sessions, messages, parts, todos, modelSelections, agentSelections
  const [store, setStore] = createStore<SessionStore>({
    sessions: {},
    messages: {},
    parts: {},
    todos: {},
    modelSelections: {},
    sessionOverrides: {},
    agentSelections: {},
    variantSelections: {},
    enableThinkings: {},
    recentModels: [],
    favoriteModels: [],
    sdtProgress: {}, // testagent_change start 增加sdt进度卡片
    dismissedSdtRuns: new Set(), // testagent_change - 记录被关闭的 runID
  })

  // testagent_change start 增加sdt进度卡片
  const sdtProgress = () => {
    const id = currentSessionID()
    if (!id) return undefined

    const progress = store.sdtProgress[id]
    // 如果该 runID 已被用户关闭，返回 undefined（不显示面板）
    if (progress && store.dismissedSdtRuns.has(progress.runID)) {
      return undefined
    }
    return progress
  }

  const dismissSdtProgress = () => {
    const id = currentSessionID()
    if (!id) return

    const progress = store.sdtProgress[id]
    if (progress) {
      setStore("dismissedSdtRuns", (prev) => new Set([...prev, progress.runID]))
    }
  }
  // testagent_change end
  // Per-session agent selection
  const selectedAgentName = createMemo<string>(() => {
    const sessionID = currentSessionID()
    if (sessionID) {
      return store.agentSelections[sessionID] ?? defaultAgent()
    }
    return pendingAgentSelection() ?? defaultAgent()
  })

  const agentNames = createMemo(() => new Set(agents().map((agent) => agent.name)))

  /** Per-mode model from config (e.g. config.agent.code.model). */
  function getModeModel(agentName: string): ModelSelection | null {
    return parseModelString(config().agent?.[agentName]?.model)
  }

  /** Global default model from config (config.model). */
  function getGlobalModel(): ModelSelection | null {
    return parseModelString(config().model)
  }

  function resolveModel(agentName: string, override?: ModelSelection | null): ModelSelection | null {
    return resolveModelSelection({
      providers: provider.providers(),
      connected: provider.connected(),
      defaults: provider.defaults(),
      override,
      mode: getModeModel(agentName),
      global: getGlobalModel(),
      recent: store.recentModels,
      fallback: KILO_AUTO,
    })
  }

  // Keep model selection in sync with provider/mode default until the user
  // explicitly overrides it.
  createEffect(() => {
    const agentName = selectedAgentName()
    if (userSetAgents()[agentName]) return
    const sel = resolveModel(agentName)
    setStore("modelSelections", agentName, sel)
  })

  // Global model selection per agent/mode
  // Precedence: per-session override > user override > per-mode config > global config model > VS Code default > kilo-auto/free
  // Each candidate is validated against the provider catalog; invalid models fall through.
  const selected = createMemo<ModelSelection | null>(() => {
    const sid = currentSessionID()
    if (sid) {
      const session = store.sessionOverrides[sid]
      if (session) return session
    }
    const agentName = selectedAgentName()
    return resolveModel(agentName, store.modelSelections[agentName])
  })

  function pushRecent(selection: ModelSelection) {
    const key = `${selection.providerID}/${selection.modelID}`
    const filtered = store.recentModels.filter((r) => `${r.providerID}/${r.modelID}` !== key)
    const updated = [selection, ...filtered].slice(0, RECENT_LIMIT)
    setStore("recentModels", updated)
    vscode.postMessage({ type: "persistRecents", recents: updated })
  }

  function applyModel(agentName: string, selection: ModelSelection) {
    pushRecent(selection)
    // Always remember the per-mode model choice so switching modes restores
    // the last-used model (mirrors CLI TUI's model.json behavior).
    setUserSetAgents((prev) => ({ ...prev, [agentName]: true }))
    setStore("modelSelections", agentName, selection)
    // Persist to model.json via the extension host
    vscode.postMessage({
      type: "persistModelSelection",
      agent: agentName,
      providerID: selection.providerID,
      modelID: selection.modelID,
    })
    const sid = currentSessionID()
    if (sid) {
      setStore("sessionOverrides", sid, selection)
    }
  }

  function selectModel(providerID: string, modelID: string) {
    applyModel(selectedAgentName(), { providerID, modelID })
    // const sid = currentSessionID()
    // if (sid) {
    //   setStore("messages", sid, (msgs = []) => msgs.filter((m) => !m.error))
    // }
  }

  /** The config/default model for the current mode (what settings says). */
  const configModel = createMemo<ModelSelection | null>(() => {
    const agentName = selectedAgentName()
    return resolveModel(agentName)
  })

  /** True when the active model differs from what the config dictates. */
  const hasModelOverride = createMemo<boolean>(() => {
    const sel = selected()
    const cfg = configModel()
    if (!sel || !cfg) return false
    return sel.providerID !== cfg.providerID || sel.modelID !== cfg.modelID
  })

  /** Clear the per-mode model override, falling back to config default. */
  function clearModelOverride() {
    const agentName = selectedAgentName()
    setUserSetAgents((prev) => {
      const next = { ...prev }
      delete next[agentName]
      return next
    })
    setStore(
      "modelSelections",
      produce((selections) => {
        delete selections[agentName]
      }),
    )
    // Clear from model.json via extension host
    vscode.postMessage({ type: "clearModelSelection", agent: agentName })
    // Also clear per-session override so the session falls back to config default
    const sid = currentSessionID()
    if (sid) {
      setStore(
        "sessionOverrides",
        produce((overrides) => {
          delete overrides[sid]
        }),
      )
    }
  }

  // Handle agentsLoaded immediately (not in onMount) so we never miss
  // the initial push that arrives before the DOM mounts. This mirrors the
  // pattern used by ProviderProvider for providersLoaded.
  const unsubAgents = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type !== "agentsLoaded") {
      return
    }
    setAgents(message.agents)
    setAllAgents(message.allAgents ?? message.agents)
    setDefaultAgent(message.defaultAgent)

    const names = new Set(message.agents.map((a) => a.name))

    // Reset pending selection if the agent no longer exists (e.g. after org switch)
    const pending = pendingAgentSelection()
    if (!pending || !names.has(pending)) {
      setPendingAgentSelection(message.defaultAgent)
    }

    // Clear per-session selections that reference a mode no longer available
    setStore(
      "agentSelections",
      produce((selections) => {
        for (const sid of Object.keys(selections)) {
          if (selections[sid] && !names.has(selections[sid]!)) delete selections[sid]
        }
      }),
    )

    // Rescan already-loaded message history so sessions whose messagesLoaded
    // arrived before agentsLoaded (and therefore got no agent selection) are
    // backfilled now that we know the valid agent names.
    batch(() => {
      for (const [sid, msgs] of Object.entries(store.messages)) {
        if (store.agentSelections[sid]) continue
        const agent = resolveSessionAgent(msgs, names)
        if (agent) setStore("agentSelections", sid, agent)
      }
    })
  })

  // Request agents immediately; if the extension's httpClient is not yet ready,
  // extensionDataReady will fire once initialization completes and we retry once.
  vscode.postMessage({ type: "requestAgents" })

  // Skills loaded from the CLI backend
  const unsubSkills = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type === "skillsLoaded") {
      setSkills(message.skills)
    }
  })

  const refreshSkills = () => {
    vscode.postMessage({ type: "requestSkills" })
  }

  const removeSkill = (location: string) => {
    setSkills((prev) => prev.filter((s) => s.location !== location))
    vscode.postMessage({ type: "removeSkill", location })
  }

  // Handle permission events immediately (not in onMount) so we never miss
  // the first permission request that may arrive before the DOM mounts.
  // This matches the pattern already used for agentsLoaded and skillsLoaded.
  const unsubPermissions = vscode.onMessage((message: ExtensionMessage) => {
    switch (message.type) {
      case "permissionRequest":
        handlePermissionRequest(message.permission)
        break
      case "permissionResolved":
        handlePermissionResolved(message.permissionID)
        break
      case "permissionError":
        handlePermissionError(message.permissionID)
        break
    }
  })
  onCleanup(unsubPermissions)

  // MCP status loaded from CLI backend
  const unsubMcpStatus = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type === "mcpStatusLoaded") {
      setMcpStatus(message.status)
      setMcpLoading(null)
    }
  })

  // Request MCP status immediately; retry once on extensionDataReady if still missing.
  vscode.postMessage({ type: "requestMcpStatus" })

  const fallback = setTimeout(() => {
    if (agents().length === 0) vscode.postMessage({ type: "requestAgents" })
    if (Object.keys(mcpStatus()).length === 0) vscode.postMessage({ type: "requestMcpStatus" })
  }, 3000)

  const unsubReady = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type !== "extensionDataReady") return
    unsubReady()
    clearTimeout(fallback)
    if (agents().length === 0) vscode.postMessage({ type: "requestAgents" })
    if (Object.keys(mcpStatus()).length === 0) vscode.postMessage({ type: "requestMcpStatus" })
  })

  onCleanup(() => {
    unsubAgents()
    unsubSkills()
    unsubMcpStatus()
    unsubReady()
    clearTimeout(fallback)
  })

  // Variant (thinking effort) selection — keyed by "providerID/modelID"
  const variantKey = (sel: ModelSelection) => `${sel.providerID}/${sel.modelID}`

  const variantList = () => {
    const sel = selected()
    if (!sel) return []
    const model = provider.findModel(sel)
    if (!model?.variants) return []
    return Object.keys(model.variants)
  }

  const currentVariant = () => {
    const sel = selected()
    if (!sel) return undefined
    const list = variantList()
    if (list.length === 0) return undefined
    const stored = store.variantSelections[variantKey(sel)]
    return stored && list.includes(stored) ? stored : list[0]
  }

  const selectVariant = (value: string) => {
    const sel = selected()
    if (!sel) return
    const key = variantKey(sel)
    setStore("variantSelections", key, value)
    vscode.postMessage({ type: "persistVariant", key, value })
  }

  // Load persisted variants from extension globalState
  const unsubVariants = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type !== "variantsLoaded") return
    for (const [k, v] of Object.entries(message.variants)) {
      setStore("variantSelections", k, v)
    }
  })

  vscode.postMessage({ type: "requestVariants" })

  onCleanup(unsubVariants)

  const enableThinkings = () => store.enableThinkings

  const isThinkingEnabledForProvider = (providerID?: string) => enableThinkings()[providerID ?? ""] !== false

  const toggleThinkingForProvider = (providerID: string) => {
    const current = enableThinkings()[providerID] !== false
    setStore("enableThinkings", providerID, !current)
    vscode.postMessage({ type: "persistEnableThinking", key: providerID, enabled: !current })
  }

  const unsubEnableThinkings = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type !== "enableThinkingsLoaded") return
    setStore("enableThinkings", reconcile(message.enableThinkings))
  })

  vscode.postMessage({ type: "requestEnableThinkings" })

  onCleanup(unsubEnableThinkings)

  // Load persisted per-mode model selections from model.json via extension host.
  // Uses replace semantics so a reset (empty payload) clears old entries.
  const unsubSelections = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type !== "modelSelectionsLoaded") return
    setStore("modelSelections", reconcile(message.selections))
    const flags: Record<string, boolean> = {}
    for (const name of Object.keys(message.selections)) {
      flags[name] = true
    }
    setUserSetAgents(flags)
  })
  vscode.postMessage({ type: "requestModelSelections" })
  onCleanup(unsubSelections)

  // Load persisted recent models from extension globalState
  const unsubRecents = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type !== "recentsLoaded") return
    setStore("recentModels", message.recents)
  })
  vscode.postMessage({ type: "requestRecents" })
  onCleanup(unsubRecents)

  // Load persisted favorite models from extension globalState
  const unsubFavorites = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type !== "favoritesLoaded") return
    setStore("favoriteModels", message.favorites)
  })
  vscode.postMessage({ type: "requestFavorites" })
  onCleanup(unsubFavorites)

  function handleError(message: Extract<ExtensionMessage, { type: "error" }>) {
    if (!message.sessionID || message.sessionID === currentSessionID()) setLoading(false)
    if (message.sessionID) patchPage(message.sessionID, { loadingInitial: false, loadingOlder: false })
  }

  function toggleFavorite(providerID: string, modelID: string) {
    const key = `${providerID}/${modelID}`
    const idx = store.favoriteModels.findIndex((f) => `${f.providerID}/${f.modelID}` === key)
    const updated =
      idx >= 0 ? store.favoriteModels.filter((_, i) => i !== idx) : [...store.favoriteModels, { providerID, modelID }]
    const action = idx >= 0 ? "remove" : "add"
    setStore("favoriteModels", updated)
    vscode.postMessage({ type: "toggleFavorite", action, providerID, modelID })
  }

  function handleStreamMessage(message: ExtensionMessage): boolean {
    if (message.type === "partUpdated") {
      handlePartUpdated(message.sessionID, message.messageID, message.part, message.delta)
      return true
    }

    if (message.type === "partsUpdated") {
      batch(() => {
        for (const update of message.updates) {
          handlePartUpdated(update.sessionID, update.messageID, update.part, update.delta)
        }
      })
      return true
    }

    return false
  }
  // testagent_change start 增加sdt进度卡片
  function handleSdtMessage(
    message: Extract<ExtensionMessage, { type: "sdt.started" | "sdt.progress" | "sdt.finished" }>,
  ): void {
    if (message.type === "sdt.started") {
      // 新任务开始时，清除该 session 的关闭标记
      const oldProgress = store.sdtProgress[message.sessionID]
      if (oldProgress) {
        setStore("dismissedSdtRuns", (prev) => {
          const next = new Set(prev)
          next.delete(oldProgress.runID)
          return next
        })
      }

      setStore("sdtProgress", message.sessionID, {
        sessionID: message.sessionID,
        runID: message.runID,
        taskName: message.taskName,
        branch: null,
        status: "starting",
        sequence: 0,
        startedAt: message.startedAt,
        totalCount: 0,
        completedCount: 0,
        percent: 0,
        currentStageID: null,
        currentStageIndex: null,
        stages: [],
        nextHint: null,
        exceptionHint: null,
        errorMessage: null,
        detail: null,
      })
      return
    }

    const current = store.sdtProgress[message.sessionID]
    if (message.type === "sdt.progress") {
      if (current && current.runID === message.runID && message.sequence <= current.sequence) return
      const completedCount =
        message.completedCount ||
        message.stages.filter((stage) => stage.status === "completed" || stage.status === "skipped").length
      const totalCount = message.totalCount || message.stages.length
      setStore("sdtProgress", message.sessionID, {
        sessionID: message.sessionID,
        runID: message.runID,
        taskName: message.taskName,
        branch: message.branch ?? null,
        status: "running",
        sequence: message.sequence,
        startedAt: current?.runID === message.runID ? current.startedAt : Date.now(),
        totalCount,
        completedCount,
        percent: message.percent,
        currentStageID: message.currentStageID,
        currentStageIndex: message.currentStageIndex,
        stages: message.stages,
        nextHint: message.nextHint,
        exceptionHint: message.exceptionHint,
        errorMessage: message.errorMessage,
        detail: null,
      })
      return
    }

    if (!current || current.runID !== message.runID) return
    const finishedCompletedCount = Number.isFinite(message.completedCount) ? message.completedCount : 0
    const finishedTotalCount = Number.isFinite(message.totalCount) ? message.totalCount : 0
    const finishedPercent = Number.isFinite(message.percent) ? message.percent : 0
    const completedCount = Math.max(current.completedCount, finishedCompletedCount)
    const totalCount = Math.max(current.totalCount, finishedTotalCount, message.stages.length)
    const stages = message.stages.length > 0 ? message.stages : current.stages
    const percent = Math.max(current.percent, finishedPercent)
    setStore("sdtProgress", message.sessionID, {
      ...current,
      status: message.status,
      finishedAt: message.finishedAt,
      taskName: message.taskName || current.taskName,
      totalCount,
      completedCount,
      percent,
      currentStageID: message.currentStageID ?? current.currentStageID,
      currentStageIndex: message.currentStageIndex ?? current.currentStageIndex,
      stages,
      errorMessage: message.errorMessage ?? message.detail ?? current.errorMessage,
      detail: message.detail ?? current.detail,
    })
  }
  // testagent_change end

  function handleExtensionMessage(message: ExtensionMessage): void {
    const archive = archivePreview()
    if (archive && archiveEventTargets(message, archive.sessionID)) return
    handleSessionExtensionMessage(message)
  }

  function handleSessionExtensionMessage(message: ExtensionMessage): void {
    // testagent_change start 增加sdt进度卡片
    if (message.type === "sdt.started" || message.type === "sdt.progress" || message.type === "sdt.finished") {
      handleSdtMessage(message)
      return
    }
    // testagent_change end

    // Route suggestion messages (extracted to stay within complexity limit)
    routeSuggestionMessage(message)
    if (handleStreamMessage(message)) return
    switch (message.type) {
      case "sessionCreated":
        handleSessionCreated(message.session, message.draftID)
        break

      case "messagesLoaded":
        handleMessagesLoaded(message.sessionID, message.messages, {
          mode: message.mode,
          cursor: message.cursor,
          hasMore: message.hasMore,
        })
        break

      case "messageCreated":
        handleMessageCreated(message.message)
        break

      case "sessionStatus":
        handleSessionStatus(message.sessionID, message.status, message.attempt, message.message, message.next)
        break

      case "todoUpdated":
        handleTodoUpdated(message.sessionID, message.items)
        break

      case "questionRequest":
        handleQuestionRequest(message.question)
        break

      case "questionResolved":
        handleQuestionResolved(message.requestID)
        break

      case "questionError":
        handleQuestionError(message.requestID)
        break

      case "clearPendingPrompts":
        setPermissions([])
        setQuestions([])
        setSuggestions([])
        setRespondingPermissions(new Set<string>())
        setSuggestionErrors(new Set<string>())
        setRespondingSuggestions(new Set<string>())
        break

      case "sessionsLoaded":
        handleSessionsLoaded(message.sessions, message.preserveSessionIds)
        break

      case "sessionUpdated":
        setStore("sessions", message.session.id, message.session)
        break

      case "sessionDeleted":
        handleSessionDeleted(message.sessionID)
        break

      case "messageRemoved":
        handleMessageRemoved(message.sessionID, message.messageID)
        break

      case "sessionError": {
        // Skip AbortError and MessageAbortedError (user-initiated abort is not an error)
        const isAbortError =
          message.error?.name === "MessageAbortedError" || (message.error?.name as string) === "AbortError"
        if (isAbortError) break
        const sid = message.sessionID ?? currentSessionID()
        if (!sid) break
        // Find the last user message in this session to use as parentID
        const msgs = store.messages[sid] ?? []
        const parent = [...msgs].reverse().find((m) => m.role === "user")
        const errorMsg: Message = {
          id: Identifier.ascending("message"),
          sessionID: sid,
          role: "assistant",
          createdAt: new Date().toISOString(),
          parentID: parent?.id,
          error: message.error,
        }
        handleMessageCreated(errorMsg)
        break
      }

      case "error":
        handleError(message)
        break

      case "sendMessageFailed":
        handleSendMessageFailed(message as unknown as SendMessageFailedMessage)
        break

      case "cloudSessionDataLoaded":
        handleCloudSessionDataLoaded(message.cloudSessionId, message.title, message.messages)
        break

      case "cloudSessionImported":
        handleCloudSessionImported(message.cloudSessionId, message.session)
        break

      case "cloudSessionImportFailed":
        setCloudPreviewId(null)
        setCurrentSessionID(undefined)
        setLoading(false)
        showToast({
          variant: "error",
          title: language.t("session.cloud.import.failed") ?? "Failed to import cloud session",
          description: message.error,
        })
        console.error("[TestAgent New] Cloud session import failed:", message.error)
        break

      case "worktreeStatsLoaded":
        setWorktreeStats({ files: message.files, additions: message.additions, deletions: message.deletions })
        break
    }
  }

  // Handle messages from extension
  onMount(() => {
    const unsubscribe = vscode.onMessage(handleExtensionMessage)
    onCleanup(unsubscribe)
  })

  // Event handlers
  function handleSessionCreated(session: SessionInfo, draftID?: string) {
    batch(() => {
      // A draftID means the extension created this session for our placeholder
      // tab, so the backend has never seen the transcript we are about to write.
      if (draftID) locallyCreated.add(session.id)

      setStore("sessions", session.id, session)

      // Only initialize messages if none exist yet — a cloud session import
      // (handleCloudSessionImported) may have already populated messages for
      // this session ID. The SSE session.created event can race with the
      // cloudSessionImported message, and wiping to [] causes a flash of
      // the empty/welcome screen.
      if (!store.messages[session.id]?.length) {
        setStore("messages", session.id, [])
      }

      // Transfer pending agent selection to the new session
      const pendingAgent = pendingAgentSelection()
      if (pendingAgent && !store.agentSelections[session.id]) {
        setStore("agentSelections", session.id, pendingAgent)
        setPendingAgentSelection(null)
      }

      const active = currentSessionID()
      const draft = draftSessionID()
      if (!draftID || draft === draftID || active === draftID) {
        setCurrentSessionID(session.id)
        setDraftSessionID(session.id)
      }
    })
  }

  function patchPage(sessionID: string, patch: Partial<MessagePageState>) {
    setPages(sessionID, { ...(pages[sessionID] ?? emptyPageState), ...patch })
  }

  function mergeMessages(current: Message[], incoming: Message[], mode: Exclude<MessageLoadMode, "focus">) {
    if (mode === "reconcile") {
      // Tail reconcile: incoming is the authoritative newest-N snapshot.
      // Local state may already hold some of those IDs and may also hold
      // newer optimistic entries created after the fetch was taken. Merge
      // by id (server wins on collision) then sort by createdAt so new
      // server messages land in the right position and optimistic tail
      // entries stay at the end.
      const byId = new Map<string, Message>()
      for (const msg of current) byId.set(msg.id, msg)
      for (const msg of incoming) byId.set(msg.id, msg)
      return [...byId.values()].sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
    }
    const seen = new Set<string>()
    const source = mode === "prepend" ? [...incoming, ...current] : incoming
    return source.filter((msg) => {
      if (seen.has(msg.id)) return false
      seen.add(msg.id)
      return true
    })
  }

  function withPending(sessionID: string, messages: Message[]) {
    const pending = pendingOptimistic.get(sessionID)
    if (!pending || pending.size === 0) return messages
    const ids = new Set(messages.map((msg) => msg.id))
    const current = store.messages[sessionID] ?? []
    const orphans = current.filter((msg) => pending.has(msg.id) && !ids.has(msg.id))
    return [...messages, ...orphans]
  }

  // Cheap shape check: same ids in same order AND same part counts per message.
  // Short-circuits reconcile when the server snapshot matches local state
  // (the common case — SSE didn't actually miss anything), avoiding the
  // 80 setStore("parts", ...) calls per session switch.
  function sameReconcileShape(current: Message[], incoming: Message[]): boolean {
    if (current.length !== incoming.length) return false
    for (let i = 0; i < incoming.length; i++) {
      const c = current[i]!
      const n = incoming[i]!
      if (c.id !== n.id) return false
      if ((c.parts?.length ?? 0) !== (n.parts?.length ?? 0)) return false
    }
    return true
  }

  function handleMessagesLoaded(
    sessionID: string,
    messages: Message[],
    input: { mode?: Exclude<MessageLoadMode, "focus">; cursor?: string; hasMore?: boolean } = {},
  ) {
    const mode = input.mode ?? "replace"
    const reset = mode === "prepend"

    // Reconcile fast-path: if the tail matches local state shape-wise, every
    // message+part-count already agrees with the server. Skip the reactive
    // store churn entirely — virtualizer and rendering stay untouched.
    if (mode === "reconcile" && sameReconcileShape(store.messages[sessionID] ?? [], messages)) {
      // A FIRST load can also arrive as reconcile: selectSession sends "focus"
      // for locally-created sessions and the extension converts it. The early
      // return used to skip setLoading(false)/setLoaded, leaving the chat
      // spinner stuck forever while SSE kept the transcript updating. Terminate
      // any pending first load here too — for background reconciles of already
      // loaded sessions these writes are no-ops.
      batch(() => {
        setLoaded((prev) => {
          if (prev.has(sessionID)) return prev
          const next = new Set(prev)
          next.add(sessionID)
          return next
        })
        if (sessionID === currentSessionID()) setLoading(false)
        // A true first load (initialLoaded not yet set) must also adopt the
        // pagination cursor — the selectSession patch had reset hasMore/before,
        // and nothing else would ever enable "load earlier" for this session.
        const firstLoad = !(pages[sessionID] ?? emptyPageState).initialLoaded
        patchPage(sessionID, {
          initialLoaded: true,
          loadingInitial: false,
          lastMutation: "update",
          ...(firstLoad && input.cursor ? { before: input.cursor, hasMore: input.hasMore ?? true } : {}),
        })
      })
      return
    }

    batch(() => {
      setLoaded((prev) => {
        if (prev.has(sessionID)) return prev
        const next = new Set(prev)
        next.add(sessionID)
        return next
      })
      if (sessionID === currentSessionID()) setLoading(false)

      const current = store.messages[sessionID] ?? []
      const merged =
        mode === "prepend" || mode === "reconcile"
          ? mergeMessages(current, messages, mode)
          : withPending(sessionID, messages)
      // "replace" mode (session switch): assign directly — reconcile's O(n)
      // diff is unnecessary when the entire list is new, and its reactive
      // proxy creation for each message object dominated the trace (~900ms).
      // "prepend" / "reconcile": reconcile to preserve existing proxies.
      if (mode === "replace") {
        setStore("messages", sessionID, merged)
      } else {
        setStore("messages", sessionID, reconcile(merged, { key: "id" }))
      }

      for (const msg of messages) {
        if (!msg.parts || msg.parts.length === 0) continue
        if (mode === "reconcile" && store.parts[msg.id]) {
          // Reconcile on a message already hydrated into the reactive store:
          // write parts directly so visible turns pick up the server-
          // authoritative state immediately instead of waiting for the
          // virtualizer to re-render.
          setStore("parts", msg.id, reconcile(msg.parts, { key: "id" }))
          stash.remove(msg.id)
        } else {
          // Stash parts outside the reactive store — they'll be hydrated
          // on demand when the virtualizer renders the corresponding turn.
          stash.put(msg.id, msg.parts)
        }
      }

      // "reconcile" is a background tail refresh, not a page navigation —
      // preserve the existing pagination cursor/hasMore so "load earlier"
      // keeps working.
      if (mode === "reconcile") {
        // Also end a pending first load (focus→reconcile): loadingInitial gates
        // loadOlderMessages, and leaving it set forever blocks "load earlier"
        // for locally-created sessions. A true first load additionally adopts
        // the pagination cursor — background reconciles keep preserving it.
        const firstLoad = !(pages[sessionID] ?? emptyPageState).initialLoaded
        patchPage(sessionID, {
          initialLoaded: true,
          loadingInitial: false,
          lastMutation: "update",
          ...(firstLoad && input.cursor ? { before: input.cursor, hasMore: input.hasMore ?? true } : {}),
        })
      } else {
        setPages(sessionID, {
          initialLoaded: true,
          loadingInitial: false,
          loadingOlder: false,
          before: input.cursor,
          hasMore: input.hasMore ?? Boolean(input.cursor),
          lastMutation: mode,
        })
      }

      const agent = resolveSessionAgent(merged, agentNames())
      if (agent) {
        setStore("agentSelections", sessionID, agent)
      }
    })
    if (reset) requestAnimationFrame(() => patchPage(sessionID, { lastMutation: undefined }))
  }

  function handleMessageCreated(message: Message) {
    // Message confirmed by server — no longer optimistic.
    // Clear placeholder parts so they don't duplicate alongside real parts
    // arriving via individual part.updated events (the server's message.updated
    // SSE event does NOT include parts).
    const pending = pendingOptimistic.get(message.sessionID)
    const wasOptimistic = pending?.has(message.id)
    pending?.delete(message.id)

    if (wasOptimistic) {
      setStore(
        "parts",
        produce((p) => {
          delete p[message.id]
        }),
      )
    }

    const exists = (store.messages[message.sessionID] ?? []).some((msg) => msg.id === message.id)
    setStore("messages", message.sessionID, (msgs = []) => {
      // Check if message already exists (optimistic or update case).
      // Since we now use the same messageID for optimistic and server messages,
      // this naturally handles the optimistic→real transition.
      const idx = msgs.findIndex((m) => m.id === message.id)
      if (idx >= 0) {
        const updated = [...msgs]
        updated[idx] = { ...msgs[idx], ...message }
        return updated
      }
      return [...msgs, message]
    })
    patchPage(message.sessionID, { initialLoaded: true, lastMutation: exists ? "update" : "append" })

    // Sync mode picker from any message role (user or assistant).
    // agentNames() already excludes subagent/hidden agents, so subtask
    // assistant messages (e.g. "task" agent) are silently ignored.
    const agent = message.agent?.trim()
    if (agent && agentNames().has(agent)) {
      setStore("agentSelections", message.sessionID, agent)
    }

    if (message.parts && message.parts.length > 0) {
      stash.remove(message.id)
      setStore("parts", message.id, message.parts)
    }
  }

  function handlePartUpdated(
    sessionID: string | undefined,
    messageID: string | undefined,
    part: Part,
    delta?: PartDelta,
  ) {
    // Get messageID from the part itself if not provided in the message
    const effectiveMessageID = messageID || part.messageID

    if (!effectiveMessageID) {
      console.warn("[testagent] Part updated without messageID:", part.id, part.type)
      return
    }

    if (sessionID) patchPage(sessionID, { lastMutation: "update" })

    // If the stash has parts for this message, hydrate them first so the
    // SSE update merges into the full part list rather than an empty array.
    const stashed = stash.peek(effectiveMessageID)
    if (stashed) {
      stash.remove(effectiveMessageID)
      setStore("parts", effectiveMessageID, stashed)
    }

    setStore(
      "parts",
      produce((parts) => {
        if (!parts[effectiveMessageID]) {
          parts[effectiveMessageID] = []
        }

        const existingIndex = parts[effectiveMessageID].findIndex((p) => p.id === part.id)

        if (existingIndex >= 0) {
          // Update existing part
          const existing = parts[effectiveMessageID][existingIndex]
          if (
            delta?.type === "text-delta" &&
            delta.textDelta &&
            (existing.type === "text" || existing.type === "reasoning")
          ) {
            // Append text delta to text or reasoning parts
            ;(existing as { text: string }).text += delta.textDelta
          } else {
            // Replace entire part
            parts[effectiveMessageID][existingIndex] = part
          }
        } else {
          // Add new part
          parts[effectiveMessageID].push(part)
        }
      }),
    )
  }

  function handleSessionStatus(
    sessionID: string,
    newStatus: SessionStatus,
    attempt?: number,
    message?: string,
    next?: number,
  ) {
    const prev = statusMap[sessionID] ?? { type: "idle" }
    const info: SessionStatusInfo =
      newStatus === "retry"
        ? { type: "retry", attempt: attempt ?? 0, message: message ?? "", next: next ?? 0 }
        : newStatus === "offline"
          ? { type: "offline", message: message ?? "" }
          : { type: newStatus }
    setStatusMap(sessionID, info)
    // Track busy start time
    if (prev.type === "idle" && newStatus !== "idle") {
      setBusySinceMap(sessionID, Date.now())
    }
    if (newStatus === "idle") {
      setBusySinceMap(
        produce((map) => {
          delete map[sessionID]
        }),
      )
      // Session is idle — any remaining pending optimistic IDs are either
      // already confirmed (messageCreated removed them) or orphaned (queued
      // callbacks were dropped on abort). Clean up the tracking set; the
      // messages themselves will be reconciled on the next messagesLoaded.
      pendingOptimistic.delete(sessionID)
    }
  }

  function handlePermissionRequest(permission: PermissionRequest) {
    if (!permissionStartTimes.has(permission.id)) {
      permissionStartTimes.set(permission.id, Date.now())
    }
    setPermissions((prev) => upsertPermission(prev, permission))
  }

  function handlePermissionResolved(permissionID: string) {
    permissionStartTimes.delete(permissionID)
    setPermissions((prev) => prev.filter((p) => p.id !== permissionID))
    setRespondingPermissions((prev) => {
      if (!prev.has(permissionID)) return prev
      const next = new Set(prev)
      next.delete(permissionID)
      return next
    })
  }

  function handlePermissionError(permissionID: string) {
    // Remove from responding set so buttons re-enable (permission prompt is still visible)
    setRespondingPermissions((prev) => {
      if (!prev.has(permissionID)) return prev
      const next = new Set(prev)
      next.delete(permissionID)
      return next
    })
    showToast({
      variant: "error",
      title: language.t("settings.permissions.toast.updateFailed.title"),
    })
  }

  function handleQuestionRequest(question: QuestionRequest) {
    setQuestions((prev) => {
      const idx = prev.findIndex((q) => q.id === question.id)
      if (idx === -1) return [...prev, question]
      const next = prev.slice()
      next[idx] = question
      return next
    })
  }

  function handleQuestionResolved(requestID: string) {
    setQuestions((prev) => prev.filter((q) => q.id !== requestID))
    setQuestionErrors((prev) => {
      const next = new Set(prev)
      next.delete(requestID)
      return next
    })
  }

  function handleQuestionError(requestID: string) {
    setQuestionErrors((prev) => new Set(prev).add(requestID))
  }

  function handleSuggestionRequest(suggestion: SuggestionRequest) {
    setSuggestions((prev) => {
      const idx = prev.findIndex((item) => item.id === suggestion.id)
      if (idx === -1) return [...prev, suggestion]
      const next = prev.slice()
      next[idx] = suggestion
      return next
    })
  }

  function handleSuggestionResolved(requestID: string) {
    setSuggestions((prev) => prev.filter((item) => item.id !== requestID))
    setRespondingSuggestions((prev) => {
      if (!prev.has(requestID)) return prev
      const next = new Set(prev)
      next.delete(requestID)
      return next
    })
    setSuggestionErrors((prev) => {
      if (!prev.has(requestID)) return prev
      const next = new Set(prev)
      next.delete(requestID)
      return next
    })
  }

  function handleSuggestionError(requestID: string) {
    setRespondingSuggestions((prev) => {
      if (!prev.has(requestID)) return prev
      const next = new Set(prev)
      next.delete(requestID)
      return next
    })
    setSuggestionErrors((prev) => new Set(prev).add(requestID))
  }

  /**
   * Route suggestion-related extension messages.
   * Extracted from the main message handler to stay within the complexity limit.
   */
  function routeSuggestionMessage(message: ExtensionMessage) {
    switch (message.type) {
      case "suggestionRequest":
        handleSuggestionRequest(message.suggestion)
        break
      case "suggestionResolved":
        handleSuggestionResolved(message.requestID)
        break
      case "suggestionError":
        handleSuggestionError(message.requestID)
        break
    }
  }

  /**
   * Handle a failed send: remove the optimistic message from the store
   * and show a toast. The PromptInput restores the draft text separately
   * by listening for the same sendMessageFailed event.
   */
  function handleSendMessageFailed(message: SendMessageFailedMessage) {
    if (message.sessionID && message.messageID) {
      pendingOptimistic.get(message.sessionID)?.delete(message.messageID)
      stash.remove(message.messageID)
      batch(() => {
        setStore("messages", message.sessionID!, (msgs = []) => msgs.filter((m) => m.id !== message.messageID))
        setStore(
          "parts",
          produce((parts) => {
            delete parts[message.messageID!]
          }),
        )
      })
    }

    showToast({
      variant: "error",
      title: language.t("prompt.toast.promptSendFailed.title") ?? "Failed to send message",
      description: message.error,
    })

    if (!message.sessionID && message.draftID) {
      setDraftSessionID(message.draftID)
    }
  }

  /**
   * BFS walk over message parts to discover all session IDs in a session's
   * family tree (self + subagents + sub-subagents). Reads directly from the
   * store so it's reactive — automatically updates when new parts arrive.
   */
  function sessionFamily(rootID: string): Set<string> {
    const family = new Set<string>([rootID])
    const queue = [rootID]
    while (queue.length > 0) {
      const sid = queue.pop()!
      const msgs = store.messages[sid]
      if (!msgs) continue
      for (const msg of msgs) {
        const parts = store.parts[msg.id]
        if (!parts) continue
        for (const p of parts) {
          if (p.type !== "tool") continue
          // Webview ToolState omits runtime metadata; task parts still carry it from the backend.
          const child = childID(
            p as {
              type: string
              tool?: string
              metadata?: { sessionId?: string }
              state?: { metadata?: { sessionId?: string } }
            },
          )
          if (child && !family.has(child)) {
            family.add(child)
            queue.push(child)
          }
        }
      }
    }
    return family
  }

  function familyData(sessionID: string | undefined) {
    if (!sessionID) {
      return {
        messages: {},
        parts: {},
        status: {},
      }
    }

    const family = sessionFamily(sessionID)
    const messages: Record<string, Message[]> = {}
    const parts: Record<string, Part[]> = {}
    const status: Record<string, SessionStatusInfo> = {}

    for (const sid of family) {
      const msgs = store.messages[sid]
      if (msgs?.length) {
        messages[sid] = msgs
        for (const msg of msgs) {
          const item = store.parts[msg.id]
          if (!item?.length) continue
          parts[msg.id] = item
        }
      }

      const info = statusMap[sid]
      if (info) status[sid] = info
    }

    return {
      messages,
      parts,
      status,
    }
  }

  /** Return permissions scoped to the given session's family (self + subagents). */
  function scopedPermissions(sessionID: string | undefined): PermissionRequest[] {
    if (!sessionID) return []
    const family = sessionFamily(sessionID)
    return permissions().filter((p) => family.has(p.sessionID))
  }

  /** Return questions scoped to the given session's family (self + subagents). */
  function scopedQuestions(sessionID: string | undefined): QuestionRequest[] {
    if (!sessionID) return []
    const family = sessionFamily(sessionID)
    return questions().filter((q) => family.has(q.sessionID))
  }

  function scopedSuggestions(sessionID: string | undefined): SuggestionRequest[] {
    if (!sessionID) return []
    const family = sessionFamily(sessionID)
    return suggestions().filter((item) => family.has(item.sessionID))
  }

  function handleTodoUpdated(sessionID: string, items: TodoItem[]) {
    setStore("todos", sessionID, items)
  }

  function handleSessionsLoaded(loaded: SessionInfo[], preserve?: string[]) {
    const kept = preserve?.length ? new Set(preserve) : undefined
    const archiveID = archivePreview()?.sessionID
    batch(() => {
      // Reconcile: remove sessions not in the loaded list to prevent stale
      // entries from other projects accumulating in the store.
      // Sessions whose worktree directories failed to list are preserved —
      // their absence is transient, not a real deletion.
      const ids = new Set(loaded.map((s) => s.id))
      const toDelete: string[] = []
      setStore(
        "sessions",
        produce((sessions) => {
          for (const id of Object.keys(sessions)) {
            if (id.startsWith("cloud:")) continue
            if (id === archiveID) continue // testagent_change - keep the archive overlay until it closes
            if (kept?.has(id)) continue
            if (!ids.has(id)) delete sessions[id]
          }
        }),
      )
      if (toDelete.length > 0) {
        console.log("[testagent] handleSessionsLoaded: deleted sessions", { count: toDelete.length, ids: toDelete })
      }
      for (const s of loaded) {
        if (s.id === archiveID) continue // testagent_change - do not replace archive data with a local same-ID session
        setStore("sessions", s.id, s)
      }
      console.log("[testagent] handleSessionsLoaded: done", {
        finalStoreKeys: Object.keys(store.sessions),
        finalCount: Object.keys(store.sessions).length,
      })
    })
  }

  function handleSessionDeleted(sessionID: string) {
    pendingOptimistic.delete(sessionID)
    locallyCreated.delete(sessionID)
    batch(() => {
      // Collect message IDs so we can clean up their parts (store + stash)
      const msgs = store.messages[sessionID] ?? []
      const msgIds = msgs.map((m) => m.id)
      for (const id of msgIds) stash.remove(id)

      setStore(
        "sessions",
        produce((sessions) => {
          delete sessions[sessionID]
        }),
      )
      setStore(
        "messages",
        produce((messages) => {
          delete messages[sessionID]
        }),
      )
      setStore(
        "parts",
        produce((parts) => {
          for (const id of msgIds) {
            delete parts[id]
          }
        }),
      )
      setStore(
        "todos",
        produce((todos) => {
          delete todos[sessionID]
        }),
      )
      setPages(
        produce((map) => {
          delete map[sessionID]
        }),
      )
      setStore(
        "agentSelections",
        produce((selections) => {
          delete selections[sessionID]
        }),
      )
      // Clean up pending questions/errors for the deleted session
      const deleted = questions()
        .filter((q) => q.sessionID === sessionID)
        .map((q) => q.id)
      if (deleted.length > 0) {
        setQuestions((prev) => prev.filter((q) => q.sessionID !== sessionID))
        setQuestionErrors((prev) => {
          const next = new Set(prev)
          for (const id of deleted) next.delete(id)
          if (next.size === prev.size) return prev
          return next
        })
      }
      const gone = suggestions()
        .filter((item) => item.sessionID === sessionID)
        .map((item) => item.id)
      if (gone.length > 0) {
        setSuggestions((prev) => prev.filter((item) => item.sessionID !== sessionID))
        setSuggestionErrors((prev) => {
          const next = new Set(prev)
          for (const id of gone) next.delete(id)
          if (next.size === prev.size) return prev
          return next
        })
        setRespondingSuggestions((prev) => {
          const next = new Set(prev)
          for (const id of gone) next.delete(id)
          if (next.size === prev.size) return prev
          return next
        })
      }
      setPermissions((prev) => removeSessionPermissions(prev, sessionID))
      setStatusMap(
        produce((map) => {
          delete map[sessionID]
        }),
      )
      setBusySinceMap(
        produce((map) => {
          delete map[sessionID]
        }),
      )
      if (currentSessionID() === sessionID) {
        setCurrentSessionID(undefined)
        setLoading(false)
      }
    })
  }

  // Matches desktop app's event-reducer.ts: message.removed handler.
  // Splices the message from the store and deletes its parts.
  function handleMessageRemoved(sessionID: string, messageID: string) {
    setStore("messages", sessionID, (msgs = []) => msgs.filter((m) => m.id !== messageID))
    setStore(
      "parts",
      produce((parts) => {
        delete parts[messageID]
      }),
    )
    // Also clear any stashed parts for this message. Without this, a
    // removed-before-hydrated message leaks parts in the stash and can
    // resurface them via getParts() after the message is gone.
    stash.remove(messageID)
  }

  function handleCloudSessionDataLoaded(cloudSessionId: string, title: string, messages: Message[]) {
    if (cloudPreviewId() !== cloudSessionId) return
    const key = `cloud:${cloudSessionId}`
    batch(() => {
      setLoaded((prev) => {
        if (prev.has(key)) return prev
        const next = new Set(prev)
        next.add(key)
        return next
      })
      setStore("sessions", key, {
        id: key,
        title,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      })
      patchPage(key, { initialLoaded: true, hasMore: false, lastMutation: "replace" })
      setStore("messages", key, messages)
      for (const msg of messages) {
        if (msg.parts && msg.parts.length > 0) {
          setStore("parts", msg.id, msg.parts)
        }
      }
      setCurrentSessionID(key)
      setLoading(false)
    })
  }

  // testagent_change start - hydrate a local archive into the shared read-only ChatView store
  function selectArchivePreview(key: string, archive: CloudArchiveData) {
    clearArchivePreview()
    const data = preview(key, archive)
    const id = data.id
    const info = data.info
    const messages = data.messages
    const ids = new Set([...(store.messages[id] ?? []).map((msg) => msg.id), ...messages.map((msg) => msg.id)])
    const backup: ArchivePreviewBackup = {
      current: currentSessionID(),
      draft: draftSessionID(),
      session: store.sessions[id],
      messages: store.messages[id],
      parts: Object.fromEntries([...ids].map((msgID) => [msgID, store.parts[msgID]])),
      todos: store.todos[id],
      override: store.sessionOverrides[id],
      agent: store.agentSelections[id],
      progress: store.sdtProgress[id],
      status: statusMap[id],
      busySince: busySinceMap[id],
      page: pages[id],
      loaded: loaded().has(id),
      revert: revertConfirm(),
    }

    batch(() => {
      setCloudPreviewId(null)
      setArchiveBackup(backup)
      setArchivePreview({ key: data.key, sessionID: data.sessionID })
      setStore("sessions", id, info)
      setStore("messages", id, messages)
      setStore("todos", id, [])
      setStore(
        "sessionOverrides",
        produce((items) => {
          delete items[id]
        }),
      )
      setStore(
        "agentSelections",
        produce((items) => {
          delete items[id]
        }),
      )
      setStore("sdtProgress", id, undefined)
      setStore(
        "parts",
        produce((items) => {
          for (const old of backup.messages ?? []) {
            if (!messages.some((msg) => msg.id === old.id)) delete items[old.id]
          }
        }),
      )
      setLoaded((prev) => new Set(prev).add(id))
      patchPage(id, {
        initialLoaded: true,
        loadingInitial: false,
        loadingOlder: false,
        hasMore: false,
        lastMutation: "replace",
      })
      setStatusMap(id, idle)
      setBusySinceMap(
        produce((items) => {
          delete items[id]
        }),
      )
      for (const msg of messages) {
        if (msg.parts?.length) setStore("parts", msg.id, msg.parts)
      }
      setCurrentSessionID(id)
      setDraftSessionID(id)
      setRevertConfirm(null)
      setLoading(false)
    })
  }

  function clearArchivePreview() {
    const preview = archivePreview()
    if (!preview) return
    const id = preview.sessionID
    const backup = archiveBackup()
    const msgs = store.messages[id] ?? []
    const used = new Set(
      Object.entries(store.messages)
        .filter(([sid]) => sid !== id)
        .flatMap(([, items]) => items.map((item) => item.id)),
    )

    batch(() => {
      setArchivePreview(null)
      setArchiveBackup(undefined)
      if (backup?.session) setStore("sessions", id, backup.session)
      else
        setStore(
          "sessions",
          produce((items) => {
            delete items[id]
          }),
        )
      if (backup?.messages) setStore("messages", id, backup.messages)
      else
        setStore(
          "messages",
          produce((items) => {
            delete items[id]
          }),
        )
      if (backup?.todos) setStore("todos", id, backup.todos)
      else
        setStore(
          "todos",
          produce((items) => {
            delete items[id]
          }),
        )
      if (backup?.override) setStore("sessionOverrides", id, backup.override)
      else
        setStore(
          "sessionOverrides",
          produce((items) => {
            delete items[id]
          }),
        )
      if (backup?.agent) setStore("agentSelections", id, backup.agent)
      else
        setStore(
          "agentSelections",
          produce((items) => {
            delete items[id]
          }),
        )
      setStore("sdtProgress", id, backup?.progress)
      setStore(
        "parts",
        produce((items) => {
          for (const msgID of new Set([...msgs.map((msg) => msg.id), ...Object.keys(backup?.parts ?? {})])) {
            const parts = backup?.parts[msgID]
            if (parts) items[msgID] = parts
            else if (!used.has(msgID)) delete items[msgID]
          }
        }),
      )
      if (backup?.status) setStatusMap(id, backup.status)
      else
        setStatusMap(
          produce((items) => {
            delete items[id]
          }),
        )
      if (backup?.busySince !== undefined) setBusySinceMap(id, backup.busySince)
      else
        setBusySinceMap(
          produce((items) => {
            delete items[id]
          }),
        )
      if (backup?.page) setPages(id, backup.page)
      else
        setPages(
          produce((items) => {
            delete items[id]
          }),
        )
      setLoaded((prev) => {
        const next = new Set(prev)
        if (backup?.loaded) next.add(id)
        else next.delete(id)
        return next
      })
      setCurrentSessionID(backup?.current)
      setDraftSessionID(backup?.draft)
      setRevertConfirm(backup?.revert ?? null)
      setLoading(false)
    })
  }
  // testagent_change end

  function handleCloudSessionImported(cloudSessionId: string, session: SessionInfo) {
    const cloudKey = `cloud:${cloudSessionId}`
    const cloudMessages = store.messages[cloudKey] ?? []
    batch(() => {
      setLoaded((prev) => {
        const next = new Set(prev)
        next.add(session.id)
        next.delete(cloudKey)
        return next
      })
      setStore("sessions", session.id, session)

      const pendingAgent = pendingAgentSelection()
      if (pendingAgent && !store.agentSelections[session.id]) {
        setStore("agentSelections", session.id, pendingAgent)
      }

      // Carry over cloud messages so there's no loading flash
      setStore("messages", session.id, cloudMessages)

      setCloudPreviewId(null)
      setCurrentSessionID(session.id)

      // Clean up synthetic cloud: entries from sessions/messages stores.
      //
      // Why we do NOT delete cloud parts here:
      //
      // During preview, parts are stored keyed by the original cloud message IDs
      // (e.g. store.parts["<cloud-msg-id>"] = [...]). When the import completes
      // we carry cloudMessages into the new local session (above) so the UI
      // renders immediately without a loading flash. Those carried-over message
      // objects still hold their original cloud IDs, so every SessionTurn
      // calls getParts("<cloud-msg-id>") — which means the parts must remain in
      // the store for now.
      //
      // If we deleted them here, every message would temporarily render with no
      // parts (parts().length === 0), showing only a loading shimmer until the
      // real data arrives.
      //
      // Instead, right after this batch we dispatch a "loadMessages" request
      // (below). When the extension responds with the "messagesLoaded" event,
      // handleMessagesLoaded() replaces the messages array with server-assigned
      // IDs and writes new parts keyed by those IDs. The old cloud-keyed part
      // entries become orphans — no message in the store references them anymore.
      // They remain in store.parts until the webview reloads or the store is
      // reset, which is a bounded, one-session-worth amount of data that does
      // not accumulate over time.
      setStore(
        "sessions",
        produce((sessions) => {
          delete sessions[cloudKey]
        }),
      )
      setStore(
        "messages",
        produce((messages) => {
          delete messages[cloudKey]
        }),
      )
    })
    // Load real messages in the background (picks up server-assigned IDs
    // and the new user message once the send completes via SSE)
    patchPage(session.id, { loadingInitial: true, before: undefined, hasMore: false })
    vscode.postMessage({ type: "loadMessages", sessionID: session.id, mode: "replace", limit: MESSAGE_PAGE_LIMIT })
  }

  // Actions
  function selectAgent(name: string) {
    const id = currentSessionID()
    if (id) {
      setStore("agentSelections", id, name)
      // Clear per-session model override so the new mode's configured/default
      // model takes effect instead of the previous mode's override.
      setStore(
        "sessionOverrides",
        produce((overrides) => {
          delete overrides[id]
        }),
      )
    } else {
      setPendingAgentSelection(name)
      // When switching mode, initialize model for the new mode if the user
      // hasn't explicitly set one for it
      if (!userSetAgents()[name] && !store.modelSelections[name]) {
        setStore("modelSelections", name, resolveModel(name))
      }
    }
  }

  /** Create an optimistic user message + parts in the store so the UI updates instantly. */
  function addOptimistic(sid: string, messageID: string, text: string, files?: FileAttachment[]) {
    const now = Date.now()
    const temp: Message = {
      id: messageID,
      sessionID: sid,
      role: "user",
      createdAt: new Date(now).toISOString(),
      time: { created: now },
    }
    const pending = pendingOptimistic.get(sid) ?? new Set()
    pending.add(messageID)
    pendingOptimistic.set(sid, pending)

    const parts: Part[] = []
    if (text) {
      parts.push({ type: "text" as const, id: Identifier.ascending("part"), messageID, text })
    }
    for (const file of files ?? []) {
      parts.push({
        type: "file" as const,
        id: Identifier.ascending("part"),
        messageID,
        mime: file.mime,
        url: file.url,
        filename: file.filename,
        source: file.source,
      })
    }

    setStore("messages", sid, (msgs = []) => [...msgs, temp])
    setStore("parts", messageID, parts)
    patchPage(sid, { initialLoaded: true, lastMutation: "append" })
    queueMicrotask(() => window.dispatchEvent(new CustomEvent("resumeAutoScroll")))
  }

  function sendMessage(
    text: string,
    providerID?: string,
    modelID?: string,
    files?: FileAttachment[],
    draftID?: string,
  ) {
    if (isArchiveSession()) return // testagent_change - prevent writes from an archive preview
    if (!server.isConnected()) {
      console.warn("[testagent] Cannot send message: not connected")
      return
    }

    const messageID = Identifier.ascending("message")

    const preview = cloudPreviewId()
    if (preview) {
      const agent = selectedAgentName() !== defaultAgent() ? selectedAgentName() : undefined
      vscode.postMessage({
        type: "importAndSend",
        cloudSessionId: preview,
        text,
        messageID,
        providerID,
        modelID,
        agent,
        variant: currentVariant(),
        thinkingEnabled: store.enableThinkings[providerID ?? ""] !== false,
        files,
      })
      return
    }

    const sid = currentSessionID()
    const suggestion = scopedSuggestions(sid)[0]
    if (suggestion) dismissSuggestion(suggestion.id)
    for (const q of scopedQuestions(sid)) {
      rejectQuestion(q.id)
    }
    // testagent_change start - 如果不是 /sdt- 指令，自动关闭当前的 SDT 面板
    const isSdtCommand = /^\/sdt-/i.test(text.trim())
    if (!isSdtCommand && sid) {
      const currentProgress = store.sdtProgress[sid]
      if (currentProgress && !store.dismissedSdtRuns.has(currentProgress.runID)) {
        setStore("dismissedSdtRuns", (prev) => new Set([...prev, currentProgress.runID]))
      }
    }
    // testagent_change end
    if (sid) addOptimistic(sid, messageID, text, files)

    const agent = selectedAgentName() !== defaultAgent() ? selectedAgentName() : undefined

    vscode.postMessage({
      type: "sendMessage",
      text,
      messageID,
      sessionID: sid,
      draftID,
      providerID,
      modelID,
      agent,
      variant: currentVariant(),
      thinkingEnabled: store.enableThinkings[providerID ?? ""] !== false,
      files,
    })
  }

  function sendCommand(
    command: string,
    args: string,
    providerID?: string,
    modelID?: string,
    files?: FileAttachment[],
    draftID?: string,
  ) {
    if (isArchiveSession()) return // testagent_change - prevent commands from an archive preview
    if (!server.isConnected()) {
      console.warn("[testagent] Cannot send command: not connected")
      return
    }

    // Cloud previews need import-then-command; post importAndSend with command metadata
    const preview = cloudPreviewId()
    if (preview) {
      const agent = selectedAgentName() !== defaultAgent() ? selectedAgentName() : undefined
      vscode.postMessage({
        type: "importAndSend",
        cloudSessionId: preview,
        text: `/${command} ${args}`.trim(),
        messageID: Identifier.ascending("message"),
        providerID,
        modelID,
        agent,
        variant: currentVariant(),
        thinkingEnabled: store.enableThinkings[providerID ?? ""] !== false,
        files,
        command,
        commandArgs: args,
      })
      return
    }

    const messageID = Identifier.ascending("message")
    const sid = currentSessionID()
    const suggestion = scopedSuggestions(sid)[0]
    if (suggestion) dismissSuggestion(suggestion.id)
    for (const q of scopedQuestions(sid)) {
      rejectQuestion(q.id)
    }
    // testagent_change start - 如果不是 sdt- 开头的命令，自动关闭当前的 SDT 面板
    const isSdtCommand = /^sdt-/i.test(command)
    if (!isSdtCommand && sid) {
      const currentProgress = store.sdtProgress[sid]
      if (currentProgress && !store.dismissedSdtRuns.has(currentProgress.runID)) {
        setStore("dismissedSdtRuns", (prev) => new Set([...prev, currentProgress.runID]))
      }
    }
    // testagent_change end

    if (sid) addOptimistic(sid, messageID, `/${command} ${args}`.trim(), files)

    const agent = selectedAgentName() !== defaultAgent() ? selectedAgentName() : undefined

    vscode.postMessage({
      type: "sendCommand",
      command,
      arguments: args,
      messageID,
      sessionID: sid,
      draftID,
      providerID,
      modelID,
      agent,
      variant: currentVariant(),
      thinkingEnabled: store.enableThinkings[providerID ?? ""] !== false,
      files,
    })
  }

  // testagent_change start - 添加继续任务方法
  function continueTask() {
    if (isArchiveSession()) return
    if (!server.isConnected()) {
      console.warn("[testagent] Cannot continue task: not connected")
      return
    }

    const sid = currentSessionID()
    if (!sid) {
      console.warn("[testagent] Cannot continue task: no active session")
      return
    }

    const msgs = messages()
    if (msgs.length === 0) {
      console.warn("[testagent] Cannot continue task: no messages")
      return
    }

    const lastAssistant = [...msgs].reverse().find((m) => m.role === "assistant")
    if (!lastAssistant) {
      console.warn("[testagent] Cannot continue task: no assistant message found")
      return
    }

    // 带上前端当前选中的模型，后端优先使用
    const model = selected()
    vscode.postMessage({
      type: "continueTask",
      sessionID: sid,
      messageID: lastAssistant.id,
      providerID: model?.providerID,
      modelID: model?.modelID,
      thinkingEnabled: store.enableThinkings[model?.providerID ?? ""] !== false,
    })
  }
  // testagent_change end

  function replayStep(
    messageID: string,
    partID: string,
    snapshot?: string,
    mode?: "tools" | "loop" | "live",
    span?: "step" | "rest",
    extra?: {
      prompt?: string
      note?: string
      script?: {
        text?: string
        tools: Array<{ tool: string; callID: string; input: Record<string, unknown> }>
      }
    },
  ) {
    if (!server.isConnected()) return
    const sid = currentSessionID()
    if (!sid || isArchiveSession(sid)) return
    if (status() !== "idle") return
    if (revert()) return
    if (config().experimental?.replay !== true) return
    vscode.postMessage({
      type: "replaySession",
      sessionID: sid,
      messageID,
      partID,
      snapshot,
      mode,
      span,
      prompt: extra?.prompt,
      note: extra?.note,
      script: extra?.script,
    })
  }

  function abort(sessionID?: string, scope?: "session" | "tree") {
    const sid = sessionID ?? currentSessionID()
    if (isArchiveSession(sid)) return
    if (!sid) {
      console.warn("[testagent] Cannot abort: no current session")
      return
    }

    const queuedMessageIDs = queuedUserMessageIDs(store.messages[sid] ?? [], statusMap[sid] ?? idle)

    vscode.postMessage({
      type: "abort",
      sessionID: sid,
      queuedMessageIDs,
      reason: "user_abort",
      ...(scope ? { scope } : {}),
    })
  }
  // testagent_change end

  function compact() {
    if (isArchiveSession()) return // testagent_change - archives cannot be compacted
    if (!server.isConnected()) {
      console.warn("[testagent] Cannot compact: not connected")
      return
    }

    const sessionID = currentSessionID()
    if (!sessionID) {
      console.warn("[testagent] Cannot compact: no current session")
      return
    }

    const sel = selected()
    vscode.postMessage({
      type: "compact",
      sessionID,
      providerID: sel?.providerID,
      modelID: sel?.modelID,
    })
  }

  function respondToPermission(
    permissionId: string,
    response: "once" | "always" | "reject",
    approvedAlways: string[],
    deniedAlways: string[],
  ) {
    // Resolve sessionID from the stored permission request
    const permission = permissions().find((p) => p.id === permissionId)
    const sessionID = permission?.sessionID ?? currentSessionID() ?? ""
    if (isArchiveSession(sessionID)) return // testagent_change - archives have no live permission requests

    // Mark as responding so the UI disables the buttons.
    // The permission is removed when the server confirms via permission.replied SSE.
    setRespondingPermissions((prev) => new Set(prev).add(permissionId))

    vscode.postMessage({
      type: "permissionResponse",
      permissionId,
      sessionID,
      response,
      approvedAlways,
      deniedAlways,
      messageID: permission?.userMessageID,
    })
  }

  function clearQuestionError(requestID: string) {
    setQuestionErrors((prev) => {
      if (!prev.has(requestID)) return prev
      const next = new Set(prev)
      next.delete(requestID)
      return next
    })
  }

  function clearSuggestionError(requestID: string) {
    setSuggestionErrors((prev) => {
      if (!prev.has(requestID)) return prev
      const next = new Set(prev)
      next.delete(requestID)
      return next
    })
  }

  function replyToQuestion(requestID: string, answers: string[][]) {
    clearQuestionError(requestID)
    const question = questions().find((item) => item.id === requestID)
    const sessionID = question?.sessionID ?? currentSessionID() ?? ""
    if (isArchiveSession(sessionID)) return // testagent_change - archives have no live question requests
    vscode.postMessage({
      type: "questionReply",
      requestID,
      sessionID,
      answers,
      messageID: question?.userMessageID,
    })
  }

  function rejectQuestion(requestID: string) {
    clearQuestionError(requestID)
    const question = questions().find((item) => item.id === requestID)
    const sessionID = question?.sessionID ?? currentSessionID() ?? ""
    if (isArchiveSession(sessionID)) return // testagent_change - archives have no live question requests
    vscode.postMessage({
      type: "questionReject",
      requestID,
      sessionID,
    })
  }

  function acceptSuggestion(requestID: string, index: number) {
    clearSuggestionError(requestID)
    const sid = suggestions().find((s) => s.id === requestID)?.sessionID ?? currentSessionID() ?? ""
    if (isArchiveSession(sid)) return // testagent_change - archives have no live suggestions
    setRespondingSuggestions((prev) => new Set(prev).add(requestID))
    // const sid = suggestions().find((s) => s.id === requestID)?.sessionID ?? currentSessionID() ?? "" // testagent_change
    vscode.postMessage({
      type: "suggestionAccept",
      requestID,
      sessionID: sid,
      index,
    })
  }

  function dismissSuggestion(requestID: string) {
    clearSuggestionError(requestID)
    const sid = suggestions().find((s) => s.id === requestID)?.sessionID ?? currentSessionID() ?? ""
    if (isArchiveSession(sid)) return // testagent_change - archives have no live suggestions
    setRespondingSuggestions((prev) => new Set(prev).add(requestID))
    // const sid = suggestions().find((s) => s.id === requestID)?.sessionID ?? currentSessionID() ?? "" // testagent_change
    vscode.postMessage({
      type: "suggestionDismiss",
      requestID,
      sessionID: sid,
    })
  }

  function createSession() {
    if (!server.isConnected()) {
      console.warn("[testagent] Cannot create session: not connected")
      return
    }

    // Reset agent selection to default for the new session (model overrides persist)
    setPendingAgentSelection(defaultAgent())
    vscode.postMessage({ type: "createSession" })
  }

  function clearCurrentSession() {
    // testagent_change start - clear ephemeral archive data with the active view
    clearArchivePreview()
    // testagent_change end
    setCurrentSessionID(undefined)
    setDraftSessionID(undefined)
    setCloudPreviewId(null)
    setRevertConfirm(null) // testagent_change - 清除会话时清除检查点重置确认
    setLoading(false)
    setPendingAgentSelection(defaultAgent())
    vscode.postMessage({ type: "clearSession" })
  }

  function loadSessions() {
    if (!server.isConnected()) {
      console.warn("[testagent] Cannot load sessions: not connected")
      return
    }
    // testagent_change - debug logging
    console.log("[testagent] loadSessions called from", new Error().stack?.split("\n").slice(1, 4).join("\n"))
    vscode.postMessage({ type: "loadSessions" })
  }

  function loadOlderMessages() {
    const id = currentSessionID()
    if (!id || !server.isConnected()) return false
    const page = pages[id] ?? emptyPageState
    if (!page.hasMore || page.loadingOlder || page.loadingInitial || !page.before) return false
    patchPage(id, { loadingOlder: true })
    vscode.postMessage({
      type: "loadMessages",
      sessionID: id,
      mode: "prepend",
      before: page.before,
      limit: MESSAGE_PAGE_LIMIT,
    })
    return true
  }

  function selectSession(id: string) {
    if (!server.isConnected()) {
      console.warn("[testagent] Cannot select session: not connected")
      return
    }
    if (id.startsWith("cloud:")) {
      console.warn("[testagent] Cannot select cloud preview session via selectSession")
      return
    }
    // testagent_change start - leave archive preview before loading a database session
    clearArchivePreview()
    // testagent_change end
    const ready = loaded().has(id)
    setCurrentSessionID(id)
    setDraftSessionID(id)
    setRevertConfirm(null) // testagent_change - 切换会话时清除检查点重置确认
    setLoading(!ready)
    if (ready) {
      vscode.postMessage({ type: "loadMessages", sessionID: id, mode: "focus" })
      return
    }
    patchPage(id, { loadingInitial: true, loadingOlder: false, before: undefined, hasMore: false })
    // A session we just created has transcript that only exists here — a
    // "replace" snapshot from the backend would drop it.
    const mode = locallyCreated.has(id) ? "focus" : "replace"
    // firstLoad tells the extension this response must not be dropped (its
    // focus throttle silently skips redundant reconciles — fine for tab
    // switches, fatal for a spinner waiting to be cleared).
    vscode.postMessage({ type: "loadMessages", sessionID: id, mode, limit: MESSAGE_PAGE_LIMIT, firstLoad: true })
  }

  function selectCloudSession(cloudSessionId: string) {
    if (!server.isConnected()) {
      console.warn("[testagent] Cannot select cloud session: not connected")
      return
    }
    // testagent_change start - SaaS preview and local archive preview are mutually exclusive
    clearArchivePreview()
    // testagent_change end
    const key = `cloud:${cloudSessionId}`
    setCloudPreviewId(cloudSessionId)
    setCurrentSessionID(key)
    setDraftSessionID(key)
    setRevertConfirm(null) // testagent_change - 切换会话时清除检查点重置确认
    setLoading(true)
    vscode.postMessage({ type: "requestCloudSessionData", sessionId: cloudSessionId })
  }

  function deleteSession(id: string) {
    if (isArchiveSession(id)) return // testagent_change - archived files cannot be deleted through session actions
    if (!server.isConnected()) {
      console.warn("[testagent] Cannot delete session: not connected")
      return
    }
    if (cloudPreviewId() && id === `cloud:${cloudPreviewId()}`) {
      return
    }
    // Optimistically remove from the list so the UI updates immediately
    setStore(
      "sessions",
      produce((sessions) => {
        delete sessions[id]
      }),
    )
    setLoaded((prev) => {
      if (!prev.has(id)) return prev
      const next = new Set(prev)
      next.delete(id)
      return next
    })
    setStore("sdtProgress", id, undefined) // testagent_change start 增加sdt进度卡片
    vscode.postMessage({ type: "deleteSession", sessionID: id })
  }

  function renameSession(id: string, title: string) {
    if (isArchiveSession(id)) return // testagent_change - archived titles cannot be renamed
    if (!server.isConnected()) {
      console.warn("[testagent] Cannot rename session: not connected")
      return
    }
    if (cloudPreviewId() && id === `cloud:${cloudPreviewId()}`) {
      vscode.postMessage({ type: "renameSession", sessionID: cloudPreviewId()!, title })
      return
    }
    vscode.postMessage({ type: "renameSession", sessionID: id, title })
  }

  // Computed values
  const currentSession = () => {
    const id = currentSessionID()
    return id ? store.sessions[id] : undefined
  }

  const pageState = () => {
    const id = currentSessionID()
    return id ? (pages[id] ?? emptyPageState) : emptyPageState
  }

  const loadingOlderMessages = () => pageState().loadingOlder
  const hasOlderMessages = () => pageState().hasMore
  const messageMutation = () => pageState().lastMutation

  const messages = () => {
    const id = currentSessionID()
    return id ? store.messages[id] || [] : []
  }

  const getParts = (messageID: string) => {
    return store.parts[messageID] || stash.peek(messageID) || []
  }

  function hydrateParts(ids: string[]) {
    const pending = stash.take(ids, (id) => Boolean(store.parts[id]))
    if (Object.keys(pending).length === 0) return
    setStore(
      "parts",
      produce((p) => {
        for (const [id, parts] of Object.entries(pending)) p[id] = parts
      }),
    )
  }

  const allMessages = () => store.messages

  const allParts = () => store.parts

  const allStatusMap = () => statusMap as Record<string, SessionStatusInfo>

  const userMessages = createMemo(() => messages().filter((m) => m.role === "user"))

  const revert = createMemo(() => {
    const id = currentSessionID()
    // revert can be null (cleared by unrevert) or undefined (never set) — treat both as "no revert"
    return id ? (store.sessions[id]?.revert ?? undefined) : undefined
  })

  // testagent_change start - 检查点重置确认状态
  const [revertConfirm, setRevertConfirm] = createSignal<string | null>(null)

  function requestRevert(messageID: string) {
    if (isArchiveSession()) return
    setRevertConfirm(messageID)
  }

  function cancelRevert() {
    setRevertConfirm(null)
  }

  function confirmRevert() {
    const messageID = revertConfirm()
    if (!messageID) return
    if (isArchiveSession()) return
    setRevertConfirm(null)
    revertSession(messageID)
  }
  // testagent_change end

  const revertedCount = createMemo(() => {
    const boundary = revert()?.messageID
    if (!boundary) return 0
    return userMessages().filter((m) => m.id >= boundary).length
  })

  const summary = createMemo(() => {
    const id = currentSessionID()
    return id ? (store.sessions[id]?.summary ?? undefined) : undefined
  })

  function revertSession(messageID: string) {
    const id = currentSessionID()
    if (!id || isArchiveSession(id)) return // testagent_change - archive content is immutable
    // Restore the reverted user message's prompt text into the input.
    // Dispatch as a window message so PromptInput picks it up via onMessage.
    const parts = store.parts[messageID]
    if (parts) {
      const text = parts
        .filter((p) => p.type === "text" && !(p as { synthetic?: boolean }).synthetic)
        .map((p) => (p as { text: string }).text ?? "")
        .join("")
      if (text) window.postMessage({ type: "setChatBoxMessage", text }, "*")
    }
    vscode.postMessage({ type: "revertSession", sessionID: id, messageID })
  }

  function unrevertSession() {
    const id = currentSessionID()
    if (!id || isArchiveSession(id)) return // testagent_change - archive content is immutable
    // Clear the prompt input on full redo (matching TUI/desktop behavior)
    window.postMessage({ type: "setChatBoxMessage", text: "" }, "*")
    vscode.postMessage({ type: "unrevertSession", sessionID: id })
  }

  function syncSession(sessionID: string) {
    if (isArchiveSession(sessionID)) return // testagent_change - archives cannot be attached to another session
    vscode.postMessage({ type: "syncSession", sessionID, parentSessionID: currentSessionID() })
  }

  const todos = () => {
    const id = currentSessionID()
    return id ? store.todos[id] || [] : []
  }

  const sessions = createMemo(() =>
    // testagent_change start
    Object.values(store.sessions)
      .filter((s) => !s.id.startsWith("cloud:") && s.id !== archivePreview()?.sessionID)
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()),
  )
  // testagent_change end

  /** Per-session cost — only reads store.messages (not parts). */
  const familyCosts = createMemo<Map<string, number>>(() => {
    const id = currentSessionID()
    if (!id) return new Map()
    return buildFamilyCosts(sessionFamily(id), store.messages)
  })

  /** Child session labels — only reads store.parts (not message costs). */
  const familyLabels = createMemo<Map<string, string>>(() => {
    const id = currentSessionID()
    if (!id) return new Map()
    return buildFamilyLabels(sessionFamily(id), store.messages as any, store.parts as any)
  })

  /** Combined cost breakdown with labels. */
  const costBreakdown = createMemo<Array<{ label: string; cost: number }>>(() => {
    const id = currentSessionID()
    const costs = familyCosts()
    if (!id || costs.size === 0) return []
    return buildCostBreakdown(id, costs, familyLabels(), language.t("context.stats.thisSession"))
  })

  /** Accumulated tokens across the session family (self + subagents). */
  const familyTokens = createMemo<FamilyTokens | undefined>(() => {
    const id = currentSessionID()
    if (!id) return undefined
    return buildFamilyTokens(sessionFamily(id), store.messages as any)
  })

  /** Accumulated timing across the session family (self + subagents). */
  // tick 信号保证活跃会话每秒重算，使 buildFamilyTiming 内的 Date.now() 刷新
  const [tick, setTick] = createSignal(Date.now())
  createEffect(() => {
    if (!anyBusy()) return // 无活跃会话时不 tick
    const id = setInterval(() => setTick(Date.now()), 1000)
    onCleanup(() => clearInterval(id))
  })
  const familyTiming = createMemo<TimingInfo | undefined>(() => {
    const id = currentSessionID()
    if (!id) return undefined
    tick() // 依赖 tick，活跃时每秒重算
    const pending: Record<string, number> = {}
    const now = Date.now()
    for (const perm of permissions()) {
      pending[perm.sessionID] = (pending[perm.sessionID] ?? 0) + Math.max(0, now - (permissionStartTimes.get(perm.id) ?? now))
    }
    return buildFamilyTiming(
      sessionFamily(id),
      store.messages as any,
      store.parts as any,
      pending,
      busySinceMap,
    )
  })
  function turnTiming(start: number, end: number): number | undefined {
    const id = currentSessionID()
    if (!id) return undefined
    const pending: Record<string, number> = {}
    const now = Date.now()
    for (const perm of permissions()) {
      if (!sessionFamily(id).has(perm.sessionID)) continue
      pending[perm.sessionID] = (pending[perm.sessionID] ?? 0) + Math.max(0, now - (permissionStartTimes.get(perm.id) ?? now))
    }
    return buildTurnTiming(
      sessionFamily(id),
      store.messages as any,
      store.parts as any,
      start,
      end,
      pending,
    )
  }

  // Status text derived from last assistant message parts
  const statusText = createMemo<string | undefined>(() => {
    if (status() === "idle") return undefined
    const fallback = language.t("ui.sessionTurn.status.consideringNextSteps")
    const id = currentSessionID()
    const msgs = messages()
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role !== "assistant") continue
      const parts = getParts(msgs[i].id)
      if (parts.length === 0) break
      const raw = computeStatus(parts[parts.length - 1], language.t) ?? fallback
      // When delegating to a subagent and that subagent is blocked on a prompt,
      // replace the generic "Delegating work" label with a more informative one
      // so the user understands why nothing appears to be happening.
      if (raw === language.t("ui.sessionTurn.status.delegating")) {
        const scoped = scopedPermissions(id)
        if (scoped.length > 0) return language.t("ui.sessionTurn.status.delegatingWaitingPermission")
        const scopedQ = scopedQuestions(id)
        if (scopedQ.length > 0) return language.t("ui.sessionTurn.status.delegatingWaitingQuestion")
      }
      return raw
    }
    return fallback
  })

  const contextUsage = createMemo<ContextUsage | undefined>(() => {
    const msgs = messages()
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i]
      if (m.role !== "assistant" || !m.tokens) continue
      const usage = calcContextUsage(m.tokens, undefined)
      if (usage.tokens === 0) continue
      const sel = selected()
      const model = sel ? provider.findModel(sel) : undefined
      const limit = model?.limit?.context ?? model?.contextLength
      return calcContextUsage(m.tokens, limit)
    }
    return undefined
  })

  const value: SessionContextValue = {
    addOptimistic,
    currentSessionID,
    currentSession,
    setCurrentSessionID,
    sessions,
    status,
    statusInfo,
    statusText,
    busySince,
    anyBusy,
    loading,
    loadingOlderMessages,
    hasOlderMessages,
    messageMutation,
    messages,
    userMessages,
    getParts,
    hydrateParts,
    sdtProgress, // testagent_change - expose SDT progress state
    dismissSdtProgress, // testagent_change - expose SDT progress dismissal
    todos,
    permissions,
    respondingPermissions,
    questions,
    questionErrors,
    suggestions,
    suggestionErrors,
    respondingSuggestions,
    scopedPermissions,
    scopedQuestions,
    scopedSuggestions,
    selected,
    selectModel,
    hasModelOverride,
    clearModelOverride,
    costBreakdown,
    contextUsage,
    familyTokens,
    familyTiming,
    turnTiming,
    agents,
    allAgents,
    skills,
    refreshSkills,
    removeSkill,
    removeMode,
    removeMcp,
    mcpStatus,
    mcpLoading,
    connectMcp,
    disconnectMcp,
    refreshMcpStatus,
    selectedAgent: selectedAgentName,
    selectAgent,
    getSessionAgent: (sessionID: string) => store.agentSelections[sessionID] ?? defaultAgent(),
    getSessionModel: (sessionID: string) => {
      const override = store.sessionOverrides[sessionID]
      if (override) return override
      const agentName = store.agentSelections[sessionID] ?? defaultAgent()
      return resolveModel(agentName, store.modelSelections[agentName])
    },
    setSessionModel: (sessionID: string, providerID: string, modelID: string) => {
      // Only write per-session override — do NOT touch global modelSelections or
      // userSetAgents.  The override is what selected()/getSessionModel() actually
      // reads, and mutating the global map here is both redundant and harmful: the
      // agent may not yet be assigned (sendInitialMessage calls setSessionModel
      // before setSessionAgent), so the write would land on defaultAgent() and
      // corrupt the default mode's model for later sessions.
      setStore("sessionOverrides", sessionID, { providerID, modelID })
    },
    setSessionAgent: (sessionID: string, name: string) => {
      setStore("agentSelections", sessionID, name)
    },
    allMessages,
    allParts,
    allStatusMap,
    familyData,
    favoriteModels: () => store.favoriteModels,
    toggleFavorite,
    variantList,
    currentVariant,
    selectVariant,
    enableThinkings,
    isThinkingEnabledForProvider,
    toggleThinkingForProvider,
    revert,
    revertedCount,
    summary,
    worktreeStats,
    // testagent_change start - 检查点重置确认状态
    revertConfirm,
    requestRevert,
    cancelRevert,
    confirmRevert,
    // testagent_change end
    revertSession,
    unrevertSession,
    sendMessage,
    sendCommand,
    continueTask, // testagent_change - 添加继续任务方法
    replayStep,
    abort,
    compact,
    respondToPermission,
    replyToQuestion,
    rejectQuestion,
    acceptSuggestion,
    dismissSuggestion,
    createSession,
    clearCurrentSession,
    loadSessions,
    loadOlderMessages,
    selectSession,
    deleteSession,
    renameSession,
    syncSession,
    cloudPreviewId,
    selectCloudSession,
    // testagent_change start - local archive preview state and lifecycle
    archivePreview,
    selectArchivePreview,
    clearArchivePreview,
    // testagent_change end
    draftSessionID,
    setDraftSessionID,
    /* testagent_change start - duplicate SDT return entries retained after moving them above
    sdtProgress,
    dismissSdtProgress,
    testagent_change end */
  }

  return <SessionContext.Provider value={value}>{props.children}</SessionContext.Provider>
}

export function useSession(): SessionContextValue {
  const context = useContext(SessionContext)
  if (!context) {
    throw new Error("useSession must be used within a SessionProvider")
  }
  return context
}
