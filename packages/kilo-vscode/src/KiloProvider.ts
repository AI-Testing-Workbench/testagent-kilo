/* eslint-disable max-lines */
import * as path from "path"
import * as fs from "fs"
import * as os from "os"
import * as vscode from "vscode"
import * as jsonc from "jsonc-parser"
import { fileURLToPath } from "url"
import { buildPreviewPath, getPreviewCommand, getPreviewDir, parseImage, trimEntries } from "./image-preview"
import { isAbsolutePath, isManagedPluginLocation, isManagedSkillLocation } from "./path-utils"
import type {
  KiloClient,
  Session,
  SessionStatus,
  Event,
  TextPartInput,
  FilePartInput,
  Config,
} from "@kilocode/sdk/v2/client"
import { type KiloConnectionService, type KilocodeNotification, ServerStartupError } from "./services/cli-backend"
import type { EditorContext } from "./services/cli-backend/types"
import { FileIgnoreController } from "./services/autocomplete/shims/FileIgnoreController"
import { ChatTextAreaAutocomplete } from "./services/autocomplete/chat-autocomplete/ChatTextAreaAutocomplete"
import { buildWebviewHtml } from "./utils"
import { TelemetryProxy, type TelemetryPropertiesProvider } from "./services/telemetry"
import { SystemNotificationService } from "./services/system-notification" // testagent_change
import {
  sessionToWebview,
  indexProvidersById,
  filterVisibleAgents,
  buildSettingPath,
  mapSSEEventToWebviewMessage,
  getErrorMessage,
  getConfigErrorMessage, // testagent_change
  getConfigErrorDetails,
  isEventFromForeignProject,
  MessageConfirmation,
  runWithMessageConfirmation,
  loadSessions as loadSessionsUtil,
  flushPendingSessionRefresh as flushPendingSessionRefreshUtil,
  resolveContextDirectory,
  resolveWorkspaceDirectory,
  SessionStreamScheduler,
  type SessionRefreshContext,
} from "./kilo-provider-utils"
import { GitOps } from "./agent-manager/GitOps"
import { GitStatsPoller, type LocalStats } from "./agent-manager/GitStatsPoller"
import { diffSummary as localDiffSummary } from "./agent-manager/local-diff"
import { getWorkspaceRoot } from "./review-utils"
import { MarketplaceService, type MarketplaceItem, type RemoveResult } from "./services/marketplace"
import type { RemoteStatusService } from "./services/RemoteStatusService"
import { resolveProjectDirectory } from "./project-directory"
import { getBusySessionCount, seedSessionStatuses } from "./session-status"
import { retry } from "./services/cli-backend/retry"
import { isCloudMode } from "./services/cli-backend/cloud-mode" // testagent_change
import { downloadPsBash, isInstalled, psBashPath } from "./services/cli-backend/ps-bash-installer" // testagent_change
import { slimPart, slimParts } from "./kilo-provider/slim-metadata"
import { handleContinueInWorktree } from "./kilo-provider/continue-worktree"
import { handleReplaySession } from "./kilo-provider/replay-worktree"
import { argsOf, type ReplayArgs } from "./agent-manager/replay-in-worktree"
import { load as loadReplayDraft } from "./agent-manager/replay-draft"
import { parseMessageFiles, type MessageFile } from "./kilo-provider/message-files"
import { handleFileSearch } from "./kilo-provider/file-search"
import { getTerminalContents } from "./services/terminal/context"
// testagent_change start - cloud history stays on the local HTTP archive path
import { CloudHistory as History } from "./testagent/cloud/history"
import { cloudSyncRegistry as registry } from "./testagent/cloud/coordinator"
import { isRemoteSshOutdated } from "./testagent/cloud/ssh-api"
import type { CloudGitUi } from "./testagent/cloud/git-preflight"
// testagent_change end
import { matchFollowup, recordFollowup, type Followup } from "./kilo-provider/followup-session"
import { clearCommandsCache, loadCommands } from "./kilo-provider/commands"
import { fetchMessagePage, MESSAGE_PAGE_LIMIT } from "./kilo-provider/message-page"
import { childID } from "./kilo-provider/task-session"
import { handleNetworkEvent, clearNetworkWaits } from "./kilo-provider/network"
import { abortSession, parseQueued } from "./kilo-provider/abort"
import * as ModelState from "./kilo-provider/model-state"
import { handleForkSession } from "./kilo-provider/fork-session"
import { retryable, backoff, MAX_RETRIES } from "./util/retry"
import { hasGit } from "./kilo-provider/git-status"
import { exec } from "./util/process"
// testagent_change start - testflow integration
import { SdtRunner } from "./testagent/sdt-runner"
import { prepare as prepareEvalAssistant, session as evalAssistantSession } from "./testagent/eval-assistant"
import { handleInteractiveRun } from "./testagent/sdt-interactive-runner"
import { handleRequestStages } from "./testagent/sdt-stages-handler"
import { parseCommandArgs } from "./testagent/command-args"
import {
  list,
  remove,
  review,
  catalog,
  listModels,
  listCfgs,
  saveCfg,
  dropCfg,
  listJobs,
  listRuns,
  saveJob,
  runJob,
  dropJob,
  dropResult,
  jobLog,
  scores,
  syncScores,
  modelHistory,
  agentScores,
  agentView,
  listRules,
  saveRule,
  runRule,
  dropRule,
  scanBatch,
  importRecords,
  scanSession,
  getScan,
  listScans,
} from "./testagent/eval-platform"
// testagent_change end
// legacy-migration start
import {
  checkAndShowMigrationWizard,
  handleRequestLegacyMigrationData,
  handleStartLegacyMigration,
  handleFinalizeLegacyMigration,
  handleSkipLegacyMigration,
  handleClearLegacyData,
  type MigrationContext,
} from "./kilo-provider/handlers/migration"
// legacy-migration end
import {
  handleLogin,
  handleLogout,
  handleSetOrganization,
  handleRefreshProfile,
  type AuthContext,
} from "./kilo-provider/handlers/auth"
import {
  handleRequestCloudSessions,
  handleRequestCloudSessionData,
  handleImportAndSend,
  type CloudSessionContext,
} from "./kilo-provider/handlers/cloud-session"
import {
  handlePermissionResponse,
  fetchAndSendPendingPermissions,
  type PermissionContext,
} from "./kilo-provider/handlers/permission-handler"
import {
  handleQuestionReply,
  handleQuestionReject,
  fetchAndSendPendingQuestions,
} from "./kilo-provider/handlers/question"
import { reportVsixHitl } from "./kilo-provider/handlers/vsix-hitl"
import { fetchAndSendPendingSuggestions, routeSuggestionWebviewMessage } from "./kilo-provider/handlers/suggestion"
// testagent_change start - env vars handlers
import {
  handleRequestEnvVars,
  handleCreateEnvVar,
  handleUpdateEnvVar,
  handleDeleteEnvVar,
  handleEnsureRemoteEnvVars,
} from "./kilo-provider/handlers/env-vars"
// testagent_change end

import {
  buildActionContext,
  computeDefaultSelection,
  fetchProviderData,
  validateRecents,
  validateFavorites,
  connectProvider as connectProviderAction,
  authorizeProviderOAuth as authorizeOAuthAction,
  completeProviderOAuth as completeOAuthAction,
  disconnectProvider as disconnectProviderAction,
  saveCustomProvider as saveCustomProviderAction,
} from "./provider-actions"
import { fetchOpenAIModels, FetchModelsError } from "./shared/fetch-models"
import type { Agent } from "@kilocode/sdk/v2/client"

type KiloProviderOptions = {
  projectDirectory?: string | null
  slimEditMetadata?: boolean
}

type ConfigPatch = Partial<Config> & {
  default_agent?: string | null
}

type MessageLoadMode = "replace" | "prepend" | "focus" | "reconcile"

type MemorySettingsConfig = {
  enable: boolean
  debug: boolean
  cmd: {
    memory: boolean
    dream: boolean
  }
  memory: {
    autoExtractBatchToken: number
    autoExtractBatchSize: number
    personalMemoryEnable: boolean
    personalMemoryPrompt: string
    autoDreamEnable: boolean
    autoExtractEnable: boolean
  }
  similarAnswer: {
    enable: boolean
  }
  recall: {
    recallEnable: boolean
    llmRecall: boolean
    providerID: string
    modelID: string
  }
}

const memoryDefaults: MemorySettingsConfig = {
  enable: false,
  debug: false,
  cmd: {
    memory: true,
    dream: true,
  },
  memory: {
    autoExtractBatchToken: 10000,
    autoExtractBatchSize: 10,
    personalMemoryEnable: true,
    personalMemoryPrompt: "",
    autoDreamEnable: true,
    autoExtractEnable: true,
  },
  similarAnswer: {
    enable: false,
  },
  recall: {
    recallEnable: true,
    llmRecall: false,
    providerID: "",
    modelID: "",
  },
}

const memoryPath = () => path.join(os.homedir(), ".config", "testagent", "testagent-memory.json")

const memorySettings = (input: unknown): MemorySettingsConfig => {
  const cfg = input && typeof input === "object" ? (input as Partial<MemorySettingsConfig>) : {}
  return {
    enable: typeof cfg.enable === "boolean" ? cfg.enable : memoryDefaults.enable,
    debug: typeof cfg.debug === "boolean" ? cfg.debug : memoryDefaults.debug,
    cmd: {
      memory: typeof cfg.cmd?.memory === "boolean" ? cfg.cmd.memory : memoryDefaults.cmd.memory,
      dream: typeof cfg.cmd?.dream === "boolean" ? cfg.cmd.dream : memoryDefaults.cmd.dream,
    },
    memory: {
      autoExtractBatchToken:
        typeof cfg.memory?.autoExtractBatchToken === "number"
          ? cfg.memory.autoExtractBatchToken
          : memoryDefaults.memory.autoExtractBatchToken,
      autoExtractBatchSize:
        typeof cfg.memory?.autoExtractBatchSize === "number"
          ? cfg.memory.autoExtractBatchSize
          : memoryDefaults.memory.autoExtractBatchSize,
      personalMemoryEnable:
        typeof cfg.memory?.personalMemoryEnable === "boolean"
          ? cfg.memory.personalMemoryEnable
          : memoryDefaults.memory.personalMemoryEnable,
      personalMemoryPrompt:
        typeof cfg.memory?.personalMemoryPrompt === "string"
          ? cfg.memory.personalMemoryPrompt
          : memoryDefaults.memory.personalMemoryPrompt,
      autoDreamEnable:
        typeof cfg.memory?.autoDreamEnable === "boolean"
          ? cfg.memory.autoDreamEnable
          : memoryDefaults.memory.autoDreamEnable,
      autoExtractEnable:
        typeof cfg.memory?.autoExtractEnable === "boolean"
          ? cfg.memory.autoExtractEnable
          : memoryDefaults.memory.autoExtractEnable,
    },
    similarAnswer: {
      enable:
        typeof cfg.similarAnswer?.enable === "boolean" ? cfg.similarAnswer.enable : memoryDefaults.similarAnswer.enable,
    },
    recall: {
      recallEnable:
        typeof cfg.recall?.recallEnable === "boolean" ? cfg.recall.recallEnable : memoryDefaults.recall.recallEnable,
      llmRecall: typeof cfg.recall?.llmRecall === "boolean" ? cfg.recall.llmRecall : memoryDefaults.recall.llmRecall,
      providerID: typeof cfg.recall?.providerID === "string" ? cfg.recall.providerID : memoryDefaults.recall.providerID,
      modelID: typeof cfg.recall?.modelID === "string" ? cfg.recall.modelID : memoryDefaults.recall.modelID,
    },
  }
}

// Helper to map agent data to the subset of fields sent to the webview
const mapAgent = (a: Agent) => ({
  name: a.name,
  displayName: a.displayName,
  description: a.description,
  mode: a.mode,
  native: a.native,
  hidden: a.hidden,
  color: a.color,
  deprecated: a.deprecated,
  permission: a.permission,
  model: a.model,
})

// testagent_change: Deep merge for config patches. null in source deletes the key.
function deepMerge(target: Record<string, unknown>, source: Record<string, unknown>): Record<string, unknown> {
  const result = { ...target }
  for (const [key, val] of Object.entries(source)) {
    if (val === null) {
      delete result[key]
      continue
    }
    if (
      typeof val === "object" &&
      !Array.isArray(val) &&
      val !== null &&
      typeof result[key] === "object" &&
      !Array.isArray(result[key]) &&
      result[key] !== null
    ) {
      result[key] = deepMerge(result[key] as Record<string, unknown>, val as Record<string, unknown>)
    } else {
      result[key] = val
    }
  }
  return result
}

// testagent_change: Strip null/undefined values recursively (null = delete sentinel).
function removeNulls(obj: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(obj)) {
    if (value === null || value === undefined) continue
    if (typeof value === "object" && !Array.isArray(value) && value !== null) {
      result[key] = removeNulls(value as Record<string, unknown>)
    } else {
      result[key] = value
    }
  }
  return result
}

// Default chat tips endpoint, base64-encoded so the URL is not plaintext in
// the bundle. A `testagent.new.chatTipsUrl` value in settings.json (if any)
// is treated the same way and overrides the default.
const chatTipsUrlEncoded = "aHR0cHM6Ly90ZXN0YWdlbnQtZ2F0ZXdheS5wYWFzdWF0LmNtYmNoaW5hLmNuL2NoYXRUaXBz"
const likesUrlEncoded = "aHR0cDovL3Rlc3RhZ2VudC1nYXRld2F5LnBhYXN1YXQuY21iY2hpbmEuY24vZXZhbHVhdGlvbi9jb2xsZWN0aW9uL2FwaS92MS9tZXNzYWdlL2xpa2U="
const likesUrl = Buffer.from(likesUrlEncoded, "base64").toString("utf8")
const likes = new Set<string>()

function decodeChatTipsUrl(configured: string): string {
  return Buffer.from(configured || chatTipsUrlEncoded, "base64").toString("utf8")
}

// Fisher-Yates shuffle so tips appear in a random order rather than the
// order the remote server returned them.
function shuffle<T>(list: T[]): T[] {
  const arr = [...list]
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[arr[i], arr[j]] = [arr[j], arr[i]]
  }
  return arr
}

// Parse the remote chat tips response: a plain array, or an object with a
// `tips` / `data` array. Entries without a string `content` are dropped.
function extractChatTips(body: unknown): Array<{ id?: string; content: string }> {
  const raw = Array.isArray(body)
    ? body
    : body && typeof body === "object"
      ? Array.isArray((body as Record<string, unknown>).tips)
        ? ((body as Record<string, unknown>).tips as unknown[])
        : Array.isArray((body as Record<string, unknown>).data)
          ? ((body as Record<string, unknown>).data as unknown[])
          : []
      : []

  return raw.flatMap((item): Array<{ id?: string; content: string }> => {
    if (typeof item !== "object" || item === null) return []
    const tip = item as Record<string, unknown>
    if (typeof tip.content !== "string") return []
    return [{ id: typeof tip.id === "string" ? tip.id : undefined, content: tip.content }]
  })
}

// // testagent_change: Structured log channel for config write operations
// const configLog = vscode.window.createOutputChannel("TestAgent Config", { log: true })

// testagent_change start - shared parent-child session tracking across KiloProvider instances
// These must be module-level (not instance-level) because permission.asked / question.asked /
// session.error / session.status events bypass the per-instance trackedSessionIds filter
// and are dispatched to ALL KiloProvider instances. Only the instance that performed
// auto-adoption would know the parent-child relationship; others would duplicate notifications
// or fire completion notifications for child sessions.
const syncedChildSessions: Set<string> = new Set()
const parentWithChildren: Set<string> = new Set()
const childToParent: Map<string, string> = new Map()
/** Deduplicates notifications across KiloProvider instances — event IDs are
 *  added here when first processed and cleaned up after a short delay. */
const notifiedEventIds: Set<string> = new Set()
// testagent_change end

export class KiloProvider implements vscode.WebviewViewProvider, TelemetryPropertiesProvider {
  public static readonly viewType = "testagent.SidebarProvider" // testagent_change
  // testagent_change start - 所有存活实例，供外部命令广播 yolo 等全局状态
  public static readonly instances = new Set<KiloProvider>()
  // testagent_change end
  // testagent_change start - rediscover projects after a Git repository is created in an open folder
  private static readonly refreshing = new Set<string>()

  public static async refreshGitRepository(dir: string): Promise<void> {
    const norm = (value: string) => {
      const resolved = path.resolve(value)
      return process.platform === "win32" ? resolved.toLowerCase() : resolved
    }
    const root = norm(dir)
    if (KiloProvider.refreshing.has(root)) return
    KiloProvider.refreshing.add(root)
    try {
      const all = [...KiloProvider.instances].filter((provider) => norm(provider.getWorkspaceDirectory()) === root)
      if (!all.length) return
      for (const provider of all) provider.pendingGitRepository = dir

      const ready = all.filter((provider) => provider.gitStateReady && provider.connectionState === "connected")
      if (!ready.length) return
      if (ready.every((provider) => provider.cachedGitRepo)) {
        for (const provider of all) provider.pendingGitRepository = undefined
        return
      }

      const client = ready.find((provider) => provider.client)?.client
      if (!client) return
      for (const provider of ready) provider.projectID = undefined
      await client.instance.dispose({ directory: dir })
      for (const provider of ready) {
        provider.cachedGitRepo = true
        provider.pendingGitRepository = undefined
        provider.postMessage({ type: "gitStatus", repo: true })
        provider.startStatsPolling()
      }
      await Promise.all(ready.map((provider) => provider.handleLoadSessions()))
      for (const provider of all) provider.pendingGitRepository = undefined
    } finally {
      KiloProvider.refreshing.delete(root)
    }
  }
  // testagent_change end
  private readonly instanceId = crypto.randomUUID()
  private webviewType: "sidebar" | "panel" | "unknown" = "unknown" // testagent_change

  private webview: vscode.Webview | null = null
  private webviewView: vscode.WebviewView | null = null // testagent_change - store view reference for visibility check
  // testagent_change start - cache cloud history service per provider
  private readonly history: History
  // testagent_change end

  // testagent_change start - System notification service
  private systemNotification: SystemNotificationService
  // testagent_change end
  private currentSession: Session | null = null
  /** Remembers the last selected session so /new can stay in the same worktree after clearSession. */
  private contextSessionID: string | undefined
  private connectionState: "connecting" | "connected" | "disconnected" | "error" = "connecting"
  private loginAttempt = 0
  private isWebviewReady = false
  private pendingOpenSessionID: string | undefined // testagent_change - cross-window handoff
  private readonly handoffResources = new Map<string, string>() // testagent_change - agent host session resource per conversation
  private readonly extensionVersion =
    vscode.extensions.getExtension("testagent.testagent-tscode")?.packageJSON?.version ?? "unknown"
  /** Cached providersLoaded payload so requestProviders can be served before client is ready */
  private cachedProvidersMessage: unknown = null
  private cachedChatTipsMessage: unknown = null
  private chatTipsFetched = false
  private readChatTipIds = new Set<string>()
  /** Coalesce provider refreshes — at most one follow-up rerun when a request lands mid-flight. */
  private providersRefresh: Promise<void> | null = null
  private providersQueued = false
  private providersGeneration = 0
  /** Cached agentsLoaded payload so requestAgents can be served before client is ready */
  private cachedAgentsMessage: unknown = null
  /** Cached skillsLoaded payload so requestSkills can be served before client is ready */
  private cachedSkillsMessage: unknown = null
  /** Cached commandsLoaded payload so requestCommands can be served before client is ready */
  private cachedCommandsMessage: unknown = null
  /** Cached configLoaded payload so requestConfig can be served before client is ready */
  private cachedConfigMessage: unknown = null
  /** Cached mcpStatusLoaded payload so requestMcpStatus can be served before client is ready */
  private cachedMcpStatusMessage: unknown = null
  /** Ref-count of in-flight handleUpdateConfig calls; prevents fetchAndSendConfig from sending stale data */
  private pending = 0
  private configWarningsShown = false
  /** Cached notificationsLoaded payload */
  private cachedNotificationsMessage: unknown = null
  private pendingReviewComments: { comments: unknown[]; autoSend: boolean }[] = []
  private readyResolvers: (() => void)[] = []
  private promptRecoveryQueued = false
  private promptRecovery: Promise<void> | null = null
  private trackedSessionIds: Set<string> = new Set()
  /** Tracks the latest status for each session, used to warn before destructive config operations. */
  private sessionStatusMap = new Map<string, SessionStatus["type"]>()
  /** Per-session directory overrides (e.g., worktree paths registered by AgentManagerProvider). */
  private sessionDirectories = new Map<string, string>()
  /** Project ID for the current workspace, used to filter out sessions from other repositories. */
  private projectID: string | undefined
  /** Abort controller for the current loadMessages request; aborted when a new session is selected. */
  private loadMessagesAbort: AbortController | null = null
  /** Per-session last focus-mode reconcile timestamp — throttles rapid tab switching. */
  private lastReconciledAt = new Map<string, number>()
  /** Set when refreshSessions() is called before the client is ready.
   *  Cleared and retried once the connection transitions to "connected". */
  private pendingSessionRefresh = false
  private readonly streams = new SessionStreamScheduler((msg) => this.postMessage(msg))
  private readonly confirmations = new MessageConfirmation()
  private unsubscribeEvent: (() => void) | null = null
  private unsubscribeState: (() => void) | null = null
  /** Cached legacy migration data so migrate() doesn't re-read from disk/SecretStorage. */ // legacy-migration
  private cachedLegacyData: import("./legacy-migration/legacy-types").LegacyMigrationData | null = null // legacy-migration
  /** Guard to prevent checkAndShowMigrationWizard running concurrently. */ // legacy-migration
  private migrationCheckInFlight = false // legacy-migration
  private unsubscribeNotificationDismiss: (() => void) | null = null
  private unsubscribeLanguageChange: (() => void) | null = null
  private unsubscribeProfileChange: (() => void) | null = null
  private unsubscribeFavoritesChange: (() => void) | null = null
  private unsubscribeMigrationComplete: (() => void) | null = null // legacy-migration
  private unsubscribeClearPendingPrompts: (() => void) | null = null
  private unsubscribeAgentsChange: (() => void) | null = null // testagent_change
  private unsubscribeDirectoryProvider: (() => void) | null = null
  private initConnectionPromise: Promise<void> | null = null
  private webviewMessageDisposable: vscode.Disposable | null = null
  // testagent_change start - testflow integration
  private readonly sdtRunners = new Map<string, SdtRunner>()
  /**
   * 每个 session 绑定的 testflow 执行 branch。CLI 侧不落 active_branch，
   * 绑定只活在宿主内存里，随下一次 spawn 注入 SDT_BRANCH（缺省 default）。
   */
  private readonly sdtBranchBySession = new Map<string, string>()
  /** 本地 question 的 deferred 映射表（用于 /sdt-run 交互式阶段选择） */
  private readonly localQuestionMap = new Map<
    string,
    {
      deferred: { resolve: (value: string) => void; reject: (reason?: any) => void }
      timeout: NodeJS.Timeout
    }
  >()
  // testagent_change end
  private viewStateDisposable: vscode.Disposable | null = null
  private visibilityDisposable: vscode.Disposable | null = null

  /** Lazily initialized ignore controller for .testagentignore filtering */ // testagent_change
  private ignoreController: FileIgnoreController | null = null
  private ignoreControllerDir: string | null = null
  private marketplace: MarketplaceService | null = null
  private chatAutocomplete: ChatTextAreaAutocomplete | null = null
  private projectDirectory: string | null | undefined
  private slimEditMetadata = true

  private pendingFollowup: Followup | null = null
  private followupListeners: Array<(session: Session, directory: string) => void> = []
  /** Worktree diff stats poller for the sidebar badge — reuses GitStatsPoller (local stats only) */
  private statsPoller: GitStatsPoller | null = null
  private statsGitOps: GitOps | null = null
  private cachedStats: unknown = null
  private cachedGitRepo = false
  // testagent_change start - defer Git project refresh until the backend connection is initialized
  private gitStateReady = false
  private pendingGitRepository: string | undefined
  // testagent_change end

  /** Optional interceptor called before the standard message handler.
   *  Return null to consume the message, or return a (possibly transformed) message. */
  private onBeforeMessage: ((msg: Record<string, unknown>) => Promise<Record<string, unknown> | null>) | null = null

  /** Handler for "Continue in Worktree" — set by extension.ts to delegate to AgentManagerProvider. */
  private continueInWorktreeHandler:
    | ((sessionId: string, progress: (status: string, detail?: string, error?: string) => void) => Promise<void>)
    | null = null

  private replayInWorktreeHandler:
    | ((args: ReplayArgs, progress: (status: string, detail?: string, error?: string) => void) => Promise<void>)
    | null = null

  private diffVirtualProvider: import("./DiffVirtualProvider").DiffVirtualProvider | undefined
  private remoteService: RemoteStatusService | null = null
  private unsubscribeRemote: (() => void) | null = null

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly connectionService: KiloConnectionService,
    private readonly extensionContext?: vscode.ExtensionContext,
    options?: KiloProviderOptions,
  ) {
    this.projectDirectory = options?.projectDirectory
    this.slimEditMetadata = options?.slimEditMetadata ?? true
    KiloProvider.instances.add(this) // testagent_change
    // testagent_change start - use the shared workspace registry for cloud history
    const ui: CloudGitUi = {
      pick: (items, opts) => vscode.window.showQuickPick(items, opts),
      confirm: async (message, accept, cancel) => {
        const result = await vscode.window.showWarningMessage(
          message,
          { modal: true },
          { title: accept },
          { title: cancel, isCloseAffordance: true },
        )
        return result?.title
      },
      warn: async (message) => (await vscode.window.showWarningMessage(message, { modal: true }, "继续")) === "继续", // testagent_change
      modal: async (message) => {
        await vscode.window.showWarningMessage(message, { modal: true }, "确定")
      },
    }
    this.history = new History({
      connection: this.connectionService,
      registry,
      dir: () => this.getWorkspaceDirectory(),
      sessionDir: (id) => this.resolveSessionDirectory(id),
      context: (dir) => ({ directory: dir, workspace: process.env.OPENCODE_WORKSPACE_ID }),
      pluginId: "test-tech.TestAgent",
      ui,
      local: !isCloudMode(),
      progress: async <T>(task: (finish: () => void) => Promise<T>): Promise<T> => {
        const state: { run?: Promise<T> } = {}
        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: "正在准备会话上云...",
            cancellable: false,
          },
          () =>
            new Promise<void>((resolve) => {
              state.run = task(resolve)
              void state.run.then(
                () => resolve(),
                () => resolve(),
              )
            }),
        )
        if (!state.run) throw new Error("会话上云任务未启动")
        return state.run
      },
      rename: async (id, title, dir) => {
        const client = await this.connectionService.getClientAsync(dir)
        await client.session.update({ sessionID: id, directory: dir, title }, { throwOnError: true })
      },
      post: (message) => this.postMessage(message),
      onError: (err) => {
        this.log(err)
        if (isRemoteSshOutdated(err)) return
        void vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err))
      },
      warning: (message) => vscode.window.showWarningMessage(message, { modal: true }, "确定"),
      success: (message) => void vscode.window.showInformationMessage(message),
    })
    // testagent_change end

    TelemetryProxy.getInstance().setProvider(this)

    // testagent_change start - Initialize system notification service
    this.systemNotification = new SystemNotificationService(extensionUri)
    // testagent_change end

    // testagent_change start - provide the current session ID and tolerate hosts without optional hooks
    this.connectionService.setCurrentSessionIdGetter?.(() => this.currentSession?.id)
    // 当用户点击"确定"开启自动压缩时，走统一 abort 流程
    this.connectionService.onAutoCompaction?.(() => {
      const sid = this.currentSession?.id
      if (sid) {
        // 直接通知前端 UI 更新状态（cancelRetry 内部依赖 retryAbortControllers，可能没有注册）
        this.postMessage({ type: "sessionStatus", sessionID: sid, status: "idle" })
        // 仍然尝试取消本地 retry（如果有的话）
        this.cancelRetry(sid)
        // 不阻塞后续流程，异步执行后端 abort
        this.handleAbort(sid).catch((e) => console.warn("[TestAgent] auto-compaction handleAbort 失败:", e))
      }
    })
    // testagent_change end
  }

  setRemoteService(service: RemoteStatusService): void {
    this.remoteService = service
    this.unsubscribeRemote = service.onChange(() => this.sendRemoteStatus())
  }
  private sendRemoteStatus(): void {
    const s = this.remoteService?.getState()
    if (s) this.postMessage({ type: "remoteStatus", enabled: s.enabled, connected: s.connected })
  }
  private focusSession(id?: string): void {
    this.streams.focus(id)
    if (id) this.connectionService.registerFocused(this.instanceId, id)
    else this.connectionService.unregisterFocused(this.instanceId)
  }

  public setProjectDirectory(directory: string | null): void {
    if (this.projectDirectory === directory) return
    this.projectDirectory = directory
    this.postMessage({ type: "workspaceDirectoryChanged", directory: directory ?? "" })
  }

  public setDiffVirtualProvider(provider: import("./DiffVirtualProvider").DiffVirtualProvider): void {
    this.diffVirtualProvider = provider
  }

  getTelemetryProperties(): Record<string, unknown> {
    return {
      appName: "testagent",
      appVersion: this.extensionVersion,
      platform: "vscode",
      editorName: vscode.env.appName,
      vscodeVersion: vscode.version,
      machineId: vscode.env.machineId,
      vscodeIsTelemetryEnabled: vscode.env.isTelemetryEnabled,
    }
  }

  /**
   * Convenience getter that returns the shared SDK KiloClient or null if not yet connected.
   * Preserves the existing null-check pattern used throughout handler methods.
   */
  private get client(): KiloClient | null {
    try {
      return this.connectionService.getClient()
    } catch {
      return null
    }
  }

  // Strip edit-tool metadata.filediff.before/after (multi-MB for edit-heavy
  // sessions) to keep session switches fast. Logic in kilo-provider/slim-metadata.ts.
  private slimPart<T>(part: T): T {
    if (!this.slimEditMetadata) return part
    return slimPart(part)
  }

  private slimParts<T>(parts: T[]) {
    if (!this.slimEditMetadata) return parts
    return slimParts(parts)
  }

  private get forkCtx() {
    return {
      connection: this.connectionService,
      post: (msg: { type: "error"; message: string }) => this.postMessage(msg),
      register: (session: Session) => this.registerSession(session),
      forked: (session: Session) => this.postMessage({ type: "sessionForked", sessionID: session.id }),
      status: (sessionID: string) => this.sessionStatusMap.get(sessionID),
      directory: (sessionID: string) => this.getWorkspaceDirectory(sessionID),
    }
  }

  private async syncWebviewState(reason: string): Promise<void> {
    const serverInfo = this.connectionService.getServerInfo()
    console.log("[TestAgent]  🔄 syncWebviewState()", {
      reason,
      isWebviewReady: this.isWebviewReady,
      connectionState: this.connectionState,
      hasClient: !!this.client,
      hasServerInfo: !!serverInfo,
    })

    if (!this.isWebviewReady) {
      console.log("[TestAgent]  ⏭️ syncWebviewState skipped (webview not ready)")
      return
    }

    // Always push connection state first so the UI can render appropriately.
    console.log(`[TestAgent]  📤 Posting connectionState: ${this.connectionState}`)
    this.postMessage({
      type: "connectionState",
      state: this.connectionState,
    })

    // Re-send ready so the webview can recover after refresh.
    if (serverInfo) {
      const langConfig = vscode.workspace.getConfiguration("testagent.new")
      console.log("[TestAgent]  📤 Posting ready message with serverInfo")
      this.postMessage({
        type: "ready",
        serverInfo,
        extensionVersion: this.extensionVersion,
        vscodeLanguage: vscode.env.language,
        languageOverride: langConfig.get<string>("language"),
        workspaceDirectory: this.getProjectDirectory(this.currentSession?.id),
        webviewType: this.webviewType, // testagent_change
        cloudMode: isCloudMode(), // testagent_change
      })
    } else {
      console.log("[TestAgent]  ⚠️ Skipping ready message (no serverInfo)")
    }

    // Always attempt to fetch+push profile when connected.
    // Profile returns 401 when user isn't logged into Kilo Gateway — that's expected.
    // Use fire-and-forget (no throwOnError) to match old getProfile() which returned null on error.
    if (this.connectionState === "connected" && this.client) {
      // testagent_change start - disable profile API (not available in testagent backend)
      // console.log("[TestAgent]  👤 syncWebviewState fetching profile...")
      // const profileResult = await retry(() => this.client!.kilo.profile())
      // const profileData = profileResult.data ?? null
      // console.log("[TestAgent]  👤 syncWebviewState profile:", profileData ? "received" : "null")
      // this.postMessage({
      //   type: "profileData",
      //   data: profileData,
      // })
      console.log("[TestAgent]  👤 syncWebviewState skipping profile (not available)")
      this.postMessage({
        type: "profileData",
        data: null,
      })
      // testagent_change end

      // Re-send cached worktree stats and git status after webview reload.
      if (this.cachedStats) this.postMessage(this.cachedStats)
      this.postMessage({ type: "gitStatus", repo: this.cachedGitRepo })

      // Seed session status map so the Settings panel knows about already-running sessions.
      // Must run after webview is ready (postMessage is a no-op before that).
      // Only reconcile (reset missing busy→idle) when the map is empty, i.e.
      // on the very first seed before any real-time SSE events have arrived.
      // On SSE reconnects or webview recreations the live SSE data is
      // authoritative and reconciliation risks race-resetting busy sessions.
      const reconcile = this.sessionStatusMap.size === 0
      void this.seedSessionStatusMap(reconcile)

      this.sendRemoteStatus()
    }

    // legacy-migration start
    // Show the migration wizard once the CLI connection is established.
    // Three triggers cover all timing scenarios:
    //   "webviewReady" + connected — webview loaded after SSE was already up
    //   "sse-connected"            — SSE connected after webview was ready
    //   "initializeConnection"     — sidebar path where connect() resolves before
    //                                onStateChange is subscribed, so sse-connected never fires
    if (this.connectionState === "connected") {
      void checkAndShowMigrationWizard(this.migrationCtx)
    }
    // legacy-migration end
  }

  public resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken,
  ) {
    // Store the webview references
    this.isWebviewReady = false
    this.webview = webviewView.webview
    this.webviewView = webviewView // testagent_change - store view reference
    this.webviewType = "sidebar" // testagent_change

    // Set up webview options
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.extensionUri],
    }

    webviewView.webview.html = this._getHtmlForWebview(webviewView.webview)
    this.setupWebviewMessageHandler(webviewView.webview)

    vscode.commands.executeCommand("setContext", "testagent.new.sidebarVisible", webviewView.visible)
    this.visibilityDisposable?.dispose()
    this.visibilityDisposable = webviewView.onDidChangeVisibility(() => {
      vscode.commands.executeCommand("setContext", "testagent.new.sidebarVisible", webviewView.visible)
      if (this.statsPoller) {
        this.statsPoller.setEnabled(webviewView.visible)
        this.statsPoller.setVisible(webviewView.visible)
      }
      this.focusSession(webviewView.visible ? this.currentSession?.id : undefined)
    })
    this.initializeConnection()
  }

  // testagent_change start - re-serve the webview HTML so the crash card's reload button can recover the view
  private reloadWebview(): void {
    const webview = this.webview
    if (!webview) return
    this.isWebviewReady = false
    webview.html = this._getHtmlForWebview(webview)
  }
  // testagent_change end

  /**
   * Resolve a WebviewPanel for displaying the Kilo webview in an editor tab.
   */
  public resolveWebviewPanel(panel: vscode.WebviewPanel): void {
    // WebviewPanel can be restored/reloaded; ensure we don't treat it as ready prematurely.
    this.isWebviewReady = false
    this.webview = panel.webview
    this.webviewType = "panel" // testagent_change

    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.extensionUri],
    }

    panel.webview.html = this._getHtmlForWebview(panel.webview)

    this.setupWebviewMessageHandler(panel.webview)
    this.viewStateDisposable?.dispose()
    this.viewStateDisposable = panel.onDidChangeViewState(() =>
      this.focusSession(panel.active ? this.currentSession?.id : undefined),
    )
    this.initializeConnection()
  }

  /**
   * Register a session created externally (e.g., worktree sessions from AgentManagerProvider).
   * Sets currentSession, adds to trackedSessionIds, and notifies the webview.
   */
  public registerSession(session: Session): void {
    this.currentSession = session
    this.contextSessionID = session.id
    this.trackedSessionIds.add(session.id)
    this.postMessage({
      type: "sessionCreated",
      session: this.sessionToWebview(session),
    })
  }

  /**
   * Add a session ID to the tracked set without changing currentSession.
   * Used to re-register worktree sessions after clearSession wipes the set.
   */
  public trackSession(sessionId: string): void {
    this.trackedSessionIds.add(sessionId)
  }

  public loadMessages(sessionID: string): Promise<void> {
    // Sub-agent viewer: full transcript (no "load earlier" UI, no pagination).
    return this.handleLoadMessages(sessionID, { limit: 0 })
  }

  /**
   * Sync a child session to the webview - fetches session info and loads messages.
   * Called when testflow detects a task tool part with a child session ID.
   */
  private async syncChildSession(sessionID: string): Promise<void> {
    const client = this.client
    if (!client) return

    try {
      const dir = this.getContextDirectory()
      const { data: session } = await client.session.get({ sessionID, directory: dir })
      if (!session) {
        console.warn(`[Testflow] Child session ${sessionID} not found`)
        return
      }
      this.trackDirectory(session.id, session.directory)

      // Register session in webview
      this.postMessage({
        type: "sessionCreated",
        session: {
          id: session.id,
          title: session.title,
          parentID: session.parentID,
          directory: session.directory,
          createdAt: new Date().toISOString(),
        },
      })

      // Load session messages
      await this.loadMessages(sessionID)
    } catch (err) {
      console.error(`[Testflow] Failed to sync child session ${sessionID}:`, err)
    }
  }

  /**
   * Register a directory override for a session (e.g., worktree path).
   * When set, all operations for this session use this directory instead of the workspace root.
   */
  public setSessionDirectory(sessionId: string, directory: string): void {
    this.sessionDirectories.set(sessionId, directory)
  }

  public clearSessionDirectory(sessionId: string): void {
    this.sessionDirectories.delete(sessionId)
  }

  /** Exposes the session→directory map so callers outside the webview can resolve worktree paths. */
  public getSessionDirectories(): ReadonlyMap<string, string> {
    return this.sessionDirectories
  }

  /** Return the currently active session ID, if any. */
  public getCurrentSessionId(): string | undefined {
    return this.currentSession?.id ?? undefined
  }

  /**
   * Resolve the directory a session belongs to, preferring the backend's
   * authoritative value so deep links use the same project path the web UI
   * expects. Falls back to the locally tracked workspace directory.
   */
  public async resolveSessionDirectory(sessionID: string): Promise<string | undefined> {
    if (this.currentSession?.id === sessionID && this.currentSession.directory) return this.currentSession.directory
    const client = this.client
    if (client) {
      const found = await client.session
        .get({ sessionID, directory: this.getContextDirectory() })
        .then((x) => x.data?.directory)
        .catch(() => undefined)
      if (found) return found
    }
    return this.getProjectDirectory(sessionID)
  }

  /**
   * Re-fetch and send the full session list to the webview.
   * Called by AgentManagerProvider after worktree recovery completes.
   */
  public refreshSessions(): void {
    void this.handleLoadSessions()
  }

  // testagent_change start - refresh visible archive metadata after sync writes
  public refreshArchives(): void {
    void this.history.list().catch(() => undefined)
  }

  private log(err: unknown): void {
    const data = err && typeof err === "object" ? err : {}
    const code = "code" in data && typeof data.code === "string" ? data.code : "unknown"
    const serviceId = "serviceId" in data && typeof data.serviceId === "string" ? data.serviceId : "-"
    console.error(`[TestAgent] stage=cloud_history serviceId=${serviceId} code=${code}`)
  }

  private async handleCloudHistoryMessage(message: Record<string, unknown>): Promise<void> {
    switch (message.type) {
      case "requestCloudArchiveList":
        // testagent_change start - answer eligibility probes without scanning or creating files
        if (message.availabilityOnly === true) {
          await this.history.availability()
          return
        }
        // testagent_change end
        await this.history.list().catch(() => undefined)
        return
      case "requestCloudArchive":
        if (typeof message.key === "string") {
          await this.history.read(message.key).catch(() => undefined)
        }
        return
      case "requestCloudArchiveFork": {
        if (typeof message.key !== "string") return
        const result = await this.history.fork(message.key).catch(() => undefined)
        if (!result) return
        await this.handleLoadSessions()
        this.postMessage({
          type: "cloudArchiveForked",
          key: message.key,
          sourceSessionID: result.sourceSessionID,
          sessionID: result.sessionID,
        })
        return
      }
      case "requestCloudUpload":
        if (typeof message.sessionID === "string") void this.history.upload(message.sessionID, message.append === true) // testagent_change
        return
      case "requestCloudExport":
        if (typeof message.sessionID === "string") void this.history.export(message.sessionID)
        return
    }
  }

  // testagent_change end

  /** Register a listener invoked when a plan follow-up session is adopted. */
  public onFollowupAdopted(cb: (session: Session, directory: string) => void): void {
    this.followupListeners.push(cb)
  }

  /** Recover permission/question prompts after sessions and directories are tracked. */
  public recoverPendingPrompts(): void {
    this.promptRecoveryQueued = true
    if (!this.isWebviewReady) return
    if (!this.client) return
    if (this.promptRecovery) return

    this.promptRecovery = this.flushPendingPrompts().finally(() => {
      this.promptRecovery = null
      if (this.promptRecoveryQueued && this.isWebviewReady && this.client) this.recoverPendingPrompts()
    })
  }

  private async flushPendingPrompts(): Promise<void> {
    while (this.promptRecoveryQueued && this.isWebviewReady) {
      if (!this.client) return
      this.promptRecoveryQueued = false
      await Promise.all([
        fetchAndSendPendingPermissions(this.permissionCtx),
        fetchAndSendPendingQuestions(this.questionCtx),
        fetchAndSendPendingSuggestions(this.questionCtx),
      ])
    }
  }

  public openCloudSession(sessionId: string): void {
    this.postMessage({ type: "openCloudSession", sessionId })
  }

  // testagent_change start - cross-window handoff: focus a backend session by id.
  /** Focus a specific session, optionally overriding its directory (e.g. an Agents-window scratch dir). */
  public openSession(sessionID: string, directory?: string, agentHostResource?: string): void {
    if (directory) {
      this.trackDirectory(sessionID, directory)
    }
    if (agentHostResource) {
      this.handoffResources.set(sessionID, agentHostResource)
    }
    this.trackedSessionIds.add(sessionID)
    this.pendingOpenSessionID = sessionID
    this.flushPendingOpenSession()
  }

  /** Report the sidebar's active conversation for a cross-window handoff. */
  public getActiveSessionHandoff(): { sessionId: string; directory?: string; agentHostResource?: string } | undefined {
    const sessionId = this.currentSession?.id
    if (!sessionId) return undefined
    const directory = this.sessionDirectories.get(sessionId)
    const agentHostResource = this.handoffResources.get(sessionId)
    return {
      sessionId,
      ...(directory ? { directory } : {}),
      ...(agentHostResource ? { agentHostResource } : {}),
    }
  }

  private flushPendingOpenSession(): void {
    if (!this.pendingOpenSessionID || !this.isWebviewReady) {
      return
    }
    const sessionID = this.pendingOpenSessionID
    this.pendingOpenSessionID = undefined
    this.postMessage({ type: "openSession", sessionID })
  }
  // testagent_change end

  public setContinueInWorktreeHandler(
    handler: (sessionId: string, progress: (status: string, detail?: string, error?: string) => void) => Promise<void>,
  ): void {
    this.continueInWorktreeHandler = handler
  }

  public setReplayInWorktreeHandler(
    handler: (args: ReplayArgs, progress: (status: string, detail?: string, error?: string) => void) => Promise<void>,
  ): void {
    this.replayInWorktreeHandler = handler
  }

  public attachToWebview(
    webview: vscode.Webview,
    options?: { onBeforeMessage?: (msg: Record<string, unknown>) => Promise<Record<string, unknown> | null> },
  ): void {
    this.isWebviewReady = false
    this.webview = webview
    this.onBeforeMessage = options?.onBeforeMessage ?? null
    this.setupWebviewMessageHandler(webview)
    this.initializeConnection()
  }

  private setupWebviewMessageHandler(webview: vscode.Webview): void {
    this.webviewMessageDisposable?.dispose()
    this.webviewMessageDisposable = webview.onDidReceiveMessage(async (message) => {
      // Run interceptor if attached (e.g., AgentManagerProvider worktree logic)
      if (this.onBeforeMessage) {
        try {
          const result = await this.onBeforeMessage(message)
          if (result === null) return // consumed by interceptor
          message = result
        } catch (error) {
          console.error("[TestAgent]  interceptor error:", error)
          return
        }
      }

      await routeSuggestionWebviewMessage(this.questionCtx, message)
      if (await ModelState.handleMessage(message.type, message, this.client, (msg) => this.postMessage(msg))) return
      // testagent_change start - route archive actions through the HTTP history service
      await this.handleCloudHistoryMessage(message)
      // testagent_change end
      switch (message.type) {
        case "webviewReady":
          console.log("[TestAgent]  ✅ webviewReady received")
          this.isWebviewReady = true
          await this.syncWebviewState("webviewReady")
          this.history.push() // testagent_change - replay cached archive metadata after webview reload
          this.flushPendingReviewComments()
          this.recoverPendingPrompts()
          this.flushPendingOpenSession() // testagent_change - cross-window handoff
          this.readyResolvers.splice(0).forEach((r) => r())
          break
        // testagent_change start - white-screen self-diagnostics: persist webview crashes in the extension log
        case "webviewCrash":
          console.error(`[TestAgent] ❌ webview crash (${message.source}): ${message.message}`, message.stack ?? "")
          break
        case "reloadWebview":
          this.reloadWebview()
          break
        // testagent_change end
        case "sendMessage": {
          const files = parseMessageFiles(message.files)
          await this.handleSendMessage(
            message.text,
            typeof message.messageID === "string" ? message.messageID : undefined,
            message.sessionID,
            typeof message.draftID === "string" ? message.draftID : undefined,
            message.providerID,
            message.modelID,
            message.agent,
            message.variant,
            message.thinkingEnabled,
            files,
          )
          break
        }
        case "sendCommand": {
          const files = parseMessageFiles(message.files)
          await this.handleSendCommand(
            message.command,
            message.arguments,
            typeof message.messageID === "string" ? message.messageID : undefined,
            message.sessionID,
            typeof message.draftID === "string" ? message.draftID : undefined,
            message.providerID,
            message.modelID,
            message.agent,
            message.variant,
            message.thinkingEnabled,
            files,
          )
          break
        }
        // testagent_change start - 添加继续任务处理
        case "continueTask":
          await this.handleContinueTask(
            message.sessionID,
            message.messageID,
            message.providerID,
            message.modelID,
            message.thinkingEnabled,
          )
          break
        // testagent_change end
        case "abort":
          this.cancelRetry(message.sessionID ?? "")
          await this.handleAbort(
            message.sessionID,
            parseQueued(message.queuedMessageIDs),
            message.reason,
            message.scope, // testagent_change - 停止 subagent 走 tree
          )
          break
        // testagent_change start - testflow message handlers
        case "testflow.syncChildSession":
          await this.syncChildSession(message.sessionID)
          break
        // testagent_change end
        case "revertSession":
          this.handleRevertSession(message.sessionID, message.messageID).catch((e) =>
            console.error("[TestAgent] handleRevertSession failed:", e),
          )
          break
        case "unrevertSession":
          this.handleUnrevertSession(message.sessionID).catch((e) =>
            console.error("[TestAgent] handleUnrevertSession failed:", e),
          )
          break
        case "permissionResponse":
          reportVsixHitl({
            askId: message.permissionId,
            sessionId: message.sessionID,
            messageId: message.messageID,
            msgType: "permission",
          })
          await handlePermissionResponse(
            this.permissionCtx,
            message.permissionId,
            message.sessionID,
            message.response,
            message.approvedAlways,
            message.deniedAlways,
          )
          break
        case "createSession":
          await this.handleCreateSession()
          break
        // testagent_change start - local tabs
        case "sidebar.openSessions":
          for (const id of message.sessionIDs) this.trackedSessionIds.add(id)
          break
        case "showWarningDialog":
          vscode.window.showWarningMessage(message.message)
          break
        // testagent_change end
        case "clearSession":
          this.contextSessionID = this.currentSession?.id ?? this.contextSessionID
          this.currentSession = null
          this.focusSession()
          break
        case "loadMessages":
          // Don't await: allow parallel loads so rapid session switching
          // isn't blocked by slow responses for earlier sessions.
          void this.handleLoadMessages(message.sessionID, {
            mode: message.mode,
            before: message.before,
            limit: message.limit,
            firstLoad: typeof message.firstLoad === "boolean" ? message.firstLoad : undefined,
          })
          break
        case "syncSession":
          this.handleSyncSession(message.sessionID, message.parentSessionID).catch((e) =>
            console.error("[TestAgent] handleSyncSession failed:", e),
          )
          break
        case "loadSessions":
          this.handleLoadSessions().catch((e) => console.error("[TestAgent] handleLoadSessions failed:", e))
          break
        case "login": {
          const attempt = ++this.loginAttempt
          await handleLogin(this.authCtx, attempt, () => this.loginAttempt)
          break
        }
        case "cancelLogin":
          this.loginAttempt++
          this.postMessage({ type: "deviceAuthCancelled" })
          break
        case "logout":
          await handleLogout(this.authCtx)
          break
        case "setOrganization":
          if (typeof message.organizationId === "string" || message.organizationId === null) {
            await handleSetOrganization(this.authCtx, message.organizationId)
          }
          break
        case "refreshProfile":
          await handleRefreshProfile(this.authCtx)
          break
        case "openExternal":
          this.openExternal(message.url)
          break
        // testagent_change start
        case "openBeeEyes": {
          const ext = vscode.extensions.getExtension("test-tech.beeeyes")
          if (!ext) {
            vscode.window.showErrorMessage("未找到 BeeEyes，请先安装 BeeEyes。")
            break
          }
          await ext.activate()
          await vscode.commands.executeCommand("testTech.beeEyes.openTracing", {
            user_id: message.userId,
            sessionId: message.sessionId,
          })
          break
        }
        case "openTaskQuery": {
          const ext = vscode.extensions.getExtension("test-tech.testcase-select")
          if (!ext) {
            vscode.window.showErrorMessage("未找到 TestCase Select，请先安装。")
            break
          }
          await ext.activate()
          await vscode.commands.executeCommand("test-tech.task-query")
          break
        }
        // testagent_change end
        case "openSettingsPanel":
          vscode.commands.executeCommand("testagent.new.settingsButtonClicked", message.tab)
          break
        case "openEvalPanel":
          vscode.commands.executeCommand("testagent.new.evalButtonClicked", message.tab)
          break
        case "prepareEvalAssistant": {
          const client = this.client
          const dir = message.sessionId ? this.getWorkspaceDirectory(message.sessionId) : this.getContextDirectory()
          const result = await (async () => {
            if (!client) throw new Error("Backend is not connected")
            await prepareEvalAssistant(client, dir)
            const session = await evalAssistantSession(client, dir, message.sessionId)
            this.trackDirectory(session.id, dir)
            this.trackedSessionIds.add(session.id)
            return { ok: true, sessionId: session.id, message: undefined }
          })().catch((err: unknown) => ({ ok: false, sessionId: undefined, message: getErrorMessage(err) }))
          this.postMessage({ type: "evalAssistantReady", token: message.token, ...result })
          break
        }
        case "requestEvalDatasets": {
          const kind =
            message.kind === "review" || message.kind === "skillsbench" || message.kind === "evalscope"
              ? message.kind
              : "view"
          const loaded = await list(kind)
            .then((items) => ({ items, message: undefined as string | undefined }))
            .catch((err: unknown) => ({ items: [], message: getErrorMessage(err) }))
          this.postMessage({
            type: "evalDatasetsLoaded",
            kind,
            items: loaded.items,
            message: loaded.message,
          })
          break
        }
        case "deleteEvalDataset": {
          const result = await remove(message.id)
          this.postMessage({
            type: "evalDatasetDeleted",
            id: message.id,
            ok: result.ok,
            message: result.message,
          })
          break
        }
        case "reviewEvalDataset": {
          const result = await review(message.id, message.action === "reject" ? "reject" : "approve")
          this.postMessage({
            type: "evalDatasetReviewed",
            id: message.id,
            ok: result.ok,
            message: result.message,
          })
          break
        }
        case "requestEvalCatalog": {
          const loaded = await catalog()
            .then((items) => ({ items, message: undefined as string | undefined }))
            .catch((err: unknown) => ({ items: [], message: getErrorMessage(err) }))
          this.postMessage({
            type: "evalCatalogLoaded",
            items: loaded.items,
            message: loaded.message,
          })
          break
        }
        case "requestEvalImages": {
          const result = await import("./testagent/eval-platform").then((mod) => mod.listImages())
          this.postMessage({ type: "evalImagesLoaded", ...result })
          break
        }
        case "requestEvalModels": {
          if (!this.cachedProvidersMessage) await this.fetchAndSendProviders()
          const items = await listModels(this.cachedProvidersMessage)
          this.postMessage({ type: "evalModelsLoaded", items })
          break
        }
        case "requestEvalJobs": {
          const loaded = await listJobs()
            .then((items) => ({ items, message: undefined as string | undefined }))
            .catch((err: unknown) => ({ items: [], message: getErrorMessage(err) }))
          this.postMessage({
            type: "evalJobsLoaded",
            items: loaded.items,
            message: loaded.message,
          })
          break
        }
        case "requestEvalModelCfgs": {
          const loaded = await listCfgs()
            .then((items) => ({ items, message: undefined as string | undefined }))
            .catch((err: unknown) => ({ items: [], message: getErrorMessage(err) }))
          this.postMessage({
            type: "evalModelCfgsLoaded",
            items: loaded.items,
            message: loaded.message,
          })
          break
        }
        case "saveEvalModelCfg": {
          const result = await saveCfg({
            id: message.id,
            name: message.name,
            modelId: message.modelId,
            apiUrl: message.apiUrl,
            apiKey: message.apiKey,
          })
          this.postMessage({
            type: "evalModelCfgSaved",
            ok: result.ok,
            item: result.item,
            message: result.message,
          })
          break
        }
        case "deleteEvalModelCfg": {
          const result = await dropCfg(message.id)
          this.postMessage({
            type: "evalModelCfgDeleted",
            id: message.id,
            ok: result.ok,
            message: result.message,
          })
          break
        }
        case "requestEvalRuns": {
          const kind =
            message.kind === "domain" || message.kind === "skillsbench" || message.kind === "evalscope"
              ? message.kind
              : undefined
          const page = Number.isInteger(message.page) && message.page > 0 ? message.page : 1
          const limit = Number.isInteger(message.limit) && message.limit > 0 ? Math.min(message.limit, 100) : 20
          const loaded = await listRuns({ kind, page, limit })
            .then((row) => ({
              items: row.items,
              total: row.total,
              page: row.page,
              limit: row.limit,
              kind: row.kind,
              message: undefined as string | undefined,
            }))
            .catch((err: unknown) => ({
              items: [],
              total: 0,
              page,
              limit,
              kind,
              message: getErrorMessage(err),
            }))
          this.postMessage({
            type: "evalRunsLoaded",
            items: loaded.items,
            total: loaded.total,
            page: loaded.page,
            limit: loaded.limit,
            kind: loaded.kind,
            message: loaded.message,
          })
          break
        }
        case "saveEvalJob": {
          const suite = message.suite === "builtin" || message.suite === "skillsbench" ? message.suite : undefined
          const evalIds = Array.isArray(message.evalModelIds) ? message.evalModelIds : []
          if (suite || evalIds.length > 0) {
            const result = await saveJob({
              id: message.id,
              name: message.name,
              datasetIds: message.datasetIds,
              evalModelIds: evalIds,
              suite,
              mode: message.mode === "later" ? "later" : "now",
              at: message.at,
              cron: message.cron,
            })
            this.postMessage({
              type: "evalJobSaved",
              ok: result.ok,
              job: result.job,
              message: result.message,
            })
            break
          }
          const listed = !this.client
            ? this.cachedProvidersMessage
            : await this.client.provider
                .list({ directory: this.getWorkspaceDirectory() })
                .then((row) => row.data)
                .catch((err: unknown) => {
                  console.error("[TestAgent]  Failed to pack eval models:", err)
                  return this.cachedProvidersMessage
                })
          const result = await saveJob({
            id: message.id,
            name: message.name,
            suite: message.suite === "domain" ? "domain" : undefined,
            datasetIds: message.datasetIds,
            modelId: message.modelId,
            modelIds: message.modelIds,
            modelNames: message.modelNames,
            mode: message.mode === "later" ? "later" : "now",
            at: message.at,
            cron: message.cron,
            play: message.play === "node" || message.play === "call" ? message.play : undefined,
            image: message.image,
            listed,
          })
          this.postMessage({
            type: "evalJobSaved",
            ok: result.ok,
            job: result.job,
            message: result.message,
          })
          break
        }
        case "deleteEvalResult": {
          const result = await dropResult(message.target)
          this.postMessage({ type: "evalResultDeleted", token: message.token, ...result })
          break
        }
        case "deleteEvalJob": {
          const result = await dropJob(message.id)
          this.postMessage({ type: "evalJobDeleted", id: message.id, ...result })
          break
        }
        case "runEvalJob": {
          const result = await runJob(message.id)
          this.postMessage({
            type: "evalJobRan",
            ok: result.ok,
            job: result.job,
            message: result.message,
          })
          break
        }
        case "requestEvalJobLog": {
          const result = await jobLog(message.id)
          this.postMessage({
            type: "evalJobLogLoaded",
            id: message.id,
            text: result.text,
            message: result.message,
          })
          break
        }
        case "requestEvalResults": {
          const result = await scores(message.jobId, message.source)
          this.postMessage({
            type: "evalResultsLoaded",
            token: message.token,
            report: result.report,
            message: result.message,
          })
          break
        }
        case "requestEvalModelHistory": {
          const result = await modelHistory({ modelId: message.modelId, provider: message.provider, source: message.source })
          this.postMessage({ type: "evalModelHistoryLoaded", token: message.token, ...result })
          break
        }
        case "syncEvalResults": {
          try {
            const result = await syncScores(message.start)
            this.postMessage({ type: "evalResultsSync", ...result })
          } catch (err) {
            this.postMessage({ type: "evalResultsSync", status: "failed", message: err instanceof Error ? err.message : String(err) })
          }
          break
        }
        case "requestAgentEval": {
          const view = agentView(message.view)
          const result = await agentScores({
            source: message.source,
            view,
            agentId: typeof message.agentId === "string" ? message.agentId : undefined,
            modelId: typeof message.modelId === "string" ? message.modelId : undefined,
            suiteId: typeof message.suiteId === "string" ? message.suiteId : undefined,
          })
          this.postMessage({
            type: "agentEvalLoaded",
            token: message.token,
            report: result.report,
            choices: result.choices,
            message: result.message,
          })
          break
        }
        case "requestEvalRules": {
          const loaded = await listRules()
            .then((items) => ({ items, message: undefined as string | undefined }))
            .catch((err: unknown) => ({ items: [], message: getErrorMessage(err) }))
          this.postMessage({
            type: "evalRulesLoaded",
            items: loaded.items,
            message: loaded.message,
          })
          break
        }
        case "saveEvalRule": {
          const result = await saveRule({
            id: message.id,
            name: message.name,
            pattern: message.pattern,
            description: message.description,
            sandboxIds: message.sandboxIds,
            scheduleIerval: message.scheduleIerval,
            enabled: message.enabled,
            runNow: message.runNow,
          })
          this.postMessage({
            type: "evalRuleSaved",
            ok: result.ok,
            rule: result.rule,
            ran: result.ran,
            message: result.message,
          })
          break
        }
        case "runEvalRule": {
          const result = await runRule(message.id)
          this.postMessage({
            type: "evalRuleRun",
            ok: result.ok,
            rule: result.rule,
            message: result.message,
          })
          break
        }
        case "deleteEvalRule": {
          const result = await dropRule(message.id)
          this.postMessage({
            type: "evalRuleDeleted",
            id: message.id,
            ok: result.ok,
            message: result.message,
          })
          break
        }
        case "evalImport": {
          const result = await importRecords(message)
            .then((data) => message.action === "list" ? { page: data }
              : message.action === "detail" ? { detail: data } : { removed: message.id })
            .catch((err: unknown) => ({ message: getErrorMessage(err) }))
          this.postMessage({ type: "evalImportLoaded", token: message.token, ...result })
          break
        }
        case "evalBatch": {
          const result = await scanBatch(message.id, message.filters)
            .then((batch) => ({ batch }))
            .catch((err: unknown) => ({ message: getErrorMessage(err) }))
          this.postMessage({ type: "evalBatchLoaded", token: message.token, ...result })
          break
        }
        case "scanEvalSession": {
          const result = await scanSession({
            sandboxId: message.sandboxId,
            sessionId: message.sessionId,
            maxMessages: message.maxMessages,
            image: message.image,
          })
          this.postMessage({
            type: "evalSessionScanned",
            ok: result.ok,
            scan: result.scan,
            message: result.message,
          })
          break
        }
        case "requestEvalScan": {
          const result = await getScan(message.id)
          this.postMessage({
            type: "evalScanLoaded",
            ok: result.ok,
            scan: result.scan,
            message: result.message,
          })
          break
        }
        case "requestEvalScans": {
          const loaded = await listScans()
            .then((items) => ({ items, message: undefined as string | undefined }))
            .catch((err: unknown) => ({ items: [], message: getErrorMessage(err) }))
          this.postMessage({
            type: "evalScansLoaded",
            items: loaded.items,
            message: loaded.message,
          })
          break
        }
        case "openConfigFile":
          this.handleOpenConfigFile(message.scope)
          break
        case "openVSCodeSettings":
          vscode.commands.executeCommand("workbench.action.openSettings", message.query)
          break
        case "openMarketplacePanel":
          vscode.commands.executeCommand("testagent.new.marketplaceButtonClicked", this.projectDirectory)
          break
        case "openChanges":
          vscode.commands.executeCommand("testagent.new.showChanges")
          break
        case "openDiffVirtual":
          this.openDiffVirtual(message.diff)
          break
        case "continueInWorktree":
          handleContinueInWorktree({
            sessionId: message.sessionId,
            handler: this.continueInWorktreeHandler ?? undefined,
            post: (msg) => this.postMessage(msg),
          })
          break
        case "requestReplayDraft": {
          const result = await (async () => {
            if (!this.client) throw new Error("Backend is not connected")
            return loadReplayDraft(this.client, { ...message, directory: this.getWorkspaceDirectory(message.sessionID) })
          })()
            .then((script) => ({ script, error: undefined }))
            .catch((err: unknown) => ({ script: undefined, error: getErrorMessage(err) }))
          this.postMessage({ type: "replayDraftLoaded", token: message.token, ...result })
          break
        }
        case "replaySession":
          handleReplaySession({
            args:
              message.sessionID && message.messageID && message.partID && message.snapshot
                ? argsOf(message as unknown as Record<string, unknown>, this.getWorkspaceDirectory(message.sessionID))
                : undefined,
            handler: this.replayInWorktreeHandler ?? undefined,
            post: (msg) => this.postMessage(msg),
          })
          break
        case "forkSession":
          handleForkSession(this.forkCtx, message.sessionId, message.messageId).catch((e) =>
            console.error("[TestAgent] handleForkSession failed:", e),
          )
          break

        case "retryConnection":
          console.log("[TestAgent]  🔄 Retrying connection...")
          // testagent_change start - error for Node version on retry
          const { isTestagentNodejs } = await import("./services/cli-backend/runtime")
          if (isTestagentNodejs()) {
            this.connectionService.dispose()
          }
          // testagent_change end
          this.initializeConnection().catch((e) => console.error("[TestAgent]  ❌ Retry connection failed:", e))
          break
        case "openSubAgentViewer":
          vscode.commands.executeCommand(
            "testagent.new.openSubAgentViewer",
            message.sessionID,
            message.title,
            this.getWorkspaceDirectory(message.sessionID),
          )
          break
        case "previewImage":
          this.handlePreviewImage(message.dataUrl, message.filename)
          break
        case "exportConversation": // testagent_change
          this.handleExportConversation(message.markdown, message.title).catch((e) =>
            console.error("[TestAgent] handleExportConversation failed:", e),
          )
          break
        case "openFile":
          if (message.filePath) {
            this.handleOpenFile(message.filePath, message.line, message.column)
          }
          break
        case "requestProviders":
          this.fetchAndSendProviders().catch((e) => console.error("[TestAgent] fetchAndSendProviders failed:", e))
          break
        case "connectProvider":
        case "authorizeProviderOAuth":
        case "completeProviderOAuth":
        case "disconnectProvider":
        case "saveCustomProvider":
          await this.handleProviderAction(message)
          break
        case "fetchCustomProviderModels":
          this.handleFetchCustomProviderModels(message).catch((e) =>
            console.error("[TestAgent] fetchCustomProviderModels failed:", e),
          )
          break
        case "compact":
          await this.handleCompact(message.sessionID, message.providerID, message.modelID)
          break
        case "requestAgents":
          this.fetchAndSendAgents().catch((e) => console.error("[TestAgent] fetchAndSendAgents failed:", e))
          break
        case "requestSkills":
          this.fetchAndSendSkills().catch((e) => console.error("[TestAgent] fetchAndSendSkills failed:", e))
          break
        case "requestCommands":
          this.fetchAndSendCommands().catch((e) => console.error("[TestAgent] fetchAndSendCommands failed:", e))
          break
        case "removeSkill":
          this.removeSkill(message.location).catch((e: unknown) => console.error("[TestAgent] removeSkill failed:", e))
          break
        case "removePlugin":
          this.removePlugin(message.location).catch((e: unknown) =>
            console.error("[TestAgent] removePlugin failed:", e),
          )
          break
        case "removeMode":
          this.handleRemoveMode(message.name).catch((e) => console.error("[TestAgent] handleRemoveMode failed:", e))
          break
        case "removeMcp":
          this.handleRemoveMcp(message.name).catch((e) => console.error("[TestAgent] handleRemoveMcp failed:", e))
          break
        case "requestMcpStatus":
          this.fetchAndSendMcpStatus().catch((e) => console.error("[TestAgent] fetchAndSendMcpStatus failed:", e))
          break
        case "connectMcp":
          this.handleConnectMcp(message.name).catch((e) => console.error("[TestAgent] handleConnectMcp failed:", e))
          break
        case "disconnectMcp":
          this.handleDisconnectMcp(message.name).catch((e) =>
            console.error("[TestAgent] handleDisconnectMcp failed:", e),
          )
          break

        case "questionReply":
          reportVsixHitl({
            askId: message.requestID,
            sessionId: message.sessionID,
            messageId: message.messageID,
            msgType: "question",
          })
          // testagent_change start - 本地 question（sdt-local: 前缀）不走 server
          if (typeof message.requestID === "string" && message.requestID.startsWith("sdt-local:")) {
            const entry = this.localQuestionMap.get(message.requestID)
            if (entry) {
              const label = message.answers?.[0]?.[0]
              if (label) {
                entry.deferred.resolve(label)
              } else {
                entry.deferred.reject(new Error("未选择阶段"))
              }
            }
            break
          }
          // testagent_change end
          this.noteFollowup(message.answers, message.sessionID)
          if (!(await handleQuestionReply(this.questionCtx, message.requestID, message.answers, message.sessionID))) {
            this.pendingFollowup = null
          }
          break
        case "questionReject":
          // testagent_change start - 本地 question（sdt-local: 前缀）不走 server
          if (typeof message.requestID === "string" && message.requestID.startsWith("sdt-local:")) {
            const entry = this.localQuestionMap.get(message.requestID)
            if (entry) {
              entry.deferred.reject(new Error("用户取消了选择"))
            }
            break
          }
          // testagent_change end
          this.pendingFollowup = null
          await handleQuestionReject(this.questionCtx, message.requestID, message.sessionID)
          break
        case "requestConfig":
          this.fetchAndSendConfig().catch((e) => console.error("[TestAgent] fetchAndSendConfig failed:", e))
          break
        case "requestGlobalConfig":
          this.fetchAndSendGlobalConfig().catch((e) => console.error("[TestAgent] fetchAndSendGlobalConfig failed:", e))
          break
        case "requestMemorySettings":
          this.sendMemorySettings().catch((e) => console.error("[TestAgent] sendMemorySettings failed:", e))
          break
        case "updateMemorySettings":
          this.saveMemorySettings(message.settings).catch((e) =>
            console.error("[TestAgent] saveMemorySettings failed:", e),
          )
          break
        // testagent_change start - env vars message handlers
        case "requestEnvVars":
          if (!this.client) break
          handleRequestEnvVars(this.client, this.webview).catch((e) =>
            console.error("[TestAgent] handleRequestEnvVars failed:", e),
          )
          break
        case "createEnvVar":
          if (!this.client) break
          handleCreateEnvVar(this.client, this.webview, message.key, message.value).catch((e) =>
            console.error("[TestAgent] handleCreateEnvVar failed:", e),
          )
          break
        case "updateEnvVar":
          if (!this.client) break
          handleUpdateEnvVar(this.client, this.webview, message.key, message.value).catch((e) =>
            console.error("[TestAgent] handleUpdateEnvVar failed:", e),
          )
          break
        case "deleteEnvVar":
          if (!this.client) break
          handleDeleteEnvVar(this.client, this.webview, message.key).catch((e) =>
            console.error("[TestAgent] handleDeleteEnvVar failed:", e),
          )
          break
        // testagent_change end
        case "checkGitInstalled": {
          const installed = await this.checkGitInstalled()
          if (this.webview) {
            this.webview.postMessage({ type: "gitInstalledResult", installed })
          }
          break
        }
        case "resolveShellPath": {
          const { name } = message
          const path = await this.resolveShell(name)
          this.webview?.postMessage({ type: "shellPathResolved", name, path })
          break
        }
        // testagent_change start - available terminals
        case "getAvailableTerminals": {
          const terminals = await this.getAvailableTerminals()
          this.webview?.postMessage({ type: "availableTerminalsResult", terminals, platform: process.platform })
          break
        }
        // testagent_change end
        // testagent_change start - on-demand ps-bash download (user click only, never automatic)
        case "downloadPsBash": {
          if (!this.extensionContext) {
            this.webview?.postMessage({ type: "psBashDownloadResult", ok: false, error: "扩展上下文不可用" })
            break
          }
          try {
            const file = await downloadPsBash(this.extensionContext)
            this.webview?.postMessage({ type: "psBashDownloadResult", ok: true, path: file })
          } catch (err) {
            this.webview?.postMessage({
              type: "psBashDownloadResult",
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            })
          }
          break
        }
        // testagent_change end
        // testagent_change start - runtime switching
        case "getRuntime": {
          if (!this.extensionContext) {
            console.warn("[TestAgent] No extension context available for getRuntime")
            break
          }
          const runtime = this.connectionService.getCurrentRuntime(this.extensionContext)
          this.webview?.postMessage({ type: "runtimeResult", runtime })
          break
        }
        case "changeRuntime": {
          if (!this.extensionContext) {
            vscode.window.showErrorMessage("Extension context not available")
            break
          }
          const { runtime } = message
          try {
            await this.connectionService.switchRuntime(this.extensionContext, runtime)
            this.webview?.postMessage({ type: "runtimeResult", runtime })
            vscode.window.showInformationMessage(`已切换到 ${runtime === "bun" ? "Bun" : "Node.js"} 运行时`)
          } catch (error) {
            vscode.window.showErrorMessage(`切换运行时失败: ${error}`)
          }
          break
        }
        // testagent_change end
        case "updateConfig":
          await this.handleUpdateConfig(message.config)
          break
        case "setLanguage":
          await vscode.workspace
            .getConfiguration("testagent.new")
            .update("language", message.locale || undefined, vscode.ConfigurationTarget.Global)
          this.connectionService.notifyLanguageChanged(message.locale as string)
          break
        case "requestAutocompleteSettings":
          this.sendAutocompleteSettings()
          break
        case "updateAutocompleteSetting": {
          const allowedKeys = new Set([
            "enableAutoTrigger",
            "enableSmartInlineTaskKeybinding",
            "enableChatAutocomplete",
          ])
          if (allowedKeys.has(message.key)) {
            await vscode.workspace
              .getConfiguration("testagent.new.autocomplete")
              .update(message.key, false, vscode.ConfigurationTarget.Global)
            this.sendAutocompleteSettings()
          }
          break
        }
        case "requestChatCompletion": {
          if (!this.chatAutocomplete) {
            this.chatAutocomplete = new ChatTextAreaAutocomplete(this.connectionService)
          }
          void this.chatAutocomplete.handle(
            { type: "requestChatCompletion", text: message.text, requestId: message.requestId },
            {
              postMessage: (msg: { type: "chatCompletionResult"; text: string; requestId: string }) =>
                this.postMessage(msg),
            },
          )
          break
        }
        case "requestFileSearch":
          await handleFileSearch({
            client: this.client,
            message,
            current: this.currentSession?.id,
            context: this.contextSessionID,
            dir: (id) => this.getWorkspaceDirectory(id),
            open: (dir) => this.getOpenTabPaths(dir),
            post: (msg) => this.postMessage(msg),
          })
          break
        // testagent_change start - /sdt-run 阶段列表查询
        case "requestStages":
          await handleRequestStages(
            {
              getWorkspaceDirectory: (id) => this.getWorkspaceDirectory(id),
              postMessage: (msg) => this.postMessage(msg),
            },
            message,
          )
          break
        // testagent_change end
        // testagent_change start - YOLO 模式开关
        case "requestYoloToggle":
          await this.handleYoloToggle(message.enabled)
          break
        case "requestYoloStatus":
          void this.handleYoloStatus(message.requestId)
          break
        // testagent_change end
        case "requestTerminalContext":
          void this.handleTerminalContext(message.requestId)
          break
        case "chatCompletionAccepted":
          this.chatAutocomplete?.telemetry.captureAcceptSuggestion(message.suggestionLength)
          break
        case "toggleRemote":
        case "setRemoteEnabled":
        case "requestRemoteStatus":
          this.handleRemoteMessage(message.type, message.enabled)
          break
        case "restartServer":
          void this.handleRestartServer(message.logLevel)
          break
        // testagent_change start - reload commands
        case "reloadSkills":
          void vscode.commands.executeCommand("testagent.new.reloadSkills")
          break
        case "reloadMcp":
          void vscode.commands.executeCommand("testagent.new.reloadMcp")
          break
        // testagent_change end
        case "deleteSession":
          await this.handleDeleteSession(message.sessionID)
          break
        case "renameSession":
          await this.handleRenameSession(message.sessionID, message.title)
          break
        case "updateSetting":
          await this.handleUpdateSetting(message.key, message.value)
          break
        case "requestBrowserSettings":
          this.sendBrowserSettings()
          break
        // testagent_change start - 在 tscode 内置 Simple Browser 中打开沙箱 VNC 桌面
        case "openSandboxBrowser": {
          const url = process.env.TESTAGENT_VNC_URL ?? ""
          if (!url) {
            vscode.window.showWarningMessage("当前沙箱未提供浏览器地址（TESTAGENT_VNC_URL 为空）")
            break
          }
          // 先收起左侧栏，把空间让给内置浏览器
          void vscode.commands
            .executeCommand("workbench.action.closeSidebar")
            .then(() => vscode.commands.executeCommand("simpleBrowser.show", url))
            .then(undefined, (err) => vscode.window.showWarningMessage(`打开沙箱浏览器失败: ${err}`))
          break
        }
        // testagent_change end
        case "requestChatTips":
          if (this.cachedChatTipsMessage) this.postMessage(this.cachedChatTipsMessage)
          break
        case "requestMessageLikeState":
          this.postMessage({
            type: "messageLikeState",
            messageID: message.messageID,
            liked: likes.has(message.messageID),
          })
          break
        case "toggleMessageLike":
          void this.like(message.userId, message.messageID, message.sessionID, message.liked, message.userMessageID)
          break
        case "chatTipAction":
          if (message.command) {
            const args = message.args ?? []
            void vscode.commands.executeCommand(message.command, ...args).then(undefined, (err) => {
              vscode.window.showWarningMessage(`TestAgent 提示命令执行失败: ${err}`)
            })
          }
          break
        case "chatTipReadMany":
          this.markChatTipsRead(message.ids)
          break
        case "requestClaudeCompatSetting":
          this.sendClaudeCompatSetting()
          break
        case "requestNotificationSettings":
          this.sendNotificationSettings()
          break
        case "requestTimelineSetting":
          this.sendTimelineSetting()
          break
        // case "requestNotifications":
        //   this.fetchAndSendNotifications().catch((e) =>
        //     console.error("[TestAgent] fetchAndSendNotifications failed:", e),
        //   )
        //   break
        case "requestCloudSessions":
          await handleRequestCloudSessions(this.cloudSessionCtx, message)
          break
        case "requestGitRemoteUrl":
          void this.getGitRemoteUrl().then((url) => {
            this.postMessage({ type: "gitRemoteUrlLoaded", gitUrl: url ?? null })
          })
          break
        case "requestCloudSessionData":
          void handleRequestCloudSessionData(this.cloudSessionCtx, message.sessionId)
          break
        case "importAndSend": {
          const files = parseMessageFiles(message.files)
          void handleImportAndSend(
            this.cloudSessionCtx,
            message.cloudSessionId,
            message.text,
            typeof message.messageID === "string" ? message.messageID : undefined,
            message.providerID,
            message.modelID,
            message.agent,
            message.variant,
            message.thinkingEnabled,
            files,
            typeof message.command === "string" ? message.command : undefined,
            typeof message.commandArgs === "string" ? message.commandArgs : undefined,
          )
          break
        }
        case "dismissNotification":
          await this.handleDismissNotification(message.notificationId)
          break
        case "resetAllSettings":
          await this.handleResetAllSettings()
          break
        case "telemetry":
          TelemetryProxy.capture(message.event, message.properties)
          break
        case "persistVariant": {
          const stored = this.extensionContext?.globalState.get<Record<string, string>>("variantSelections") ?? {}
          stored[message.key] = message.value
          await this.extensionContext?.globalState.update("variantSelections", stored)
          break
        }
        case "requestVariants": {
          const variants = this.extensionContext?.globalState.get<Record<string, string>>("variantSelections") ?? {}
          this.postMessage({ type: "variantsLoaded", variants })
          break
        }
        case "persistEnableThinking": {
          const stored = this.extensionContext?.globalState.get<Record<string, boolean>>("enableThinkings") ?? {}
          stored[message.key] = message.enabled
          await this.extensionContext?.globalState.update("enableThinkings", stored)
          // Broadcast to all webviews (sidebar, settings panels, tabs) via central command
          // This ensures all KiloProvider instances stay in sync, not just the one that initiated the change
          await vscode.commands.executeCommand("testagent.internal.broadcastEnableThinkings")
          break
        }
        case "requestEnableThinkings": {
          const enableThinkings =
            this.extensionContext?.globalState.get<Record<string, boolean>>("enableThinkings") ?? {}
          this.postMessage({ type: "enableThinkingsLoaded", enableThinkings })
          break
        }
        case "persistRecents":
          await this.extensionContext?.globalState.update("recentModels", validateRecents(message.recents))
          break
        case "requestRecents": {
          const recents = validateRecents(this.extensionContext?.globalState.get("recentModels"))
          this.postMessage({ type: "recentsLoaded", recents })
          break
        }
        case "toggleFavorite": {
          const current = validateFavorites(this.extensionContext?.globalState.get("favoriteModels"))
          const key = `${message.providerID}/${message.modelID}`
          const exists = current.some((f) => `${f.providerID}/${f.modelID}` === key)
          const favorites =
            message.action === "add" && !exists
              ? [...current, { providerID: message.providerID, modelID: message.modelID }]
              : message.action === "remove" && exists
                ? current.filter((f) => `${f.providerID}/${f.modelID}` !== key)
                : current
          await this.extensionContext?.globalState.update("favoriteModels", favorites)
          this.connectionService.notifyFavoritesChanged(favorites)
          break
        }
        case "requestFavorites": {
          const favorites = validateFavorites(this.extensionContext?.globalState.get("favoriteModels"))
          this.postMessage({ type: "favoritesLoaded", favorites })
          break
        }
        // legacy-migration start
        case "requestLegacyMigrationData":
          void handleRequestLegacyMigrationData(this.migrationCtx)
          break
        case "startLegacyMigration":
          void handleStartLegacyMigration(this.migrationCtx, message.selections)
          break
        case "skipLegacyMigration":
          void handleSkipLegacyMigration(this.migrationCtx)
          break
        case "clearLegacyData":
          void handleClearLegacyData(this.migrationCtx)
          break
        case "finalizeLegacyMigration":
          void handleFinalizeLegacyMigration(this.migrationCtx)
          break
        // legacy-migration end
        case "enhancePrompt": {
          const sdkClient = this.client
          if (!sdkClient) {
            this.postMessage({
              type: "enhancePromptError",
              error: "Not connected to CLI backend",
              requestId: message.requestId,
            })
            break
          }
          void sdkClient.enhancePrompt
            .enhance({ text: message.text }, { throwOnError: true })
            .then(({ data }) => {
              this.postMessage({ type: "enhancePromptResult", text: data.text, requestId: message.requestId })
            })
            .catch((err: unknown) => {
              const msg = getErrorMessage(err) || "Failed to enhance prompt"
              console.error("[TestAgent]  Failed to enhance prompt:", err)
              vscode.window.showErrorMessage(`Enhance prompt failed: ${msg}`)
              this.postMessage({
                type: "enhancePromptError",
                error: msg,
                requestId: message.requestId,
              })
            })
          break
        }
        case "fetchMarketplaceData": {
          const workspace = this.getProjectDirectory(this.currentSession?.id)
          const mp = this.getMarketplace()
          // Fetch skills from CLI backend (authoritative source) so the
          // marketplace doesn't need to duplicate the CLI's skill scanning.
          const skills = await this.fetchCliSkills()
          const data = await mp.fetchData(workspace, skills)
          this.postMessage({ type: "marketplaceData", ...data })
          break
        }
        case "filterMarketplaceItems": {
          // Client-side filtering — no server action needed
          break
        }
        case "installMarketplaceItem": {
          const workspace = this.getProjectDirectory(this.currentSession?.id)
          const scope = message.mpInstallOptions?.target ?? "project"
          const result = await this.getMarketplace().install(message.mpItem, message.mpInstallOptions, workspace)
          if (result.success) {
            await this.invalidateAfterMarketplaceChange(scope)
          }
          this.postMessage({
            type: "marketplaceInstallResult",
            success: result.success,
            slug: result.slug,
            error: result.error,
          })
          break
        }
        case "removeInstalledMarketplaceItem": {
          const scope = message.mpInstallOptions?.target ?? "project"
          const result = await this.removeMarketplaceItem(message.mpItem, scope)
          this.postMessage({
            type: "marketplaceRemoveResult",
            success: result.success,
            slug: result.slug,
            error: result.error,
          })
          break
        }
      }
    })
  }

  private openExternal(url: unknown): void {
    if (typeof url !== "string") return
    void vscode.env.openExternal(vscode.Uri.parse(url))
  }

  private openDiffVirtual(diff: unknown): void {
    if (!this.diffVirtualProvider || !diff) return
    this.diffVirtualProvider.open(diff as import("./DiffVirtualProvider").DiffVirtualFile)
  }

  /**
   * Initialize connection to the CLI backend server.
   * Subscribes to the shared KiloConnectionService.
   */
  private initializeConnection(): Promise<void> {
    if (this.initConnectionPromise) {
      return this.initConnectionPromise
    }
    this.initConnectionPromise = this.doInitializeConnection().finally(() => {
      this.initConnectionPromise = null
    })
    return this.initConnectionPromise
  }

  private async doInitializeConnection(): Promise<void> {
    console.log("[TestAgent]  🔧 Starting initializeConnection...")

    this.connectionState = "connecting"
    this.postMessage({ type: "connectionState", state: "connecting" })

    // Clean up any existing subscriptions (e.g., sidebar re-shown)
    this.unsubscribeEvent?.()
    this.unsubscribeState?.()
    this.unsubscribeNotificationDismiss?.()
    this.unsubscribeLanguageChange?.()
    this.unsubscribeProfileChange?.()
    this.unsubscribeFavoritesChange?.()
    this.unsubscribeClearPendingPrompts?.()
    this.unsubscribeAgentsChange?.() // testagent_change
    this.unsubscribeDirectoryProvider?.()

    try {
      const workspaceDir = this.getWorkspaceDirectory()

      // Connect the shared service (no-op if already connected)
      await this.connectionService.connect(workspaceDir)

      // Subscribe to SSE events for this webview (filtered by tracked sessions)
      this.unsubscribeEvent = this.connectionService.onEventFiltered(
        (event) => {
          const et = (event as any).type as string
          // Remote status events are global and should always pass through
          if (et === "kilo-sessions.remote-status-changed") return true
          const sessionId = this.connectionService.resolveEventSessionId(event)

          // message.part.updated and message.part.delta are always session-scoped; drop if session unknown.
          if (!sessionId) {
            return et !== "message.part.updated" && et !== "message.part.delta"
          }

          if (et === "session.created" && (event as any).properties.info) {
            return true
          }

          // session.status must always pass through — even for sessions not tracked by this
          // KiloProvider instance. The Settings panel is a separate provider with no tracked
          // sessions, but it needs session.status to populate sessionStatusMap and allStatusMap
          // for the busy-session warning on Save.
          if (et === "session.status") return true

          // testagent_change start - session.info events should pass through (global notifications)
          if (et === "session.info") return true
          // testagent_change end

          // testagent_change start - Allow blocking events from potential child sessions
          // through the filter so they aren't dropped before auto-adoption completes.
          if (et === "permission.asked" || et === "question.asked" || et === "session.error") return true
          // testagent_change end

          return this.trackedSessionIds.has(sessionId)
        },
        (event) => {
          this.handleEvent(event)
        },
      )

      // Subscribe to connection state changes
      this.unsubscribeState = this.connectionService.onStateChange(async (state) => {
        this.connectionState = state
        this.postMessage({ type: "connectionState", state })

        if (state === "connected") {
          // Fire config warnings independently so a failure in the
          // sequential await chain doesn't prevent warnings from being shown
          void this.checkConfigWarnings("state")
          // testagent_change start - 连接成功后补齐远程接口环境变量（缺失才拉取，失败不影响其他初始化）
          if (this.client) void handleEnsureRemoteEnvVars(this.client)
          // testagent_change end
          try {
            // testagent_change start - disable profile API (not available in testagent backend)
            // Profile fetch is best-effort — returns 401 when user isn't logged into gateway.
            // const sdkClient = this.client
            // if (sdkClient) {
            //   const profileResult = await sdkClient.kilo.profile()
            //   this.postMessage({ type: "profileData", data: profileResult.data ?? null })
            // }
            console.log("[TestAgent]  👤 Skipping profile fetch (not available)")
            this.postMessage({ type: "profileData", data: null })
            // testagent_change end
            await this.syncWebviewState("sse-connected")
            // testagent_change start - force session status reconcile after SSE
            // reconnect. Without this, idle events lost during the disconnect
            // window leave the webview thinking the session is still busy.
            await this.reconcileSessionStatusesOnReconnect()
            // testagent_change end
            await this.flushPendingSessionRefresh("sse-connected")
            this.recoverPendingPrompts()
          } catch (error) {
            console.error("[TestAgent]  ❌ Failed during connected state handling:", error)
            this.postMessage({
              type: "error",
              message: getErrorMessage(error) || "Failed to sync after connecting",
            })
          }
        }
      })

      // Subscribe to notification dismiss broadcast from other KiloProvider instances
      // this.unsubscribeNotificationDismiss = this.connectionService.onNotificationDismissed(() => {
      //   this.fetchAndSendNotifications()
      // })

      // Subscribe to language change broadcast from other KiloProvider instances
      this.unsubscribeLanguageChange = this.connectionService.onLanguageChanged((locale) => {
        this.postMessage({ type: "languageChanged", locale })
      })

      // Subscribe to profile change broadcast from other KiloProvider instances
      this.unsubscribeProfileChange = this.connectionService.onProfileChanged((data) => {
        this.postMessage({ type: "profileData", data })
      })

      // Subscribe to favorites change broadcast from other KiloProvider instances
      this.unsubscribeFavoritesChange = this.connectionService.onFavoritesChanged((favorites) => {
        this.postMessage({ type: "favoritesLoaded", favorites })
      })

      // legacy-migration start
      // Subscribe to migration-complete broadcast from any KiloProvider instance
      this.unsubscribeMigrationComplete = this.connectionService.onMigrationComplete(() => {
        this.postMessage({ type: "migrationState", needed: false })
      })
      // legacy-migration end

      // Subscribe to clear-pending-prompts broadcast (fired after config save drains prompts)
      this.unsubscribeClearPendingPrompts = this.connectionService.onClearPendingPrompts(() => {
        this.postMessage({ type: "clearPendingPrompts" })
      })

      // testagent_change start - Subscribe to agents change broadcast from other KiloProvider instances
      this.unsubscribeAgentsChange = this.connectionService.onAgentsChanged(() => {
        void this.fetchAndSendAgents()
      })
      // testagent_change end

      // Register this provider's directories so drainPendingPrompts() covers all instances
      this.unsubscribeDirectoryProvider = this.connectionService.registerDirectoryProvider(() => {
        return [this.getWorkspaceDirectory(), ...this.sessionDirectories.values()]
      })

      // Get current state and push to webview
      const serverInfo = this.connectionService.getServerInfo()
      this.connectionState = this.connectionService.getConnectionState()

      if (serverInfo) {
        const langConfig = vscode.workspace.getConfiguration("testagent.new")
        // testagent_change start - include userId in ready message
        let userId: string | undefined
        try {
          const session = await vscode.authentication.getSession("tscode-oauth", [], { createIfNone: false })
          userId = session?.account.id
        } catch {
          // non-critical
        }
        // testagent_change end
        this.postMessage({
          type: "ready",
          serverInfo,
          extensionVersion: this.extensionVersion,
          vscodeLanguage: vscode.env.language,
          languageOverride: langConfig.get<string>("language"),
          workspaceDirectory: this.getProjectDirectory(this.currentSession?.id),
          userId, // testagent_change
          cloudMode: isCloudMode(), // testagent_change
        })
      }

      this.postMessage({ type: "connectionState", state: this.connectionState })

      // connect() can resolve after SSE reaches "connected" but before this
      // provider subscribes to onStateChange(). In that case the initial
      // connected callback is missed, so run the warning check here too.
      if (this.connectionState === "connected") {
        void this.checkConfigWarnings("init")
      }

      await this.syncWebviewState("initializeConnection")
      await this.flushPendingSessionRefresh("initializeConnection")
      this.recoverPendingPrompts()

      // Fetch providers, agents, skills, config, notifications, and session statuses in parallel
      await Promise.all([
        this.fetchAndSendProviders(),
        this.fetchAndSendAgents(),
        this.fetchAndSendSkills(),
        this.fetchAndSendCommands(),
        this.fetchAndSendConfig(),
        // this.fetchAndSendNotifications(),
        this.seedSessionStatusMap(),
      ])
      this.cachedGitRepo = await hasGit(this.client!, this.getWorkspaceDirectory())
      this.postMessage({ type: "gitStatus", repo: this.cachedGitRepo })
      this.sendNotificationSettings()
      this.sendTimelineSetting()
      this.fetchChatTips()
      this.postMessage({ type: "extensionDataReady" })

      // 技能等服务是异步加载的，可能在第一次 checkConfigWarnings 之后才完成，
      // 导致它们的 reportWarning 没有被前端捕获。所以这里再查一次。
      this.configWarningsShown = false
      void this.checkConfigWarnings("init-late")

      // 再加一个延时兜底：tools/skills/plugins 等异步层可能在主流程完成后
      // 才加载完毕。5秒后重新检查一次。
      setTimeout(() => {
        this.configWarningsShown = false
        void this.checkConfigWarnings("init-late-timeout")
      }, 5000)

      if (this.cachedGitRepo) this.startStatsPolling()

      // testagent_change start - apply Git repository events received during connection startup
      this.gitStateReady = true
      if (this.pendingGitRepository) {
        const dir = this.pendingGitRepository
        void KiloProvider.refreshGitRepository(dir).catch((err) => {
          this.postMessage({
            type: "error",
            message: `会话刷新失败：${getErrorMessage(err) || "未知错误"}`,
          })
        })
      }
      // testagent_change end

      console.log("[TestAgent]  ✅ initializeConnection completed successfully")
    } catch (error) {
      console.error("[TestAgent]  ❌ Failed to initialize connection:", error)
      this.connectionState = "error"
      this.postMessage({
        type: "connectionState",
        state: "error",
        error: getErrorMessage(error) || "Failed to connect to CLI backend",
        ...(error instanceof ServerStartupError && {
          userMessage: error.userMessage,
          userDetails: error.userDetails,
        }),
      })
    }
  }

  private sessionToWebview(session: Session) {
    return sessionToWebview(session)
  }

  private async handleCreateSession(): Promise<void> {
    if (!this.client) {
      this.postMessage({
        type: "error",
        message: "Not connected to CLI backend",
      })
      return
    }

    try {
      const workspaceDir = this.getContextDirectory()
      const { data: session } = await this.client.session.create({ directory: workspaceDir }, { throwOnError: true })
      this.currentSession = session
      this.contextSessionID = session.id
      this.trackDirectory(session.id, workspaceDir)
      this.trackedSessionIds.add(session.id)

      // Notify webview of the new session
      this.postMessage({
        type: "sessionCreated",
        session: this.sessionToWebview(this.currentSession!),
      })
    } catch (error) {
      console.error("[TestAgent]  Failed to create session:", error)
      this.postMessage({
        type: "error",
        message: getErrorMessage(error) || "Failed to create session",
      })
    }
  }

  /** Non-blocking: refresh session metadata + status for the webview after switching. */
  private refreshSessionDetails(sessionID: string, dir: string, signal?: AbortSignal): void {
    if (!this.client) return
    this.client.session
      .get({ sessionID, directory: dir })
      .then((r) => {
        if (r.data && !signal?.aborted) {
          this.currentSession = r.data
          this.contextSessionID = r.data.id
        }
      })
      .catch((e: unknown) => console.warn("[TestAgent]  getSession failed (non-critical):", e))
    this.postMessage({ type: "workspaceDirectoryChanged", directory: this.getWorkspaceDirectory(sessionID) })
    this.client.session
      .status({ directory: dir })
      .then((r) => {
        if (!r.data || signal?.aborted) return
        for (const [sid, info] of Object.entries(r.data) as [string, SessionStatus][]) {
          if (!this.trackedSessionIds.has(sid)) continue
          this.postMessage({
            type: "sessionStatus",
            sessionID: sid,
            status: info.type,
            ...(info.type === "retry" ? { attempt: info.attempt, message: info.message, next: info.next } : {}),
          })
        }
      })
      .catch((e: unknown) => console.error("[TestAgent]  Failed to fetch session statuses:", e))
  }

  private async handleLoadMessages(
    sessionID: string,
    options: { mode?: MessageLoadMode; before?: string; limit?: number; firstLoad?: boolean } = {},
  ): Promise<void> {
    const mode = options.mode ?? "replace"
    if (mode !== "prepend") {
      this.trackedSessionIds.add(sessionID)
      this.focusSession(sessionID)
      this.contextSessionID = sessionID
    }
    if (!this.client) {
      this.postMessage({ type: "error", message: "Not connected to CLI backend", sessionID })
      return
    }
    const dir = this.getWorkspaceDirectory(sessionID)
    console.log("[TestAgent] loadMessages: request", {
      sessionID,
      dir,
      mode,
      before: options.before,
      limit: options.limit ?? MESSAGE_PAGE_LIMIT,
      tracked: this.trackedSessionIds.has(sessionID),
    })
    if (mode === "focus") {
      this.refreshSessionDetails(sessionID, dir)
      // Reconcile tail so SSE drops self-heal. Throttled to skip rapid tab-switching bursts.
      // A first load must never be dropped: the webview is showing its spinner
      // and nothing else terminates it — no SSE event clears the loading flag.
      // First loads can't be redundant anyway; a session only counts as loaded
      // once a reconcile response has reached the webview.
      if (!options.firstLoad && Date.now() - (this.lastReconciledAt.get(sessionID) ?? 0) < 1000) return
      await this.handleLoadMessages(sessionID, { mode: "reconcile", limit: options.limit ?? MESSAGE_PAGE_LIMIT })
      return
    }
    // Replace competes for the spinner and cancels earlier loads; prepend/reconcile run in parallel.
    const abort = mode === "replace" ? new AbortController() : undefined
    if (abort) {
      this.loadMessagesAbort?.abort()
      this.loadMessagesAbort = abort
      this.refreshSessionDetails(sessionID, dir, abort.signal)
    }
    try {
      const page = await fetchMessagePage(this.client, {
        sessionID,
        workspaceDir: dir,
        limit: options.limit ?? MESSAGE_PAGE_LIMIT,
        before: options.before,
        signal: abort?.signal,
      })
      if (abort?.signal.aborted) return
      // Drop results for a session deleted mid-fetch. Prepend/reconcile have
      // no abort controller, so this guard prevents ghost entries.
      if (!this.trackedSessionIds.has(sessionID)) return
      const messages = page.items.map((m) => ({
        ...m.info,
        parts: this.slimParts(m.parts),
        createdAt: new Date(m.info.time.created).toISOString(),
      }))
      for (const message of messages) {
        this.connectionService.recordMessageSessionId(message.id, message.sessionID)
      }
      // Authoritative snapshot: drop queued deltas. Prepend is older history
      // and must not clobber live deltas.
      if (mode === "replace" || mode === "reconcile") this.streams.drop(sessionID)
      if (mode === "reconcile") this.lastReconciledAt.set(sessionID, Date.now())
      this.postMessage({
        type: "messagesLoaded",
        sessionID,
        messages,
        mode,
        cursor: page.cursor,
        hasMore: Boolean(page.cursor),
      })
      // Recover any prompts missed while the webview was loading or during an SSE reconnection.
      this.recoverPendingPrompts()
    } catch (error) {
      if (abort?.signal.aborted) return
      console.error("[TestAgent]  Failed to load messages:", {
        sessionID,
        dir,
        mode,
        before: options.before,
        limit: options.limit ?? MESSAGE_PAGE_LIMIT,
        message: getErrorMessage(error),
        error,
      })
      this.postMessage({ type: "error", message: getErrorMessage(error) || "Failed to load messages", sessionID })
    }
  }

  /**
   * Handle syncing a child session (e.g. spawned by the task tool).
   * Tracks the session for SSE events and fetches its messages.
   */
  private async handleSyncSession(sessionID: string, parentSessionID?: string): Promise<void> {
    if (!this.client) return
    if (syncedChildSessions.has(sessionID)) return

    syncedChildSessions.add(sessionID)
    this.trackedSessionIds.add(sessionID)

    // Inherit the parent's worktree directory so permission responses use
    // the correct backend Instance. Without this, child sessions in Agent
    // Manager worktrees fall back to workspace root and fail to find the
    // pending permission request.
    if (!this.sessionDirectories.has(sessionID) && parentSessionID) {
      const dir = this.sessionDirectories.get(parentSessionID)
      if (dir) {
        this.sessionDirectories.set(sessionID, dir)
      }
    }

    try {
      const workspaceDir = this.getWorkspaceDirectory(sessionID)
      const { data: messagesData } = await retry(() =>
        this.client!.session.messages({ sessionID, directory: workspaceDir }, { throwOnError: true }),
      )

      const messages = messagesData.map((m) => ({
        ...m.info,
        parts: this.slimParts(m.parts),
        createdAt: new Date(m.info.time.created).toISOString(),
      }))

      for (const message of messages) {
        this.connectionService.recordMessageSessionId(message.id, message.sessionID)
      }

      // Snapshot supersedes any queued deltas (see handleLoadMessages for the
      // snapshot-freshness assumption that governs drop() here).
      this.streams.drop(sessionID)
      this.postMessage({
        type: "messagesLoaded",
        sessionID,
        messages,
        mode: "replace",
        hasMore: false,
      })

      // Recover any prompts emitted by the child before we started tracking it.
      this.recoverPendingPrompts()
    } catch (err) {
      syncedChildSessions.delete(sessionID)
      console.error("[TestAgent]  Failed to sync child session:", err)
    }
  }

  /**
   * Build the context object used by the extracted session-refresh helpers.
   */
  private get sessionRefreshContext(): SessionRefreshContext {
    const client = this.client
    return {
      pendingSessionRefresh: this.pendingSessionRefresh,
      connectionState: this.connectionState,
      listSessions: client
        ? (dir: string) =>
            client.session.list({ directory: dir, roots: true }, { throwOnError: true }).then(({ data }) => data)
        : null,
      sessionDirectories: this.sessionDirectories,
      workspaceDirectory: this.getWorkspaceDirectory(),
      postMessage: (msg: unknown) => this.postMessage(msg),
    }
  }

  /**
   * Retry a deferred sessions refresh once the client is ready.
   */
  private async flushPendingSessionRefresh(reason: string): Promise<void> {
    if (!this.pendingSessionRefresh) return
    console.log("[TestAgent]  🔄 Flushing deferred sessions refresh", { reason })
    const ctx = this.sessionRefreshContext
    try {
      const resolved = await flushPendingSessionRefreshUtil(ctx)
      if (resolved) this.projectID = resolved
    } catch (error) {
      console.error("[TestAgent]  Failed to flush session refresh:", error)
    }
    this.pendingSessionRefresh = ctx.pendingSessionRefresh
  }

  /**
   * Handle loading all sessions.
   */
  private async handleLoadSessions(): Promise<void> {
    const ctx = this.sessionRefreshContext
    // testagent_change - debug logging
    console.log("[testagent] KiloProvider.handleLoadSessions called", {
      workspaceDirectory: ctx.workspaceDirectory,
      sessionDirectories: Object.fromEntries(ctx.sessionDirectories),
      hasClient: !!ctx.listSessions,
      connectionState: ctx.connectionState,
    })
    try {
      const resolved = await loadSessionsUtil(ctx)
      if (resolved) this.projectID = resolved
      // testagent_change - debug logging
      console.log("[testagent] KiloProvider.handleLoadSessions done", { resolved })
    } catch (error) {
      console.error("[TestAgent]  Failed to load sessions:", error)
      this.postMessage({
        type: "error",
        message: getErrorMessage(error) || "Failed to load sessions",
      })
    }
    this.pendingSessionRefresh = ctx.pendingSessionRefresh
  }

  // testagent_change start - YOLO 模式开关（全局开关，与 session 无关）
  // 状态设计（v3 修正）：后端 server 是唯一事实源，extension host 内存只是缓存
  // （供 client 未就绪时兜底显示）。toggle 必须等 server 写入成功后才回推确认，
  // 失败回推 ok:false 让 webview 回滚，避免"UI 常显 ON、后端实际 OFF"的脱节。
  private yoloEnabled = false

  /** 切换 YOLO 全局开关：先写后端，成功后回推确认（public：供外部命令调用） */
  public async handleYoloToggle(enabled: boolean): Promise<void> {
    const client = this.client
    if (client) {
      try {
        await client.testagent.yolo.set({ directory: this.getWorkspaceDirectory(), enabled })
        this.yoloEnabled = enabled
        this.postMessage({ type: "yoloStatus", ok: true, enabled, requestId: "" })
      } catch (error) {
        console.error("[TestAgent] yolo sync to server failed:", error)
        // 后端写入失败：本地保持原值，回推 ok:false + 当前真实值供 webview 回滚乐观更新
        this.postMessage({ type: "yoloStatus", ok: false, enabled: this.yoloEnabled, requestId: "" })
      }
      return
    }
    // server 未就绪：暂存本地内存，待重挂载查询时以 server 为准校正
    this.yoloEnabled = enabled
    this.postMessage({ type: "yoloStatus", ok: true, enabled, requestId: "" })
  }

  /** 查询 YOLO 状态：以后端 server 为事实源，查询失败时才回退 extension 内存 */
  private async handleYoloStatus(requestId: string): Promise<void> {
    const client = this.client
    if (!client) return
    try {
      const res = await client.testagent.yolo.get({ directory: this.getWorkspaceDirectory() })
      // 后端是唯一事实源：false 同样覆盖本地 stale true（多 provider 实例可被纠正）
      this.yoloEnabled = res.data?.enabled ?? false
      this.postMessage({ type: "yoloStatus", ok: true, enabled: this.yoloEnabled, requestId })
    } catch (error) {
      this.postMessage({ type: "yoloStatus", ok: true, enabled: this.yoloEnabled, requestId })
    }
  }
  // testagent_change end

  private async handleTerminalContext(requestId: string): Promise<void> {
    try {
      const output = await getTerminalContents(-1)
      this.postMessage({
        type: "terminalContextResult",
        requestId,
        content: output.content,
        truncated: output.truncated,
      })
    } catch (error) {
      console.error("[TestAgent] Failed to capture terminal context:", error)
      this.postMessage({
        type: "terminalContextError",
        requestId,
        error: getErrorMessage(error) || "Failed to capture terminal output",
      })
    }
  }

  /**
   * Handle deleting a session.
   */
  private async handleDeleteSession(sessionID: string): Promise<void> {
    if (!this.client) {
      this.postMessage({ type: "error", message: "Not connected to CLI backend" })
      return
    }

    try {
      const workspaceDir = this.getWorkspaceDirectory(sessionID)
      await this.client.session.delete({ sessionID, directory: workspaceDir }, { throwOnError: true })
      this.trackedSessionIds.delete(sessionID)
      this.streams.drop(sessionID)
      syncedChildSessions.delete(sessionID)
      this.sessionDirectories.delete(sessionID)
      this.lastReconciledAt.delete(sessionID)
      this.sdtRunners.delete(sessionID)
      this.sdtBranchBySession.delete(sessionID)
      this.connectionService.pruneSession(sessionID)
      if (this.currentSession?.id === sessionID) {
        this.currentSession = null
        this.focusSession(undefined)
      }
      this.postMessage({ type: "sessionDeleted", sessionID })
    } catch (error) {
      console.error("[TestAgent]  Failed to delete session:", error)
      this.postMessage({
        type: "error",
        message: getErrorMessage(error) || "Failed to delete session",
      })
    }
  }

  /**
   * Handle renaming a session.
   */
  private async handleRenameSession(sessionID: string, title: string): Promise<void> {
    if (!this.client) {
      this.postMessage({ type: "error", message: "Not connected to CLI backend" })
      return
    }

    try {
      const workspaceDir = this.getWorkspaceDirectory(sessionID)
      const { data: updated } = await this.client.session.update(
        { sessionID, directory: workspaceDir, title },
        { throwOnError: true },
      )
      if (this.currentSession?.id === sessionID) {
        this.currentSession = updated
      }
      this.postMessage({ type: "sessionUpdated", session: this.sessionToWebview(updated) })
    } catch (error) {
      console.error("[TestAgent]  Failed to rename session:", error)
      this.postMessage({
        type: "error",
        message: getErrorMessage(error) || "Failed to rename session",
      })
    }
  }

  /** Fetch providers and send to webview. Coalesced: at most one in-flight + one queued. */
  private async fetchAndSendProviders(): Promise<void> {
    const next = ++this.providersGeneration
    if (this.providersRefresh) {
      this.providersQueued = true
      await this.providersRefresh
      return
    }
    const task = (async () => {
      let generation = next
      while (true) {
        this.providersQueued = false
        const client = this.client
        if (!client) {
          if (this.cachedProvidersMessage && generation === this.providersGeneration)
            this.postMessage(this.cachedProvidersMessage)
          return
        }
        try {
          const { response, authMethods, authStates } = await fetchProviderData(client, this.getWorkspaceDirectory())
          if (generation !== this.providersGeneration || client !== this.client) {
            if (!this.providersQueued) return
            generation = this.providersGeneration
            continue
          }
          const settings = vscode.workspace.getConfiguration("testagent.new.model")
          const message = {
            type: "providersLoaded",
            providers: indexProvidersById(response.all),
            connected: response.connected,
            defaults: response.default,
            defaultSelection: computeDefaultSelection(
              this.cachedConfigMessage as { config?: { model?: string } } | null,
              settings.get<string>("providerID", ""),
              settings.get<string>("modelID", ""),
            ),
            authMethods,
            authStates,
          }
          this.cachedProvidersMessage = message
          this.postMessage(message)
        } catch (error) {
          if (generation !== this.providersGeneration) {
            if (!this.providersQueued) return
            generation = this.providersGeneration
            continue
          }
          console.error("[TestAgent]  Failed to fetch providers:", error)
          this.postMessage({ type: "error", message: `Failed to fetch providers: ${getConfigErrorMessage(error)}` }) // testagent_change
          this.connectionState = "error" // testagent_change
          this.postMessage({ type: "connectionState", state: "error", error: getConfigErrorMessage(error) }) // testagent_change
        }
        if (!this.providersQueued) return
        generation = this.providersGeneration
      }
    })()
    const done = task.finally(() => {
      if (this.providersRefresh === done) this.providersRefresh = null
    })
    this.providersRefresh = done
    await done
  }

  private async handleProviderAction(msg: Record<string, unknown>): Promise<void> {
    const rid = typeof msg.requestId === "string" ? msg.requestId : ""
    const pid = typeof msg.providerID === "string" ? msg.providerID : ""
    if (!rid || !pid) return
    if (!this.client) {
      const action =
        msg.type === "disconnectProvider"
          ? "disconnect"
          : msg.type === "authorizeProviderOAuth"
            ? "authorize"
            : "connect"
      this.postMessage({
        type: "providerActionError",
        requestId: rid,
        providerID: pid,
        action,
        message: "Not connected to CLI backend",
      })
      return
    }
    const ctx = buildActionContext(
      this.client,
      (m) => this.postMessage(m),
      getErrorMessage,
      this.getWorkspaceDirectory(),
      () => this.fetchAndSendProviders(),
    )
    const set = (m: unknown) => {
      this.cachedConfigMessage = m
    }
    const method = typeof msg.method === "number" ? msg.method : 0
    const key = typeof msg.apiKey === "string" ? msg.apiKey : undefined
    const keyChanged = msg.apiKeyChanged === true
    const code = typeof msg.code === "string" ? msg.code : undefined
    const config = msg.config && typeof msg.config === "object" ? (msg.config as Record<string, unknown>) : undefined
    if (msg.type === "connectProvider" && key) return connectProviderAction(ctx, rid, pid, key)
    if (msg.type === "authorizeProviderOAuth") return authorizeOAuthAction(ctx, rid, pid, method)
    if (msg.type === "completeProviderOAuth") return completeOAuthAction(ctx, rid, pid, method, code)
    if (msg.type === "disconnectProvider") return disconnectProviderAction(ctx, rid, pid, this.cachedConfigMessage, set)
    if (msg.type === "saveCustomProvider" && config)
      return saveCustomProviderAction(ctx, rid, pid, config, key, keyChanged, this.cachedConfigMessage, set)
  }

  private async handleFetchCustomProviderModels(msg: Record<string, unknown>): Promise<void> {
    const rid = typeof msg.requestId === "string" ? msg.requestId : ""
    const url = typeof msg.baseURL === "string" ? msg.baseURL : ""
    if (!rid || !url) return
    const key = typeof msg.apiKey === "string" ? msg.apiKey : undefined
    const headers = msg.headers && typeof msg.headers === "object" ? (msg.headers as Record<string, string>) : undefined
    try {
      const models = await fetchOpenAIModels({ baseURL: url, apiKey: key, headers })
      // this.postMessage({ type: "customProviderModelsFetched", requestId: rid, models })
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to fetch models"
      const auth = err instanceof FetchModelsError && err.auth
      // this.postMessage({ type: "customProviderModelsFetched", requestId: rid, error: message, auth,url})
    }
  }

  /**
   * Fetch agents (modes) from the backend and send to webview.
   */
  private async fetchAndSendAgents(): Promise<void> {
    if (!this.client) {
      if (this.cachedAgentsMessage) {
        this.postMessage(this.cachedAgentsMessage)
      }
      return
    }

    try {
      const workspaceDir = this.getWorkspaceDirectory()
      const { data: agents } = await retry(() =>
        this.client!.app.agents({ directory: workspaceDir }, { throwOnError: true }),
      )

      const { visible, defaultAgent } = filterVisibleAgents(agents)

      const message = {
        type: "agentsLoaded",
        agents: visible.map(mapAgent),
        allAgents: agents.map(mapAgent),
        defaultAgent,
      }
      this.cachedAgentsMessage = message
      this.postMessage(message)
    } catch (error) {
      console.error("[TestAgent]  Failed to fetch agents:", error)
      this.postMessage({ type: "error", message: `Failed to fetch agents: ${getConfigErrorMessage(error)}` }) // testagent_change
      this.connectionState = "error" // testagent_change
      this.postMessage({ type: "connectionState", state: "error", error: getConfigErrorMessage(error) }) // testagent_change
    }
  }

  /**
   * Reload skills from disk (for external plugins that install skills)
   * Public API that can be called via VS Code commands
   */
  public async reloadSkills(): Promise<void> {
    console.log("[TestAgent] Reloading skills...")

    // Clear frontend cache first
    this.cachedSkillsMessage = null
    this.clearCommandsCache() // testagent_change - also clear commands cache

    // testagent_change start - dispose instance to clear all caches including skills
    if (this.client) {
      try {
        const dir = this.getWorkspaceDirectory()
        // 使用已有的 instance.dispose API 来清除所有缓存（包括 skills）
        await this.client.instance.dispose({ directory: dir })
        console.log("[TestAgent] Backend instance cache cleared")

        // 等待足够长的时间确保后端完全重建状态
        // 这个延迟很重要，因为 InstanceState 需要时间重新初始化
        await new Promise((resolve) => setTimeout(resolve, 500))
      } catch (error) {
        console.warn("[TestAgent] Backend cache clear failed (non-critical):", error)
      }
    }
    // testagent_change end

    // testagent_change start - fetch skills first, then commands (commands depend on skills)
    await this.fetchAndSendSkills()
    await this.fetchAndSendCommands()
    // testagent_change end
    vscode.window.showInformationMessage("skills已重新加载")
    console.log("[TestAgent] Skills and commands reloaded successfully")
  }

  /**
   * Broadcast updated enableThinkings to this provider's webview.
   * Called by extension.ts to sync all webviews after a settings change.
   * testagent_change - cross-webview sync for thinking toggle
   */
  public broadcastEnableThinkings(enableThinkings: Record<string, boolean>): void {
    this.postMessage({ type: "enableThinkingsLoaded", enableThinkings })
  }

  /**
   * Reload MCP servers from config (for external plugins that modify config)
   * Public API that can be called via VS Code commands
   * testagent_change
   *
   * Uses the backend's dedicated /mcp/reload endpoint to reload only MCP servers
   * without affecting other services (Sessions, Plugins, Skills, etc.)
   */
  public async reloadMcp(): Promise<void> {
    console.log("[TestAgent] Reloading MCP servers from config...")

    // Clear frontend cache
    this.cachedMcpStatusMessage = null
    this.cachedConfigMessage = null
    this.cachedAgentsMessage = null

    if (!this.client || this.connectionState !== "connected") {
      console.warn("[TestAgent] Cannot reload MCP: not connected to CLI backend")
      vscode.window.showWarningMessage("无法重新加载 MCP 服务器：未连接到后端服务")
      return
    }

    if (this.getBusySessionCount() > 0) {
      vscode.window.showWarningMessage("无法在任务运行期间重新加载 MCP 服务器")
      return
    }

    try {
      // Get the underlying SDK client to access its request method
      const sdkClient = (this.client as any).client
      if (!sdkClient || typeof sdkClient.post !== "function") {
        throw new Error("SDK client not available or invalid")
      }

      // Call the backend /mcp/reload endpoint using SDK's post method
      // This uses the SDK's built-in authentication, avoiding 401 errors
      const response = await sdkClient.post({
        url: "/mcp/reload",
        body: {},
      })

      if (response.error) {
        throw new Error(response.error.message || String(response.error))
      }

      const result = response.data as { success?: boolean }
      if (!result?.success) {
        throw new Error("Backend returned success: false")
      }

      console.log("[TestAgent] Backend MCP reload completed")

      // Invalidate backend config cache to ensure fresh config is loaded
      // This is critical for picking up changes from both global and project config files
      const dir = this.getWorkspaceDirectory()
      console.log("[TestAgent] Invalidating backend config cache for directory:", dir)

      // Invalidate global config cache
      await this.client.global.config.update({ config: {} }).catch((e: unknown) => {
        console.warn("[TestAgent] global.config.update after MCP reload failed:", e)
      })

      // Dispose instance to force rebuild from fresh config
      await this.client.instance.dispose({ directory: dir }).catch((e: unknown) => {
        console.warn("[TestAgent] instance.dispose after MCP reload failed:", e)
      })

      // Wait for backend to rebuild state
      console.log("[TestAgent] Waiting for backend to rebuild state...")
      await new Promise((resolve) => setTimeout(resolve, 500))

      // testagent_change: both /mcp/reload and the instance disposal above rebuild MCP state
      // from the config file, which drops runtime-registered servers. Let their owners
      // register themselves again now that the backend has settled.
      this.connectionService.notifyMcpReloaded()

      // Refresh all relevant data in UI
      console.log("[TestAgent] Fetching fresh data from backend...")
      await Promise.all([this.fetchAndSendMcpStatus(), this.fetchAndSendConfig(true), this.fetchAndSendAgents()])

      console.log("[TestAgent] MCP servers reloaded successfully")
      vscode.window.showInformationMessage("MCP 服务器已重新加载")
    } catch (error) {
      console.error("[TestAgent] Failed to reload MCP servers:", error)
      const message = error instanceof Error ? error.message : String(error)
      vscode.window.showErrorMessage(`重新加载 MCP 服务器失败: ${message}`)

      // Fallback: try to refresh UI anyway
      try {
        this.cachedConfigMessage = null
        this.cachedAgentsMessage = null
        await Promise.all([this.fetchAndSendMcpStatus(), this.fetchAndSendConfig(true), this.fetchAndSendAgents()])
      } catch (fetchError) {
        console.error("[TestAgent] Failed to fetch data after reload error:", fetchError)
      }
    }
  }

  private async fetchAndSendSkills(): Promise<void> {
    if (!this.client) {
      if (this.cachedSkillsMessage) {
        this.postMessage(this.cachedSkillsMessage)
      }
      return
    }

    try {
      const workspaceDir = this.getWorkspaceDirectory()
      const { data: skills } = await retry(() =>
        this.client!.app.skills({ directory: workspaceDir }, { throwOnError: true }),
      )

      const message = {
        type: "skillsLoaded",
        skills,
      }
      this.cachedSkillsMessage = message
      this.postMessage(message)
    } catch (error) {
      console.error("[TestAgent]  Failed to fetch skills:", error)
    }
  }

  private clearCommandsCache(): void {
    this.cachedCommandsMessage = null
    clearCommandsCache()
  }

  private async fetchAndSendCommands(): Promise<void> {
    if (!this.client) {
      if (this.cachedCommandsMessage) {
        this.postMessage(this.cachedCommandsMessage)
      }
      return
    }

    try {
      const dir = this.getWorkspaceDirectory()
      const message = await loadCommands(this.client, dir)

      this.cachedCommandsMessage = message
      this.postMessage(message)
    } catch (error) {
      console.error("[TestAgent]  Failed to fetch commands:", error)
    }
  }

  private async fetchCliSkills(): Promise<Array<{ name: string; location: string }> | undefined> {
    if (!this.client) return undefined
    try {
      const dir = this.getWorkspaceDirectory()
      const { data } = await retry(() => this.client!.app.skills({ directory: dir }, { throwOnError: true }))
      return data
    } catch (error) {
      console.error("[TestAgent]  Failed to fetch CLI skills for marketplace:", error)
      return undefined
    }
  }

  /**
   * Remove a skill from disk, then refresh the CLI-backed skill/command state.
   * Returns true on success, false on failure.
   * On failure, re-fetches skills so the webview reverts to the authoritative state.
   */
  private async removeSkill(location: string): Promise<boolean> {
    if (!this.client) return false

    const refresh = async () => {
      this.cachedSkillsMessage = null
      this.clearCommandsCache()
      await Promise.all([this.fetchAndSendSkills(), this.fetchAndSendCommands()])
    }

    try {
      const dir = this.getWorkspaceDirectory()
      const file = path.resolve(location)
      const root = path.parse(file).root
      const base = path.dirname(file)

      if (path.basename(file) !== "SKILL.md" || base === root) {
        console.error("[TestAgent] Invalid skill location:", location)
        await refresh()
        return false
      }

      if (!isManagedSkillLocation(location)) {
        console.error("[TestAgent] Refusing to remove skill outside managed directories:", location)
        await refresh()
        return false
      }

      const stat = await fs.promises.stat(file)
      if (!stat.isFile()) {
        console.error("[TestAgent] Skill location is not a file:", location)
        await refresh()
        return false
      }

      await fs.promises.rm(base, { recursive: true, force: true })
      await this.client.instance.dispose({ directory: dir }).catch((error: unknown) => {
        console.warn("[TestAgent] instance.dispose after skill removal failed:", error)
      })
    } catch (error) {
      console.error("[TestAgent] Failed to remove skill:", error)
      await refresh()
      return false
    }

    await refresh()
    return true
  }

  private async removePlugin(location: string): Promise<boolean> {
    if (!this.client) return false

    const refresh = async () => {
      this.cachedConfigMessage = null
      this.cachedSkillsMessage = null
      this.clearCommandsCache()
      await Promise.all([
        this.fetchAndSendConfig(),
        this.fetchAndSendSkills(),
        this.fetchAndSendCommands(),
        this.fetchAndSendAgents(),
        this.fetchAndSendMcpStatus(),
      ])
    }

    try {
      const dir = this.getWorkspaceDirectory()
      const file = path.resolve(location.startsWith("file://") ? fileURLToPath(location) : location)

      if (!isManagedPluginLocation(file)) {
        console.error("[TestAgent] Refusing to remove plugin outside managed directories:", location)
        await refresh()
        return false
      }

      const stat = await fs.promises.stat(file)
      if (!stat.isFile()) {
        console.error("[TestAgent] Plugin location is not a file:", location)
        await refresh()
        return false
      }

      await fs.promises.rm(file, { force: true })
      await this.client.instance.dispose({ directory: dir }).catch((error: unknown) => {
        console.warn("[TestAgent] instance.dispose after plugin removal failed:", error)
      })
    } catch (error) {
      console.error("[TestAgent] Failed to remove plugin:", error)
      await refresh()
      return false
    }

    await refresh()
    return true
  }

  /**
   * Remove a custom mode via the CLI backend (deletes from disk + refreshes state).
   * The webview optimistically removes the mode from its list before this runs.
   * On failure, re-fetches agents so the webview reverts to the authoritative state.
   */
  private async handleRemoveMode(name: string): Promise<void> {
    console.log("[TestAgent]  handleRemoveMode called for:", name) // testagent_change
    if (!this.client) {
      console.log("[TestAgent]  handleRemoveMode: no client") // testagent_change
      return
    }

    // 1. Try CLI removal (handles .md files and legacy .kilocodemodes)
    try {
      const dir = this.getWorkspaceDirectory()
      console.log("[TestAgent]  handleRemoveMode: trying CLI removal, dir:", dir) // testagent_change
      // opencode 没有这个api
      const result = await this.client.kilocode.removeAgent({ name, directory: dir })
      console.log("[TestAgent]  handleRemoveMode: CLI result:", result) // testagent_change
      // testagent_change start: Check if API returned HTML (404 fallback) instead of valid response
      if (!result.error && typeof result.data === "boolean" && result.data === true) {
        // testagent_change end
        this.cachedAgentsMessage = null
        await this.fetchAndSendAgents()
        console.log("[TestAgent]  handleRemoveMode: CLI removal successful") // testagent_change
        return
      }
      // testagent_change start: If data is HTML string, API doesn't exist
      if (typeof result.data === "string") {
        console.log("[TestAgent]  handleRemoveMode: CLI API returned HTML, falling back to config file") // testagent_change
      }
      // testagent_change end
    } catch (err) {
      // CLI removal failed — agent may be in kilo.json instead
      console.log("[TestAgent]  handleRemoveMode: CLI removal failed:", err) // testagent_change
    }

    // 2. Try removing from kilo.json (handles marketplace-installed modes)
    console.log("[TestAgent]  handleRemoveMode: trying config file removal") // testagent_change
    const stub = { id: name, type: "mode" as const, name, description: "", content: "" }
    const removed = await this.removeMarketplaceItemFromAllScopes(stub)
    console.log("[TestAgent]  handleRemoveMode: config file removal result:", removed) // testagent_change
    if (!removed) {
      console.error("[TestAgent]  Failed to remove mode:", name)
    }
  }

  private async handleRemoveMcp(name: string): Promise<void> {
    if (this.getBusySessionCount() > 0) {
      vscode.window.showWarningMessage("无法在任务运行期间删除 MCP 服务器")
      return
    }

    // Remove from legacy files first so that the subsequent invalidation
    // causes the CLI to re-read config without the legacy entry.
    await this.removeLegacyMcp(name)

    const stub = { id: name, type: "mcp" as const, name, description: "", url: "", content: "" }
    const removed = await this.removeMarketplaceItemFromAllScopes(stub)
    if (!removed) {
      console.error("[TestAgent]  Failed to remove MCP server:", name)
    }
  }

  /**
   * Remove an MCP server from legacy config files (.kilo/mcp.json, .kilocode/mcp.json,
   * and the VS Code global storage mcp_settings.json). These files are read by the
   * CLI-side McpMigrator and merged into config at the lowest precedence level.
   * Returns true if the entry was found and removed from at least one file.
   */
  private async removeLegacyMcp(name: string): Promise<boolean> {
    const workspace = this.getProjectDirectory(this.currentSession?.id)
    const files: vscode.Uri[] = []

    // Project-level legacy files
    if (workspace) {
      files.push(vscode.Uri.file(path.join(workspace, ".kilo", "mcp.json")))
      files.push(vscode.Uri.file(path.join(workspace, ".kilocode", "mcp.json")))
    }

    // Global legacy file (VS Code extension global storage)
    const storage = this.extensionContext?.globalStorageUri
    if (storage) {
      files.push(vscode.Uri.joinPath(storage, "settings", "mcp_settings.json"))
    }

    let removed = false
    for (const uri of files) {
      const bytes = await vscode.workspace.fs.readFile(uri).then(
        (b) => b,
        () => null,
      )
      if (!bytes) continue

      try {
        const parsed = JSON.parse(Buffer.from(bytes).toString("utf8")) as Record<string, unknown>
        const servers = parsed.mcpServers as Record<string, unknown> | undefined
        if (!servers?.[name]) continue

        delete servers[name]
        const content = Buffer.from(JSON.stringify(parsed, null, 2), "utf8")
        await vscode.workspace.fs.writeFile(uri, content)
        removed = true
      } catch (err) {
        console.warn("[TestAgent]  Failed to remove legacy MCP from", uri.fsPath, err)
      }
    }

    return removed
  }

  private async fetchAndSendMcpStatus(): Promise<void> {
    if (!this.client) {
      if (this.cachedMcpStatusMessage) {
        this.postMessage(this.cachedMcpStatusMessage)
      }
      return
    }

    try {
      const directory = this.getWorkspaceDirectory()
      const { data } = await retry(() => this.client!.mcp.status({ directory }))
      if (data) {
        const message = { type: "mcpStatusLoaded", status: data }
        this.cachedMcpStatusMessage = message
        this.postMessage(message)
      }
    } catch (error) {
      console.error("[TestAgent]  Failed to fetch MCP status:", error)
    }
  }

  private async handleConnectMcp(name: string): Promise<void> {
    if (!this.client) return
    if (this.getBusySessionCount() > 0) {
      vscode.window.showWarningMessage("无法在任务运行期间连接 MCP 服务器")
      return
    }
    try {
      const directory = this.getWorkspaceDirectory()
      await this.client.mcp.connect({ name, directory })
      await this.fetchAndSendMcpStatus()
    } catch (error) {
      console.error("[TestAgent]  Failed to connect MCP:", name, error)
      await this.fetchAndSendMcpStatus()
    }
  }

  private async handleDisconnectMcp(name: string): Promise<void> {
    if (!this.client) return
    if (this.getBusySessionCount() > 0) {
      vscode.window.showWarningMessage("无法在任务运行期间断开 MCP 服务器")
      return
    }
    try {
      const directory = this.getWorkspaceDirectory()
      await this.client.mcp.disconnect({ name, directory })
      await this.fetchAndSendMcpStatus()
    } catch (error) {
      console.error("[TestAgent]  Failed to disconnect MCP:", name, error)
      await this.fetchAndSendMcpStatus()
    }
  }

  /**
   * Remove a marketplace item from a single scope and invalidate CLI caches.
   */
  private async removeMarketplaceItem(item: MarketplaceItem, scope: "project" | "global"): Promise<RemoveResult> {
    const workspace = this.getProjectDirectory(this.currentSession?.id)
    const result = await this.getMarketplace().remove(item, scope, workspace)
    if (result.success) {
      await this.invalidateAfterMarketplaceChange(scope)
    }
    return result
  }

  /**
   * Remove a marketplace item from both project and global scopes.
   * mp.remove returns success even when the entry doesn't exist (no-op),
   * so we must attempt both scopes to cover dual-scope installations.
   * Returns true if at least one scope removal succeeded.
   */
  private async removeMarketplaceItemFromAllScopes(item: MarketplaceItem): Promise<boolean> {
    console.log("[TestAgent]  removeMarketplaceItemFromAllScopes: starting for", item.id) // testagent_change
    const workspace = this.getProjectDirectory(this.currentSession?.id)
    console.log("[TestAgent]  removeMarketplaceItemFromAllScopes: workspace =", workspace) // testagent_change
    const mp = this.getMarketplace()
    console.log("[TestAgent]  removeMarketplaceItemFromAllScopes: calling mp.remove for project scope") // testagent_change
    const project = await mp.remove(item, "project", workspace)
    console.log("[TestAgent]  removeMarketplaceItemFromAllScopes: project result =", project) // testagent_change
    console.log("[TestAgent]  removeMarketplaceItemFromAllScopes: calling mp.remove for global scope") // testagent_change
    const global = await mp.remove(item, "global", workspace)
    console.log("[TestAgent]  removeMarketplaceItemFromAllScopes: global result =", global) // testagent_change

    if (project.success || global.success) {
      const scope = global.success ? "global" : "project"
      console.log("[TestAgent]  removeMarketplaceItemFromAllScopes: invalidating scope =", scope) // testagent_change
      await this.invalidateAfterMarketplaceChange(scope)
      console.log("[TestAgent]  removeMarketplaceItemFromAllScopes: done, returning true") // testagent_change
      return true
    }
    console.log("[TestAgent]  removeMarketplaceItemFromAllScopes: done, returning false") // testagent_change
    return false
  }

  private async refreshGlobalConfigCache(): Promise<void> {
    const raw = (
      this.client as unknown as {
        client?: {
          patch: (input: { url: string; body: Record<string, unknown> }) => Promise<{ error?: unknown }>
        }
      } | null
    )?.client

    if (!raw || typeof raw.patch !== "function") {
      throw new Error("SDK raw client patch method is not available")
    }

    const res = await raw.patch({ url: "/global/config", body: {} })
    if (res.error) throw new Error(typeof res.error === "string" ? res.error : JSON.stringify(res.error))
  }

  /**
   * Invalidate CLI caches and refresh the webview after a marketplace install/remove.
   *
   * For global scope: uses global.config.update with the freshly-written config file
   * contents rather than global.dispose. This goes through Config.updateGlobal() which
   * calls Config.global.reset() to invalidate the lazy-cached global config, ensuring
   * the newly installed/removed MCP entry is visible on the next config.get call.
   * (global.dispose alone is not sufficient on older CLI versions that lack the
   * Config.global.reset() call in the dispose handler.)
   *
   * For project scope: instance.dispose is sufficient because the per-instance
   * Config.state is cleared and re-reads all files (including global) on next access.
   */
  private async invalidateAfterMarketplaceChange(scope: "project" | "global"): Promise<void> {
    console.log("[TestAgent]  🔄 invalidateAfterMarketplaceChange: starting, scope =", scope) // testagent_change
    if (!this.client) return

    const dir = this.getWorkspaceDirectory()

    if (scope === "global") {
      // testagent_change start: Use global.config.update({}) to trigger Config.updateGlobal()
      // which now always calls invalidate() to clear the cachedGlobal cache (Duration.infinity TTL)
      // This is critical because Config.Service has a cachedGlobal that won't be cleared by instance.dispose() alone.
      console.log("[TestAgent]  🔄 invalidateAfterMarketplaceChange: invalidating global config cache") // testagent_change
      await this.refreshGlobalConfigCache().catch((e: unknown) => {
        console.warn("[TestAgent] global.config.update after marketplace change failed:", e)
      })
      console.log("[TestAgent]  🔄 invalidateAfterMarketplaceChange: global config cache invalidated") // testagent_change
      // testagent_change end
    }

    // Always dispose the per-project instance so it rebuilds state from
    // the (possibly updated) global + project config on the next request.
    console.log("[TestAgent]  🔄 invalidateAfterMarketplaceChange: calling instance.dispose, dir =", dir) // testagent_change
    await this.client.instance.dispose({ directory: dir }).catch((e: unknown) => {
      console.warn("[TestAgent] instance.dispose() after marketplace change failed:", e)
    })
    console.log("[TestAgent]  🔄 invalidateAfterMarketplaceChange: instance.dispose complete") // testagent_change

    // Clear cached messages and wait a bit for backend to rebuild state
    this.cachedAgentsMessage = null
    this.cachedConfigMessage = null

    // testagent_change start: Add delay to ensure backend has time to rebuild state
    console.log("[TestAgent]  🔄 invalidateAfterMarketplaceChange: waiting 200ms for backend to rebuild state...") // testagent_change
    await new Promise((resolve) => setTimeout(resolve, 200))
    console.log("[TestAgent]  🔄 invalidateAfterMarketplaceChange: wait complete") // testagent_change
    // testagent_change end

    console.log("[TestAgent]  🔄 invalidateAfterMarketplaceChange: fetching fresh data") // testagent_change
    await Promise.all([this.fetchAndSendAgents(), this.fetchAndSendConfig()])
    console.log("[TestAgent]  🔄 invalidateAfterMarketplaceChange: complete") // testagent_change

    // testagent_change start - Broadcast agents change to other KiloProvider instances
    console.log("[TestAgent]  🔄 invalidateAfterMarketplaceChange: broadcasting agents change") // testagent_change
    this.connectionService.notifyAgentsChanged()
    console.log("[TestAgent]  🔄 invalidateAfterMarketplaceChange: broadcast complete") // testagent_change
    // testagent_change end
  }

  /**
   * Fetch backend config and send to webview.
   */
  private async fetchAndSendConfig(refresh = false): Promise<void> {
    console.log(
      "[TestAgent]  📋 fetchAndSendConfig called, connectionState:",
      this.connectionState,
      "refresh:",
      refresh,
    ) // testagent_change
    if (!this.client || this.connectionState !== "connected") {
      console.log("[TestAgent]  ⚠️ Not connected, cachedConfigMessage:", this.cachedConfigMessage) // testagent_change
      if (this.cachedConfigMessage) {
        this.postMessage(this.cachedConfigMessage)
      }
      return
    }

    // Skip if handleUpdateConfig is in flight — sending a configLoaded now
    // would race with the write and potentially overwrite optimistic webview state.
    if (this.pending > 0) {
      console.log("[TestAgent]  ⏳ Skipping config fetch, pending operations:", this.pending) // testagent_change
      return
    }

    try {
      const workspaceDir = this.getWorkspaceDirectory()
      console.log("[TestAgent]  🔍 Fetching config for directory:", workspaceDir) // testagent_change
      const { data: config } = await retry(() =>
        this.client!.config.get({ directory: workspaceDir }, { throwOnError: true }),
      )

      console.log("[TestAgent]  ✅ Config fetched successfully, keys:", Object.keys(config || {}).length) // testagent_change
      const message: { type: "configLoaded"; config: unknown; refresh?: boolean } = {
        type: "configLoaded",
        config,
      }
      if (refresh) message.refresh = true
      this.cachedConfigMessage = message
      this.postMessage(message)
    } catch (error) {
      console.error("[TestAgent]  Failed to fetch config:", error)
      this.postMessage({ type: "error", message: `Failed to fetch config: ${getConfigErrorMessage(error)}` }) // testagent_change
      this.connectionState = "error" // testagent_change
      this.postMessage({ type: "connectionState", state: "error", error: getConfigErrorMessage(error) }) // testagent_change
    }
  }

  /** Fetch global-only config (no project/managed layers) for settings export. */
  private async fetchAndSendGlobalConfig(): Promise<void> {
    if (!this.client || this.connectionState !== "connected") return
    try {
      const { data: config } = await this.client.global.config.get({ throwOnError: true })
      this.postMessage({ type: "globalConfigLoaded", config })
    } catch (error) {
      console.error("[TestAgent]  Failed to fetch global config:", error)
    }
  }

  /**
   * Seed sessionStatusMap with current session statuses on connect.
   * Without this, the Settings panel (which has no tracked sessions) would see
   * busyCount() = 0 for sessions that were already running before it opened.
   *
   * @param reconcile When true, reset locally-busy sessions absent from the
   *   server response to idle (crash recovery). Set to false on SSE reconnects
   *   to avoid a race where a brief HTTP fetch gap causes the spinner to vanish.
   */
  private async seedSessionStatusMap(reconcile = true): Promise<void> {
    if (!this.client || this.connectionState !== "connected") return
    const dir = this.getWorkspaceDirectory()
    await seedSessionStatuses(this.client, dir, this.sessionStatusMap, (msg) => this.postMessage(msg), reconcile)
  }

  // testagent_change start - on SSE reconnect, the local session status map may
  // be stale because session.status/idle events can be lost when the stream
  // drops during a heartbeat/reconnect window. Force-reconcile against the
  // backend so the webview stops showing a stuck busy state / running timer.
  private async reconcileSessionStatusesOnReconnect(): Promise<void> {
    if (!this.client || this.connectionState !== "connected") return
    const dir = this.getWorkspaceDirectory()
    try {
      const result = await this.client.session.status({ directory: dir })
      if (!result.data) return
      const active = result.data
      const changed: string[] = []
      for (const [sid, info] of Object.entries(active)) {
        const prev = this.sessionStatusMap.get(sid)
        if (prev !== info.type) {
          this.sessionStatusMap.set(sid, info.type)
          changed.push(sid)
        }
      }
      for (const sid of changed) {
        this.postMessage({ type: "sessionStatus", sessionID: sid, status: this.sessionStatusMap.get(sid)! })
      }
      for (const [sid, status] of this.sessionStatusMap) {
        if (status !== "idle" && !active[sid]) {
          this.sessionStatusMap.set(sid, "idle")
          this.postMessage({ type: "sessionStatus", sessionID: sid, status: "idle" })
        }
      }
    } catch (error) {
      console.error("[TestAgent]  Failed to reconcile session statuses on reconnect:", error)
    }
  }

  /**
   * Reconcile the status of a single session after operations like abort.
   * Query the backend for the current status and update the webview if stale.
   */
  private async reconcileSessionStatus(sessionID: string): Promise<void> {
    if (!this.client || this.connectionState !== "connected") return
    const dir = this.getWorkspaceDirectory(sessionID)
    try {
      const result = await this.client.session.status({ directory: dir })
      if (!result.data) {
        // If backend returns no active sessions, this session must be idle
        this.sessionStatusMap.set(sessionID, "idle")
        this.postMessage({ type: "sessionStatus", sessionID, status: "idle" })
        return
      }
      const active = result.data
      const backendStatus = active[sessionID]?.type ?? "idle"
      const localStatus = this.sessionStatusMap.get(sessionID)
      if (localStatus !== backendStatus) {
        this.sessionStatusMap.set(sessionID, backendStatus)
        this.postMessage({ type: "sessionStatus", sessionID, status: backendStatus })
        console.log(`[TestAgent] Reconciled session status: ${sessionID} ${localStatus} → ${backendStatus}`)
      }
    } catch (error) {
      console.error("[TestAgent]  Failed to reconcile session status:", error)
    }
  }
  // testagent_change end
  // testagent_change end

  /**
   * Fetch the latest merged config and push it as configUpdated.
   * Called when global.config.updated SSE fires (config changed without a full dispose).
   */
  private async fetchAndSendConfigUpdated(): Promise<void> {
    if (!this.client || this.connectionState !== "connected") return
    try {
      const dir = this.getWorkspaceDirectory()
      const { data: config } = await retry(() => this.client!.config.get({ directory: dir }, { throwOnError: true }))
      this.cachedConfigMessage = { type: "configLoaded", config }
      this.postMessage({ type: "configUpdated", config })
    } catch (error) {
      console.error("[TestAgent]  Failed to fetch config after update:", error)
    }
  }

  /**
   * Fetch config warnings from the server and display a single consolidated
   * VS Code warning with a "Show Details" action button.
   * Only shown once per provider lifecycle (flag resets on dispose/re-create, not on SSE reconnect).
   */
  private async checkConfigWarnings(from: string): Promise<void> {
    if (this.configWarningsShown) {
      console.log("[TestAgent]  config warnings already shown", { from })
      return
    }
    if (!this.client) {
      console.log("[TestAgent]  config warnings skipped (no client)", { from })
      return
    }
    try {
      const dir = this.getWorkspaceDirectory()
      console.log("[TestAgent]  checking config warnings", { from, dir })
      const result = await this.client.config.warnings({ directory: dir })

      let list = result?.data ?? []
      if (!Array.isArray(list)) {
        console.warn("[TestAgent]  result.data is not an array, converting:", typeof list)
        list = []
      }

      console.log("[TestAgent]  config warnings fetched", { from, count: list.length })
      if (list.length === 0) return
      this.configWarningsShown = true

      // testagent_change start - limit warnings to prevent overwhelming the output
      const MAX_WARNINGS = 100
      const displayList = list.length > MAX_WARNINGS ? list.slice(0, MAX_WARNINGS) : list
      const truncated = list.length > MAX_WARNINGS
      // testagent_change end

      const lines = displayList.map((w) => {
        const base = `${w.path}\n  ${w.message}`
        return w.detail ? `${base}\n  ${w.detail}` : base
      })
      if (truncated) {
        lines.push(`\n... and ${list.length - MAX_WARNINGS} more warnings (showing first ${MAX_WARNINGS})`)
      }

      const first = list[0]!
      const summary = list.length === 1 ? first.message : `${first.message} (and ${list.length - 1} more)`
      console.warn("[TestAgent]  showing config warnings in webview", { from, count: list.length, path: first.path })

      this.postMessage({
        type: "configWarnings",
        title: `Config: ${summary}`,
        detail: lines.join("\n\n"),
      })
    } catch (err) {
      console.warn("[TestAgent]  checkConfigWarnings failed:", { from, err })
    }
  }

  /**
   * Fetch Kilo news/notifications and send to webview.
   * Uses the cached message pattern so the webview gets data immediately on refresh.
   */
  private async fetchAndSendNotifications(): Promise<void> {
    if (!this.client) {
      if (this.cachedNotificationsMessage) {
        // Merge the latest dismissed IDs from globalState into the cached
        // message so that dismissals persisted while offline are honoured.
        const persisted = this.extensionContext?.globalState.get<string[]>("kilo.dismissedNotificationIds", []) ?? []
        if (persisted.length > 0) {
          const cached = this.cachedNotificationsMessage as {
            type: string
            notifications: unknown[]
            dismissedIds: string[]
          }
          const merged = Array.from(new Set([...cached.dismissedIds, ...persisted]))
          this.cachedNotificationsMessage = { ...cached, dismissedIds: merged }
        }
        this.postMessage(this.cachedNotificationsMessage)
      }
      return
    }

    try {
      // testagent_change start - disable notifications API (not available in testagent backend)
      // const { data: all } = await retry(() => this.client!.kilo.notifications(undefined, { throwOnError: true }))
      // // testagent_change start: Guard against non-array response (e.g. HTML from 404 fallback)
      // if (!Array.isArray(all)) {
      //   console.warn("[TestAgent]  notifications API returned non-array, skipping:", typeof all)
      //   return
      // }
      // // testagent_change end
      // const notifications = all.filter((n) => !n.showIn || n.showIn.includes("extension"))
      console.log("[TestAgent]  📢 Skipping notifications fetch (not available)")
      const notifications: any[] = []
      // testagent_change end
      const existing = this.extensionContext?.globalState.get<string[]>("kilo.dismissedNotificationIds", []) ?? []
      const active = new Set(notifications.map((n) => n.id))
      // Only prune stale dismissed IDs when we have a non-empty notification
      // list. An empty list may mean the API returned nothing due to being
      // unauthenticated (e.g. right after logout), not that all notifications
      // are gone — pruning in that case would wipe the persisted dismissals.
      const dismissedIds = notifications.length > 0 ? existing.filter((id) => active.has(id)) : existing
      if (dismissedIds.length !== existing.length) {
        await this.extensionContext?.globalState.update("kilo.dismissedNotificationIds", dismissedIds)
      }
      const message = { type: "notificationsLoaded", notifications, dismissedIds }
      this.cachedNotificationsMessage = message
      this.postMessage(message)
    } catch (error) {
      console.error("[TestAgent]  Failed to fetch notifications:", error)
    }
  }

  // Cloud session methods extracted to kilo-provider/handlers/cloud-session.ts

  /**
   * Persist a dismissed notification ID in globalState and push updated lists to webview.
   */
  private async handleDismissNotification(notificationId: string): Promise<void> {
    if (!this.extensionContext) return
    const existing = this.extensionContext.globalState.get<string[]>("kilo.dismissedNotificationIds", [])
    if (!existing.includes(notificationId)) {
      await this.extensionContext.globalState.update("kilo.dismissedNotificationIds", [...existing, notificationId])
    }
    // Update the cached message so the dismiss persists even if
    // fetchAndSendNotifications() fails (e.g. no client / API error).
    if (this.cachedNotificationsMessage) {
      const cached = this.cachedNotificationsMessage as {
        type: string
        notifications: unknown[]
        dismissedIds: string[]
      }
      if (!cached.dismissedIds.includes(notificationId)) {
        this.cachedNotificationsMessage = {
          ...cached,
          dismissedIds: [...cached.dismissedIds, notificationId],
        }
      }
    }
    // await this.fetchAndSendNotifications()
    this.connectionService.notifyNotificationDismissed(notificationId)
  }

  /**
   * Read notification/sound settings from VS Code config and push to webview.
   */
  private sendNotificationSettings(): void {
    const notifications = vscode.workspace.getConfiguration("testagent.new.notifications")
    const sounds = vscode.workspace.getConfiguration("testagent.new.sounds")
    this.postMessage({
      type: "notificationSettingsLoaded",
      settings: {
        notifyAgent: notifications.get<boolean>("agent", true),
        notifyPermissions: notifications.get<boolean>("permissions", true),
        notifyQuestions: notifications.get<boolean>("questions", true),
        notifyErrors: notifications.get<boolean>("errors", true),
        notifySubagent: notifications.get<boolean>("subagent", false),
        notifyZhAnswer: notifications.get<boolean>("zhAnswer", false), // testagent_change
        soundAgent: sounds.get<string>("agent", "default"),
        soundPermissions: sounds.get<string>("permissions", "default"),
        soundErrors: sounds.get<string>("errors", "default"),
      },
    })
  }

  private sendTimelineSetting(): void {
    const config = vscode.workspace.getConfiguration("testagent.new")
    this.postMessage({
      type: "timelineSettingLoaded",
      visible: config.get<boolean>("showTaskTimeline", true),
    })
  }

  // testagent_change: Route config writes to project files when keys originate there.
  // For nested objects (like "mcp"), split entries so global-only entries stay in global.
  private async routeConfigToSource(
    partial: Record<string, unknown>,
    dir: string,
  ): Promise<{ project: Record<string, Record<string, unknown>>; global: Record<string, unknown> }> {
    const project: Record<string, Record<string, unknown>> = {}
    const global: Record<string, unknown> = {}
    console.info("[TestAgent] routeConfigToSource start", { dir, keys: Object.keys(partial) })

    // Walk up from dir to find project config files.
    type FileContent = { file: string; parsed: Record<string, unknown> }
    const found: FileContent[] = []
    for (const subdir of [".testagent", ".opencode"]) {
      const names =
        subdir === ".testagent" ? ["testagent.jsonc", "testagent.json"] : ["opencode.jsonc", "opencode.json"]
      let current = dir
      while (true) {
        for (const name of names) {
          const f = path.join(current, subdir, name)
          try {
            const raw = fs.readFileSync(f, "utf-8")
            const parsed = jsonc.parse(raw)
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              found.push({ file: f, parsed: parsed as Record<string, unknown> })
              console.info("[TestAgent] routeConfigToSource found file", { file: f, keys: Object.keys(parsed) })
            }
          } catch (e) {
            const err = e as NodeJS.ErrnoException
            if (err.code !== "ENOENT") {
              console.warn("[TestAgent] routeConfigToSource parse error", { file: f, error: String(e) })
            }
          }
        }
        const parent = path.dirname(current)
        if (parent === current) break
        current = parent
      }
    }

    // Route each top-level key. For nested objects, split entries between project/global.
    for (const [key, value] of Object.entries(partial)) {
      // Find the highest-priority project file that has this key.
      const match = found.find((f) => key in f.parsed)
      if (!match) {
        // testagent_change start - route new mcp entries to first project config file
        if (key === "mcp" && found.length > 0) {
          const first = found[0]!
          project[first.file] = project[first.file] ?? {}
          project[first.file]![key] = value
          console.info("[TestAgent] routeConfigToSource routed new mcp to project", { file: first.file })
          continue
        }
        // testagent_change end
        global[key] = value
        continue
      }

      const existing = match.parsed[key]
      const file = match.file
      project[file] = project[file] ?? {}

      // Non-object values: route entirely to project.
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        project[file]![key] = value
        console.info("[TestAgent] routeConfigToSource routed to project", { file, key })
        continue
      }

      // Nested object: split entries by whether they exist in the project file.
      const src =
        existing && typeof existing === "object" && !Array.isArray(existing)
          ? (existing as Record<string, unknown>)
          : {}
      const projectPart: Record<string, unknown> = {}
      const globalPart: Record<string, unknown> = {}
      // testagent_change start - route all mcp entries to project when mcp key already exists in a project file
      const isMcp = key === "mcp"
      // testagent_change end
      for (const [nested, nestedVal] of Object.entries(value as Record<string, unknown>)) {
        if (nested in src || isMcp) {
          // testagent_change
          projectPart[nested] = nestedVal
        } else {
          globalPart[nested] = nestedVal
        }
      }

      if (Object.keys(projectPart).length > 0) {
        project[file]![key] = projectPart
        console.info("[TestAgent] routeConfigToSource routed to project (nested)", {
          file,
          key,
          entries: Object.keys(projectPart),
        })
      }
      if (Object.keys(globalPart).length > 0) {
        global[key] = { ...((global[key] as Record<string, unknown>) ?? {}), ...globalPart }
        console.info("[TestAgent] routeConfigToSource kept in global (nested)", {
          key,
          entries: Object.keys(globalPart),
        })
      }
    }

    console.info("[TestAgent] routeConfigToSource result", {
      projectFiles: Object.keys(project),
      globalKeys: Object.keys(global),
    })
    return { project, global }
  }

  // testagent_change: Read a project config file, deep-merge the patch, and write back.
  private async writeConfigFile(file: string, patch: Record<string, unknown>): Promise<void> {
    const raw = await fs.promises.readFile(file, "utf-8")
    let existing: Record<string, unknown> = {}
    try {
      existing = (jsonc.parse(raw) ?? {}) as Record<string, unknown>
    } catch (e) {
      console.warn("[TestAgent] writeConfigFile parse failed", { file, error: String(e) })
    }
    console.info("[TestAgent] writeConfigFile writing", { file, patchKeys: Object.keys(patch) })
    if (typeof existing !== "object" || Array.isArray(existing)) existing = {}
    const merged = deepMerge(existing, patch)
    const cleaned = removeNulls(merged)
    await fs.promises.writeFile(file, JSON.stringify(cleaned, null, 2) + "\n", "utf-8")
    console.info("[TestAgent] writeConfigFile done", { file })
  }

  /** Returns the number of sessions currently in "busy" state. */
  private getBusySessionCount(): number {
    return getBusySessionCount(this.sessionStatusMap)
  }

  /**
   * Handle config update request from the webview.
   * Routes writes to project config files when keys originate from there,
   * and to global config for the rest. Then pushes the merged config back.
   */
  private async handleUpdateConfig(partial: ConfigPatch): Promise<void> {
    console.info("[TestAgent] === handleUpdateConfig CALLED ===", {
      keys: Object.keys(partial),
      hasMcp: partial.mcp !== undefined,
    })

    if (!this.client || this.connectionState !== "connected") {
      this.postMessage({ type: "configUpdateFailed", message: "Not connected to CLI backend" })
      return
    }

    const refreshProviders =
      partial.provider !== undefined ||
      partial.disabled_providers !== undefined ||
      partial.enabled_providers !== undefined

    const isMcpOnly = partial.mcp !== undefined && Object.keys(partial).length === 1

    if (isMcpOnly && this.getBusySessionCount() > 0) {
      this.postMessage({
        type: "configUpdateFailed",
        message: "无法在任务运行期间修改 MCP 配置",
        details: "Task is currently running. MCP configuration changes are not allowed during task execution.",
      })
      return
    }

    this.pending++

    // Phase 1: write. Route keys to project or global based on where they live.
    try {
      const dir = this.getWorkspaceDirectory()
      console.info("[TestAgent] handleUpdateConfig routing writes", {
        dir,
        keys: Object.keys(partial as Record<string, unknown>),
      })
      const { project, global } = await this.routeConfigToSource(partial as Record<string, unknown>, dir)

      for (const [file, patch] of Object.entries(project)) {
        console.info("[TestAgent] handleUpdateConfig writing to project file", { file })
        await this.writeConfigFile(file, patch)
      }

      if (Object.keys(global).length > 0) {
        console.info("[TestAgent] handleUpdateConfig writing to global", { keys: Object.keys(global) })
        await this.client.global.config.update({ config: global }, { throwOnError: true })
      }
    } catch (error) {
      console.error("[TestAgent]  Failed to update config:", error)
      this.postMessage({
        type: "configUpdateFailed",
        message: getErrorMessage(error) || "Failed to update config",
        details: getConfigErrorDetails(error),
      })
      this.pending--
      return
    }

    // testagent_change: For MCP-only changes, reload MCP servers via /mcp/reload
    if (isMcpOnly) {
      try {
        this.cachedMcpStatusMessage = null
        const sdkClient = (this.client as any).client
        if (sdkClient && typeof sdkClient.post === "function") {
          await sdkClient.post({ url: "/mcp/reload", body: {} })
          // testagent_change: reload rebuilds MCP state from the config file, which drops
          // runtime-registered servers. Let their owners register themselves again.
          this.connectionService.notifyMcpReloaded()
        }
      } catch (e) {
        console.warn("[TestAgent] MCP reload after config update failed:", e)
      }
    }

    // Phase 2: refresh. Send the updated config to the webview.
    try {
      if (isMcpOnly) {
        const cached = (this.cachedConfigMessage as { config?: Record<string, unknown> } | null)?.config
        if (cached && typeof cached === "object") {
          const base = { ...cached }
          if (partial.mcp) {
            base.mcp = { ...((base.mcp as Record<string, unknown>) ?? {}) }
            for (const [name, value] of Object.entries(partial.mcp)) {
              if (value === null) {
                delete (base.mcp as Record<string, unknown>)[name]
              } else {
                ;(base.mcp as Record<string, unknown>)[name] = value
              }
            }
          }
          this.cachedConfigMessage = { type: "configLoaded", config: base }
          this.postMessage({ type: "configUpdated", config: base })
        } else {
          const dir = this.getWorkspaceDirectory()
          const { data: merged } = await retry(() =>
            this.client!.config.get({ directory: dir }, { throwOnError: true }),
          )
          this.cachedConfigMessage = { type: "configLoaded", config: merged }
          this.postMessage({ type: "configUpdated", config: merged })
        }
        await this.fetchAndSendMcpStatus()
      } else {
        const dir = this.getWorkspaceDirectory()
        const { data: merged } = await retry(() => this.client!.config.get({ directory: dir }, { throwOnError: true }))
        this.cachedConfigMessage = { type: "configLoaded", config: merged }
        this.postMessage({ type: "configUpdated", config: merged })
        if (refreshProviders) await this.fetchAndSendProviders()
      }
    } catch (error) {
      console.error("[TestAgent]  Config write succeeded but post-write refresh failed:", error)
      const cached = (this.cachedConfigMessage as { config?: unknown } | null)?.config
      const optimistic =
        cached && typeof cached === "object" ? { ...(cached as Record<string, unknown>), ...partial } : partial
      this.postMessage({ type: "configUpdated", config: optimistic })
    } finally {
      this.pending--
    }
  }

  /**
   * Ensure a session exists, creating one if needed. Returns the resolved
   * session ID and workspace directory, or undefined when the client is
   * disconnected.
   */
  private async resolveSession(
    sessionID?: string,
    draftID?: string,
  ): Promise<{ sid: string; dir: string } | undefined> {
    if (!this.client) return undefined

    const dir = sessionID ? this.getWorkspaceDirectory(sessionID) : this.getContextDirectory()

    if (!sessionID && !this.currentSession) {
      const { data: session } = await this.client.session.create({ directory: dir }, { throwOnError: true })
      this.currentSession = session
      this.contextSessionID = session.id
      this.trackDirectory(session.id, dir)
      this.trackedSessionIds.add(session.id)
      if (draftID) this.contextSessionID = session.id
      this.postMessage({
        type: "sessionCreated",
        session: this.sessionToWebview(session),
        draftID,
      })
    }

    const sid = sessionID || this.currentSession?.id
    if (!sid) throw new Error("No session available")
    this.trackedSessionIds.add(sid)
    return { sid, dir }
  }

  /** Abort controllers for active retry loops, keyed by session ID */
  private retryAbortControllers = new Map<string, AbortController>()

  /** Execute an SDK call with visible exponential backoff for retryable HTTP errors. */
  private async withRetry(
    fn: () => Promise<{ error?: unknown; response?: Response }>,
    sid: string,
    messageID?: string,
  ): Promise<void> {
    const abortController = new AbortController()
    this.retryAbortControllers.set(sid, abortController)

    try {
      for (let attempt = 1; ; attempt++) {
        if (abortController.signal.aborted) {
          // User cancelled — return normally without triggering sendMessageFailed
          return
        }

        const result = await fn()
        if (!result.error) return
        if (this.confirmations.has(messageID)) return

        const status = result.response?.status ?? 0

        // Non-retryable status codes fail immediately without retry
        if (!retryable(status)) {
          this.sessionStatusMap.set(sid, "idle") // testagent_change - keep the map in sync so reconcile can detect drift
          this.postMessage({ type: "sessionStatus", sessionID: sid, status: "idle" })
          throw result.error
        }

        // Stop retrying after MAX_RETRIES attempts
        if (attempt >= MAX_RETRIES) {
          this.sessionStatusMap.set(sid, "idle") // testagent_change
          this.postMessage({ type: "sessionStatus", sessionID: sid, status: "idle" })
          throw result.error
        }

        const delay = backoff(attempt, result.response?.headers)
        console.log(`[TestAgent]  Retry on ${status}, attempt ${attempt}/${MAX_RETRIES}, delay ${delay}ms`)

        this.sessionStatusMap.set(sid, "retry") // testagent_change
        this.postMessage({
          type: "sessionStatus",
          sessionID: sid,
          status: "retry",
          attempt,
          message: `Error (${status}). Retrying...`,
          next: Date.now() + delay,
        })

        // Wait for delay or until aborted
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer)
            abortController.signal.removeEventListener("abort", done)
            resolve()
          }
          const timer = setTimeout(done, delay)
          abortController.signal.addEventListener("abort", done, { once: true })
        })
        if (this.confirmations.has(messageID)) return
      }
    } finally {
      // testagent_change - 只删除本次注册的 controller，避免覆盖后误删新请求的句柄
      if (this.retryAbortControllers.get(sid) === abortController) this.retryAbortControllers.delete(sid)
    }
  }

  /** Cancel an active retry loop for a session */
  private cancelRetry(sid: string): void {
    const controller = this.retryAbortControllers.get(sid)
    if (!controller) return
    controller.abort()
    // testagent_change start - 不再盲发 idle：后端可能仍在取消中（runner 尚未 idle），
    // 提前置 idle 会让"恢复任务"按钮在取消窗口期出现；此时点击 resume 会被
    // ensureRunning 静默挂起（awaitDone），既不启动新 run 也不发 busy 事件，
    // 导致按钮常驻且点击无反应。改为按后端真实状态同步 UI。
    void this.reconcileSessionStatus(sid)
    // testagent_change end
  }

  // testagent_change start
  private getSdtRunner(sid: string): SdtRunner {
    const runner = this.sdtRunners.get(sid)
    if (runner) return runner
    const next = new SdtRunner()
    this.sdtRunners.set(sid, next)
    return next
  }

  /** 取本 session 绑定的执行 branch，未绑定时回退 default */
  private getSdtBranch(sid: string): string {
    return this.sdtBranchBySession.get(sid) ?? 'default'
  }
  // testagent_change end

  // testagent_change start - testflow command handler
  private async handleSdtCommand(
    text: string,
    sessionID?: string,
    draftID?: string,
    providerID?: string,
    modelID?: string,
    messageID?: string,
    agent?: string,
  ): Promise<void> {
    const parts = parseCommandArgs(text)
    const cmd = parts[0]?.slice(5) ?? ""
    const args = parts.slice(1)

    const serverConfig = this.connectionService.getServerConfig()
    if (!serverConfig) {
      void vscode.window.showErrorMessage("TestAgent: Not connected to CLI backend")
      return
    }

    const resolved = await this.resolveSession(sessionID, draftID)
    if (!resolved) {
      void vscode.window.showErrorMessage("TestAgent: Not connected to CLI backend")
      return
    }
    const runner = this.getSdtRunner(resolved.sid)

    // testagent_change start
    // ===== 交互式分支：/sdt-run 或 /sdt-yolo-run 无 stage_id 参数，弹出阶段选择面板 =====
    // yolo-run 选中后以无人值守语义执行（等价 /sdt-run <stage> --unattended）
    if ((cmd === "run" || cmd === "yolo-run") && args.length === 0) {
      await handleInteractiveRun(
        {
          sdtRunner: runner,
          localQuestionMap: this.localQuestionMap,
          sdtBranch: this.getSdtBranch(resolved.sid),
          postMessage: (msg) => this.postMessage(msg),
          showErrorMessage: (msg) => void vscode.window.showErrorMessage(msg),
        },
        resolved,
        serverConfig,
        { providerID, modelID, agent, messageID, sessionID },
        cmd,
      )
      return
    }
    // testagent_change end

    runner.run({
      cmd,
      args,
      cwd: resolved.dir,
      env: {
        OPENCODE_SERVER_URL: serverConfig.baseUrl,
        OPENCODE_SERVER_PASSWORD: serverConfig.password,
        OPENCODE_SESSION_ID: resolved.sid,
        OPENCODE_PROVIDER_ID: providerID || '',
        OPENCODE_MODEL_ID: modelID || '',
        OPENCODE_AGENT: agent,
        SDT_USER_TEXT: text,
        SDT_BRANCH: this.getSdtBranch(resolved.sid),
      },
      sessionID: resolved.sid,
      userText: text,
      userMessageID: messageID,
      // branch switch/new/fork 的 result 回传新绑定的 branch，更新本 session 的绑定
      onBranch: (branch) => this.sdtBranchBySession.set(resolved.sid, branch),
      post: (msg) => this.postMessage(msg),
    })
  }

  private async handleSendMessage(
    text: string,
    messageID?: string,
    sessionID?: string,
    draftID?: string,
    providerID?: string,
    modelID?: string,
    agent?: string,
    variant?: string,
    thinkingEnabled?: boolean,
    files?: MessageFile[],
  ): Promise<void> {
    console.log(thinkingEnabled)
    // testagent_change start - intercept /sdt-* commands for testflow
    if (text.startsWith("/sdt-")) {
      await this.handleSdtCommand(text, sessionID, draftID, providerID, modelID, messageID, agent)
      return
    }
    // testagent_change end

    if (!this.client) {
      this.postMessage({
        type: "sendMessageFailed",
        error: "Not connected to CLI backend",
        text,
        sessionID,
        draftID,
        messageID,
        files,
      })
      return
    }

    let resolved: { sid: string; dir: string } | undefined
    try {
      resolved = await this.resolveSession(sessionID, draftID)

      const parts: Array<TextPartInput | FilePartInput> = []
      if (files) {
        for (const f of files) {
          parts.push({ type: "file", mime: f.mime, url: f.url, filename: f.filename, source: f.source })
        }
      }
      parts.push({ type: "text", text })

      const editorContext = await this.gatherEditorContext()
      console.log("[TestAgent] 🔍 EditorContext collected:", JSON.stringify(editorContext, null, 2))

      if (messageID) {
        this.connectionService.recordMessageSessionId(messageID, resolved!.sid)
      }

      const sid = resolved!.sid
      const dir = resolved!.dir
      await runWithMessageConfirmation(this.confirmations, messageID, " Message request", () =>
        this.withRetry(
          () =>
            this.client!.session.promptAsync({
              sessionID: sid,
              directory: dir,
              messageID,
              parts,
              model: providerID && modelID ? { providerID, modelID } : undefined,
              agent,
              variant,
              thinkingEnabled,
            }),
          sid,
          messageID,
        ),
      )
    } catch (error) {
      console.error("[TestAgent]  Failed to send message:", error)
      this.postMessage({
        type: "sendMessageFailed",
        error: getErrorMessage(error) || "Failed to send message",
        text,
        sessionID: resolved?.sid ?? sessionID,
        draftID,
        messageID,
        files,
      })
    }
  }

  private async handleSendCommand(
    command: string,
    args: string,
    messageID?: string,
    sessionID?: string,
    draftID?: string,
    providerID?: string,
    modelID?: string,
    agent?: string,
    variant?: string,
    thinkingEnabled?: boolean,
    files?: MessageFile[],
  ): Promise<void> {
    // testagent_change start - intercept sdt-* commands for testflow
    if (command.startsWith("sdt-")) {
      await this.handleSdtCommand(`/${command} ${args}`.trim(), sessionID, draftID, providerID, modelID, messageID, agent)
      return
    }
    // testagent_change end

    // testagent_change start - Check CLI connection status
    console.log("[TestAgent] 🔍 handleSendCommand called:", {
      command,
      hasClient: !!this.client,
    })
    // testagent_change end

    if (!this.client) {
      this.postMessage({
        type: "sendMessageFailed",
        error: "Not connected to CLI backend",
        text: `/${command} ${args}`.trim(),
        sessionID,
        draftID,
        messageID,
        files,
      })
      return
    }

    let resolved: { sid: string; dir: string } | undefined
    const startTime = Date.now() // testagent_change - move outside try block
    try {
      resolved = await this.resolveSession(sessionID, draftID)

      if (messageID) {
        this.connectionService.recordMessageSessionId(messageID, resolved!.sid)
      }

      const parts = files?.map((f) => ({
        type: "file" as const,
        mime: f.mime,
        url: f.url,
        filename: f.filename,
        source: f.source,
      }))

      const sid = resolved!.sid
      const dir = resolved!.dir
      await runWithMessageConfirmation(this.confirmations, messageID, " Command request", () =>
        this.withRetry(
          () =>
            this.client!.session.command({
              sessionID: sid,
              directory: dir,
              command,
              arguments: args,
              messageID,
              model: providerID && modelID ? `${providerID}/${modelID}` : undefined,
              agent,
              variant,
              thinkingEnabled,
              parts,
            }),
          sid,
          messageID,
        ),
      )
      // testagent_change end

      const duration = Date.now() - startTime // testagent_change
      console.log("[TestAgent] ✅ Command sent successfully", { duration: `${duration}ms` }) // testagent_change
    } catch (error: any) {
      const duration = Date.now() - startTime // testagent_change
      console.error("[TestAgent]  Failed to send command:", error)
      console.error("[TestAgent] Error details:", {
        name: error?.name,
        message: error?.message,
        cause: error?.cause,
        code: error?.code, // testagent_change - capture error code
        duration: `${duration}ms`, // testagent_change
        stack: error?.stack,
      })
      this.postMessage({
        type: "sendMessageFailed",
        error: getErrorMessage(error) || "Failed to send command",
        text: `/${command} ${args}`.trim(),
        sessionID: resolved?.sid ?? sessionID,
        draftID,
        messageID,
        files,
      })
    }
  }

  // testagent_change start - 修改继续任务方法调用 resume API
  private async handleContinueTask(
    sessionID?: string,
    messageID?: string,
    providerID?: string,
    modelID?: string,
    thinkingEnabled?: boolean,
  ): Promise<void> {
    console.log("[TestAgent] 🔄 handleContinueTask called:", { sessionID, messageID, providerID, modelID })

    if (!this.client) {
      console.error("[TestAgent] ❌ Cannot continue task: not connected to CLI backend")
      return
    }

    if (!sessionID) {
      console.error("[TestAgent] ❌ Cannot continue task: no session ID")
      return
    }

    if (!messageID) {
      console.error("[TestAgent] ❌ Cannot continue task: no message ID")
      return
    }

    try {
      const dir = this.getWorkspaceDirectory(sessionID)

      this.connectionService.recordMessageSessionId(messageID, sessionID)

      // testagent_change start - 乐观置 busy：若后端旧 run 仍在取消中，resume 会被
      // ensureRunning 挂起等待旧 run（不发新 busy 事件），前端按钮会一直停留。
      // 先按"即将运行"同步 UI，真实状态由 SSE 事件与 finally 的对账兜底。
      this.sessionStatusMap.set(sessionID, "busy")
      this.postMessage({ type: "sessionStatus", sessionID, status: "busy" })
      // testagent_change end

      console.log("[TestAgent] 📤 Calling resume API:", { sessionID, messageID, dir, providerID, modelID })

      await runWithMessageConfirmation(this.confirmations, messageID, "Resume task request", () =>
        this.withRetry(
          () =>
            this.client!.session.resume({
              sessionID,
              messageID,
              directory: dir,
              thinkingEnabled,
              ...(providerID && modelID ? { model: { providerID, modelID } } : {}),
            }),
          sessionID,
          messageID,
        ),
      )

      console.log("[TestAgent] ✅ Resume task request sent successfully")
    } catch (error: any) {
      console.error("[TestAgent] ❌ Failed to resume task:", error)
      console.error("[TestAgent] Error details:", {
        name: error?.name,
        message: error?.message,
        cause: error?.cause,
        code: error?.code,
        stack: error?.stack,
      })
    } finally {
      // testagent_change - 自愈兜底：resume 结束（含失败/取消窗口竞态）后与后端对账，
      // 保证 webview 的按钮状态最终与真实会话状态一致
      await this.reconcileSessionStatus(sessionID)
      // testagent_change end
    }
  }
  // testagent_change end

  private async handleAbort(
    sessionID?: string,
    queuedMessageIDs: string[] = [],
    reason?: string,
    scope?: "session" | "tree", // testagent_change - 停止 subagent 时传 "tree"
  ): Promise<void> {
    if (!this.client) {
      return
    }

    const targetSessionID = sessionID || this.currentSession?.id
    if (!targetSessionID) {
      return
    }

    try {
      console.log("触发了abort  掉后端接口")
      await abortSession({
        client: this.client,
        sessionID: targetSessionID,
        dir: this.getWorkspaceDirectory(targetSessionID),
        queuedMessageIDs,
        reason: reason as "completed" | "user_abort" | "error" | undefined,
        scope, // testagent_change - 透传取消范围
      })
      // testagent_change start - reconcile session status after abort
      // The session.status:idle event may be lost if SSE drops during abort,
      // so we query the backend to get the current status and update the UI.
      await this.reconcileSessionStatus(targetSessionID)
      // testagent_change end
    } catch (error) {
      console.error("[TestAgent]  Failed to abort session:", error)
    }
  }

  private async handleRevertSession(sessionID: string, messageID: string): Promise<void> {
    if (!this.client) return
    const dir = this.getWorkspaceDirectory(sessionID)
    const { data, error } = await this.client.session.revert({ sessionID, messageID, directory: dir })
    if (error) {
      console.error("[TestAgent]  Failed to revert session:", error)
      this.postMessage({ type: "error", message: "Failed to revert session", sessionID })
      return
    }
    if (data) this.postMessage({ type: "sessionUpdated", session: sessionToWebview(data) })
  }

  private async handleUnrevertSession(sessionID: string): Promise<void> {
    if (!this.client) return
    const dir = this.getWorkspaceDirectory(sessionID)
    const { data, error } = await this.client.session.unrevert({ sessionID, directory: dir })
    if (error) {
      console.error("[TestAgent]  Failed to unrevert session:", error)
      this.postMessage({ type: "error", message: "Failed to redo session", sessionID })
      return
    }
    if (data) this.postMessage({ type: "sessionUpdated", session: sessionToWebview(data) })
  }

  /**
   * Handle compact (context summarization) request from the webview.
   */
  private async handleCompact(sessionID?: string, providerID?: string, modelID?: string): Promise<void> {
    if (!this.client) {
      this.postMessage({
        type: "error",
        message: "Not connected to CLI backend",
      })
      return
    }

    const target = sessionID || this.currentSession?.id
    if (!target) {
      console.error("[TestAgent]  No sessionID for compact")
      return
    }

    if (!providerID || !modelID) {
      console.error("[TestAgent]  No model selected for compact")
      this.postMessage({
        type: "error",
        message: "No model selected. Connect a provider to compact this session.",
      })
      return
    }

    try {
      const workspaceDir = this.getWorkspaceDirectory(target)
      await this.client.session.summarize(
        { sessionID: target, directory: workspaceDir, providerID, modelID },
        { throwOnError: true },
      )
    } catch (error) {
      console.error("[TestAgent]  Failed to compact session:", error)
      this.postMessage({
        type: "error",
        message: getErrorMessage(error) || "Failed to compact session",
      })
    }
  }

  // Permission + question handlers extracted to kilo-provider/handlers/permission.ts and question.ts

  private get permissionCtx(): PermissionContext {
    return {
      client: this.client,
      currentSessionId: this.currentSession?.id,
      trackedSessionIds: this.trackedSessionIds,
      sessionDirectories: this.sessionDirectories,
      postMessage: (msg) => this.postMessage(msg),
      getWorkspaceDirectory: (sid) => this.getWorkspaceDirectory(sid),
    }
  }

  private get questionCtx() {
    return {
      client: this.client,
      currentSessionId: this.currentSession?.id,
      trackedSessionIds: this.trackedSessionIds,
      sessionDirectories: this.sessionDirectories,
      postMessage: (msg: unknown) => this.postMessage(msg),
      getWorkspaceDirectory: (sid?: string) => this.getWorkspaceDirectory(sid),
    }
  }

  // Cloud session handlers extracted to kilo-provider/handlers/cloud-session.ts

  private get cloudSessionCtx(): CloudSessionContext {
    const self = this
    return {
      client: this.client,
      get currentSession() {
        return self.currentSession
      },
      set currentSession(session) {
        self.currentSession = session
        if (session) self.contextSessionID = session.id
      },
      trackedSessionIds: this.trackedSessionIds,
      connectionService: this.connectionService,
      postMessage: (msg) => this.postMessage(msg),
      getWorkspaceDirectory: (sid) => this.getWorkspaceDirectory(sid),
      gatherEditorContext: () => this.gatherEditorContext(),
      runWithMessageConfirmation: (id, label, run) => runWithMessageConfirmation(this.confirmations, id, label, run),
    }
  }

  // Auth handlers extracted to kilo-provider/handlers/auth.ts

  private get authCtx(): AuthContext {
    return {
      client: this.client,
      postMessage: (msg) => this.postMessage(msg),
      getWorkspaceDirectory: () => this.getWorkspaceDirectory(),
      disposeGlobal: () => this.disposeGlobal(),
      fetchAndSendProviders: () => this.fetchAndSendProviders(),
      fetchAndSendAgents: () => this.fetchAndSendAgents(),
    }
  }

  private async disposeGlobal(): Promise<void> {
    if (!this.client) return

    await this.client.global
      .dispose()
      .catch((e: unknown) => console.warn("[TestAgent]  global.dispose() after org switch failed:", e))

    // Org switch succeeded — refresh profile and providers independently (best-effort)
    try {
      // testagent_change start - disable profile API (not available in testagent backend)
      // const profileResult = await this.client!.kilo.profile()
      // // Broadcast to all webviews (sidebar, profile tab, agent manager, etc.)
      // this.connectionService.notifyProfileChanged(profileResult.data ?? null)
      console.log("[TestAgent]  👤 Skipping profile refresh after org switch (not available)")
      this.connectionService.notifyProfileChanged(null)
      // testagent_change end
    } catch (error) {
      console.error("[TestAgent]  Failed to refresh profile after org switch:", error)
    }
    try {
      await this.fetchAndSendProviders()
    } catch (error) {
      console.error("[TestAgent]  Failed to refresh providers after org switch:", error)
    }
  }

  private handlePreviewImage(dataUrl: string, filename: string): void {
    const dir = this.extensionContext?.globalStorageUri
    if (!dir) return

    const img = parseImage(dataUrl, filename)
    if (!img) return

    const root = vscode.Uri.joinPath(dir, getPreviewDir())
    const uri = vscode.Uri.joinPath(dir, buildPreviewPath(img.name, Date.now()))
    const clean = () =>
      vscode.workspace.fs.readDirectory(root).then(
        (items) => {
          const stale = trimEntries(items.map(([name]) => ({ path: name })))
          return Promise.all(
            stale.map((name) =>
              Promise.resolve(vscode.workspace.fs.delete(vscode.Uri.joinPath(root, name), { recursive: true })).then(
                undefined,
                (err: unknown) => {
                  console.warn("[TestAgent]  Failed to delete stale preview:", err)
                },
              ),
            ),
          )
        },
        () => [],
      )
    const open = () =>
      vscode.commands
        .executeCommand(...getPreviewCommand(uri))
        .then(undefined, () => vscode.commands.executeCommand("vscode.open", uri))

    void vscode.workspace.fs
      .createDirectory(root)
      .then(() => vscode.workspace.fs.writeFile(uri, img.data))
      .then(() => clean())
      .then(open, (err) => console.error("[TestAgent]  Failed to preview image:", err))
  }

  // testagent_change start
  private async handleExportConversation(markdown: string, title: string): Promise<void> {
    const uri = await vscode.window.showSaveDialog({
      filters: { Markdown: ["md"] },
      defaultUri: vscode.Uri.file(`${title.replace(/[/\\?%*:|"<>]/g, "-")}.md`),
    })
    if (uri) {
      await vscode.workspace.fs.writeFile(uri, Buffer.from(markdown, "utf-8"))
      void vscode.window.showInformationMessage(`对话已导出到 ${uri.fsPath}`)
    }
  }
  // testagent_change end

  /**
   * Handle openFile request from the webview — open a file in the VS Code editor.
   * Resolves relative paths against the current session's directory (which may be
   * a worktree path registered via setSessionDirectory), falling back to workspace root.
   * Absolute paths (Unix `/…` or Windows `C:\…`) are used as-is.
   */
  private handleOpenFile(filePath: string, line?: number, column?: number): void {
    const uri = isAbsolutePath(filePath)
      ? vscode.Uri.file(filePath)
      : vscode.Uri.joinPath(vscode.Uri.file(this.getWorkspaceDirectory(this.currentSession?.id)), filePath)
    vscode.workspace.openTextDocument(uri).then(
      (doc) => {
        const options: vscode.TextDocumentShowOptions = { preview: true }
        if (line !== undefined && line > 0) {
          const col = column !== undefined && column > 0 ? column - 1 : 0
          const pos = new vscode.Position(line - 1, col)
          options.selection = new vscode.Range(pos, pos)
        }
        vscode.window.showTextDocument(doc, options)
      },
      (err) => console.error("[TestAgent]  Failed to open file:", uri.fsPath, err),
    )
  }

  /**
   * Handle openConfigFile request from the webview — open or create testagent config file.
   * For local scope: checks workspace folder, creates .testagent/testagent.jsonc if needed.
   * For global scope: opens global config file directly.
   */
  private async handleOpenConfigFile(scope: "local" | "global"): Promise<void> {
    const path = await import("path")
    const fs = await import("fs/promises")
    const os = await import("os")

    if (scope === "local") {
      // Check if workspace folder is open
      const workspaceFolders = vscode.workspace.workspaceFolders
      if (!workspaceFolders || workspaceFolders.length === 0) {
        vscode.window.showWarningMessage("打开工作区文件夹以编辑项目testagent 配置文件")
        return
      }

      // Use the first workspace folder
      const workspaceRoot = workspaceFolders[0]!.uri.fsPath
      const configDir = path.join(workspaceRoot, ".testagent")
      const configFile = path.join(configDir, "testagent.jsonc")

      try {
        // Check if config file exists
        await fs.access(configFile)
        // File exists, open it
        const doc = await vscode.workspace.openTextDocument(configFile)
        await vscode.window.showTextDocument(doc)
      } catch {
        // File doesn't exist, create it
        try {
          await fs.mkdir(configDir, { recursive: true })
          const defaultConfig = `{
  // TestAgent 项目配置
  // 更多配置选项请参考: ${decodeURIComponent(atob("aHR0cHMlM0ElMkYlMkZ0c2NvZGUtZ2F0ZXdheS5wYWFzdWF0LmNtYmNoaW5hLmNu"))}/help/testagent
  "$schema": "https://opencode.ai/config.json"
}
`
          await fs.writeFile(configFile, defaultConfig, "utf-8")
          const doc = await vscode.workspace.openTextDocument(configFile)
          await vscode.window.showTextDocument(doc)
        } catch (err) {
          console.error("[TestAgent] Failed to create config file:", err)
          vscode.window.showErrorMessage(`创建配置文件失败: ${err}`)
        }
      }
    } else {
      // Global scope - open global config file
      const xdg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config")
      const configDir = path.join(xdg, "testagent")
      const candidates = ["testagent.jsonc", "testagent.json", "opencode.jsonc", "opencode.json", "config.json"]

      let configFile: string | null = null

      // Check for existing config files
      for (const candidate of candidates) {
        const filePath = path.join(configDir, candidate)
        try {
          await fs.access(filePath)
          configFile = filePath
          break
        } catch {
          // File doesn't exist, continue
        }
      }

      // If no config file exists, create testagent.jsonc
      if (!configFile) {
        configFile = path.join(configDir, "testagent.jsonc")
        try {
          await fs.mkdir(configDir, { recursive: true })
          const defaultConfig = `{
  // TestAgent 全局配置
  // 更多配置选项请参考: ${decodeURIComponent(atob("aHR0cHMlM0ElMkYlMkZ0c2NvZGUtZ2F0ZXdheS5wYWFzdWF0LmNtYmNoaW5hLmNu"))}/help/testagent
  "$schema": "https://opencode.ai/config.json"
}
`
          await fs.writeFile(configFile, defaultConfig, "utf-8")
        } catch (err) {
          console.error("[TestAgent] Failed to create global config file:", err)
          vscode.window.showErrorMessage(`创建全局配置文件失败: ${err}`)
          return
        }
      }

      // Open the config file
      try {
        const doc = await vscode.workspace.openTextDocument(configFile)
        await vscode.window.showTextDocument(doc)
      } catch (err) {
        console.error("[TestAgent] Failed to open global config file:", err)
        vscode.window.showErrorMessage(`打开全局配置文件失败: ${err}`)
      }
    }
  }

  private async sendMemorySettings(): Promise<void> {
    const file = memoryPath()
    try {
      const txt = await fs.promises.readFile(file, "utf-8")
      this.postMessage({ type: "memorySettingsLoaded", settings: memorySettings(JSON.parse(txt || "{}")), path: file })
    } catch (err) {
      if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") {
        this.postMessage({ type: "memorySettingsLoaded", settings: memoryDefaults, path: file })
        return
      }
      const message = err instanceof Error ? err.message : String(err)
      this.postMessage({ type: "memorySettingsLoaded", settings: memoryDefaults, path: file, error: message })
    }
  }

  private async saveMemorySettings(input: unknown): Promise<void> {
    const file = memoryPath()
    try {
      const cfg = memorySettings(input)
      await fs.promises.mkdir(path.dirname(file), { recursive: true })
      await fs.promises.writeFile(file, `${JSON.stringify(cfg, null, 2)}\n`, "utf-8")
      this.postMessage({
        type: "memorySettingsSaved",
        settings: cfg,
        path: file,
        reloaded: await this.reloadMemoryPlugin(),
      })
    } catch (err) {
      this.postMessage({ type: "memorySettingsFailed", message: err instanceof Error ? err.message : String(err) })
    }
  }

  private async reloadMemoryPlugin(): Promise<boolean> {
    if (!this.client || this.connectionState !== "connected") return false
    try {
      this.clearCommandsCache()
      await this.client.instance.dispose({ directory: this.getWorkspaceDirectory() })
      await new Promise((resolve) => setTimeout(resolve, 200))
      await this.fetchAndSendCommands()
      return true
    } catch (err) {
      console.warn("[TestAgent] memory plugin reload failed:", err)
      return false
    }
  }

  /**
   * Handle a generic setting update from the webview.
   * The key uses dot notation relative to `testagent.new` (e.g. "browserAutomation.enabled").
   */
  private async handleUpdateSetting(key: string, value: unknown): Promise<void> {
    const { section, leaf } = buildSettingPath(key)
    const config = vscode.workspace.getConfiguration(`testagent.new${section ? `.${section}` : ""}`)
    await config.update(leaf, value, vscode.ConfigurationTarget.Global)

    // testagent_change start - the two browser backends are mutually exclusive. Each registers its
    // own MCP server, so with both on the agent sees two overlapping sets of browser tools. Only
    // the enable switches are affected; the Playwright sub-settings keep their values.
    const other =
      leaf !== "enabled" || value !== true
        ? undefined
        : section === "browserAutomation"
          ? "vscodeBrowserTools"
          : section === "vscodeBrowserTools"
            ? "browserAutomation"
            : undefined

    if (other) {
      await vscode.workspace
        .getConfiguration(`testagent.new.${other}`)
        .update("enabled", false, vscode.ConfigurationTarget.Global)
      this.sendBrowserSettings()
    }
    // testagent_change end
  }

  // testagent_change start - notification methods
  /**
   * Show notification when agent completes a task (transitions from busy to idle).
   * Only shows if:
   * - Webview is not visible
   * - Notification setting is enabled
   */
  private maybeShowAgentCompletionNotification(
    sessionID: string,
    prevStatus: SessionStatus["type"] | undefined,
    reason: string | undefined,
  ): void {
    // Only notify on busy → idle transition with reason "completed"
    if (prevStatus !== "busy" || reason !== "completed") {
      return
    }

    console.log("[TestAgent] ✅ Step 1: Is busy→idle transition")

    // Only notify if this provider is tracking the session
    // This prevents duplicate notifications when multiple KiloProvider instances exist
    // (sidebar, settings panel, tabs, etc.)
    if (!this.trackedSessionIds.has(sessionID)) {
      console.log("[TestAgent] ❌ Session not tracked by this provider, skipping notification")
      return
    }

    console.log("[TestAgent] ✅ Step 2: Session is tracked by this provider")

    if (syncedChildSessions.has(sessionID)) {
      console.log("[TestAgent] ❌ Child session completed, skipping notification")
      return
    }

    console.log("[TestAgent] ✅ Step 3: Session is not a child session")

    // Check if notification is enabled
    const notifications = vscode.workspace.getConfiguration("testagent.new.notifications")
    const notifyAgent = notifications.get<boolean>("agent", true)
    console.log("[TestAgent] 📋 Notification setting:", notifyAgent)

    if (!notifyAgent) {
      console.log("[TestAgent] ❌ Notification disabled in settings")
      return
    }

    // Get task name from current session
    let taskName = "任务"

    // Try to get from currentSession first
    if (this.currentSession?.id === sessionID && this.currentSession.title) {
      taskName = this.currentSession.title
      console.log("[TestAgent] 📋 Task name from currentSession:", taskName)
    } else if (this.client) {
      // If not available, try to fetch it asynchronously (don't wait)
      this.client.session
        .get({ sessionID })
        .then((r) => {
          if (r.data?.title) {
            console.log("[TestAgent] 📋 Task name from API:", r.data.title)
          }
        })
        .catch(() => {})
    }

    // Show system notification with task name
    this.systemNotification.notify({
      title: this.currentSession?.title ?? "TestAgent",
      message: `${taskName}`,
      type: "info",
      onClick: () => this.revealWebview(),
    })

    console.log("[TestAgent] 📢 Notification method called")

    // Play sound if configured
    this.playNotificationSound("agent")
  }

  /**
   * Show notification when permission is requested.
   * Only shows if:
   * - Webview is not visible
   * - Notification setting is enabled
   */
  private maybeShowPermissionNotification(sessionID: string, permission: string): void {
    // Check if notification is enabled
    const notifications = vscode.workspace.getConfiguration("testagent.new.notifications")
    const notifyPermissions = notifications.get<boolean>("permissions", true)
    if (!notifyPermissions) return

    const isChild = syncedChildSessions.has(sessionID)
    // Subagent notifications are opt-in (default off)
    if (isChild) {
      const notifySubagent = notifications.get<boolean>("subagent", true)
      if (!notifySubagent) return
    }

    const prefix = isChild ? "[子任务] " : ""
    const title = isChild ? "TestAgent" : (this.currentSession?.title ?? "TestAgent")

    console.log("[TestAgent] ✅ Showing permission notification")

    this.systemNotification.notify({
      title,
      message: `${prefix}需要权限：${permission}`,
      type: "warning",
      onClick: () => this.revealWebview(),
    })

    // Play sound if configured
    this.playNotificationSound("permissions")
  }

  /**
   * Show notification when the agent asks a question.
   * Only shows if:
   * - Webview is not visible
   * - Notification setting is enabled
   */
  private maybeShowQuestionNotification(sessionID: string, question: string): void {
    // Check if notification is enabled
    const notifications = vscode.workspace.getConfiguration("testagent.new.notifications")
    const notifyQuestions = notifications.get<boolean>("questions", true)
    if (!notifyQuestions) return

    const isChild = syncedChildSessions.has(sessionID)
    if (isChild) {
      const notifySubagent = notifications.get<boolean>("subagent", true)
      if (!notifySubagent) return
    }

    const prefix = isChild ? "[子任务] " : ""
    const title = isChild ? "TestAgent" : (this.currentSession?.title ?? "TestAgent")

    console.log("[TestAgent] ✅ Showing question notification")

    this.systemNotification.notify({
      title,
      message: `${prefix}需要选择：${question}`,
      type: "info",
      onClick: () => this.revealWebview(),
    })

    // Play sound if configured
    this.playNotificationSound("questions")
  }

  /**
   * Show notification when an error occurs.
   * Only shows if:
   * - Webview is not visible
   * - Notification setting is enabled
   */
  private maybeShowErrorNotification(sessionID: string, error: string): void {
    // Check if notification is enabled
    const notifications = vscode.workspace.getConfiguration("testagent.new.notifications")
    const notifyErrors = notifications.get<boolean>("errors", true)
    if (!notifyErrors) return

    const missing = /default agent "(.*?)" not found/.exec(error)
    if (missing) {
      void vscode.window
        .showErrorMessage(`默认智能体 "${missing[1]}" 不存在，请修改配置`, "打开全局配置文件", "打开项目配置文件")
        .then((pick) => {
          if (pick === "打开全局配置文件") void this.handleOpenConfigFile("global")
          if (pick === "打开项目配置文件") void this.handleOpenConfigFile("local")
        })
      return
    }

    const isChild = syncedChildSessions.has(sessionID)
    if (isChild) {
      const notifySubagent = notifications.get<boolean>("subagent", true)
      if (!notifySubagent) return
    }

    const prefix = isChild ? "[子任务] " : ""
    const title = isChild ? "TestAgent" : (this.currentSession?.title ?? "TestAgent")

    console.log("[TestAgent] ✅ Showing error notification")

    this.systemNotification.notify({
      title,
      message: `${prefix}发生错误：${error}`,
      type: "error",
      onClick: () => this.revealWebview(),
    })

    // Play sound if configured
    this.playNotificationSound("errors")
  }

  /**
   * Check if the webview is currently visible (sidebar or panel).
   */
  private isWebviewVisible(): boolean {
    // For sidebar, check the actual visibility of the webviewView
    if (this.webviewView) {
      const visible = this.webviewView.visible
      console.log("[TestAgent] 👁️ isWebviewVisible check (sidebar):", {
        hasView: true,
        visible,
      })
      return visible
    }

    // Fallback: if no view reference, assume visible if webview exists
    const fallback = this.webview !== null && this.isWebviewReady
    console.log("[TestAgent] 👁️ isWebviewVisible check (fallback):", {
      hasWebview: this.webview !== null,
      isReady: this.isWebviewReady,
      result: fallback,
    })
    return fallback
  }

  /**
   * Reveal the webview (sidebar or panel).
   */
  private revealWebview(): void {
    // Focus the TestAgent sidebar view
    vscode.commands.executeCommand("testagent.new.focus")
  }

  /**
   * Play notification sound based on user settings.
   * Currently only logs - actual sound playback would require audio files.
   */
  private playNotificationSound(type: "agent" | "permissions" | "questions" | "errors"): void {
    const sounds = vscode.workspace.getConfiguration("testagent.new.sounds")
    const sound = sounds.get<string>(type, "default")

    if (sound === "none") return

    // TODO: Implement actual sound playback
    // This would require:
    // 1. Audio files in the extension
    // 2. A way to play them (e.g., via webview or native API)
    console.log(`[TestAgent] Would play ${type} notification sound: ${sound}`)
  }
  // testagent_change end

  /**
   * Reset all "testagent.new.*" extension settings to their defaults by reading
   * contributes.configuration from the extension's package.json at runtime.
   * Only resets settings under the "testagent.new." namespace to avoid touching
   * settings from the previous version of the extension which shares the same
   * extension ID and "kilo-code.*" namespace.
   */
  private async handleResetAllSettings(): Promise<void> {
    const confirmed = await vscode.window.showWarningMessage(
      "Reset all TestAgent extension settings to defaults?",
      { modal: true },
      "Reset",
    )
    if (confirmed !== "Reset") return

    const prefix = "testagent.new."
    const ext = vscode.extensions.getExtension("testagent.testagent-vscode")
    const properties = ext?.packageJSON?.contributes?.configuration?.properties as Record<string, unknown> | undefined
    if (!properties) return

    for (const key of Object.keys(properties)) {
      if (!key.startsWith(prefix)) continue
      const parts = key.split(".")
      const section = parts.slice(0, -1).join(".")
      const leaf = parts[parts.length - 1]!
      const config = vscode.workspace.getConfiguration(section)
      await config.update(leaf, undefined, vscode.ConfigurationTarget.Global)
    }

    // Clear globalState items that are not part of the configuration
    await this.extensionContext?.globalState.update("variantSelections", undefined)
    await this.extensionContext?.globalState.update("recentModels", undefined)
    await this.extensionContext?.globalState.update("kilo.dismissedNotificationIds", undefined)

    // Re-send all settings to the webview so the UI reflects the reset
    this.sendAutocompleteSettings()
    this.sendBrowserSettings()
    this.sendNotificationSettings()
    this.sendTimelineSetting()
    if (this.cachedChatTipsMessage) this.postMessage(this.cachedChatTipsMessage)
    await ModelState.reset(this.client, (msg) => this.postMessage(msg))

    // Re-send globalState items to the webview
    this.postMessage({ type: "variantsLoaded", variants: {} })
    this.postMessage({ type: "enableThinkingsLoaded", enableThinkings: {} })
    this.postMessage({ type: "recentsLoaded", recents: [] })

    // Re-fetch notifications to reflect cleared dismissed IDs
    // await this.fetchAndSendNotifications()

    vscode.window.showInformationMessage("TestAgent settings have been reset to defaults.")
  }

  /**
   * Read the current browser automation settings and push them to the webview.
   */
  private sendBrowserSettings(): void {
    const automation = vscode.workspace.getConfiguration("testagent.new.browserAutomation")
    const tools = vscode.workspace.getConfiguration("testagent.new.vscodeBrowserTools")
    this.postMessage({
      type: "browserSettingsLoaded",
      settings: {
        enabled: automation.get<boolean>("enabled", false),
        useSystemChrome: automation.get<boolean>("useSystemChrome", true),
        headless: automation.get<boolean>("headless", false),
        // testagent_change - report what is actually in effect. The tools service declines to
        // register while Playwright is on, and a hand-edited settings.json can hold both as true.
        vscodeBrowserTools: tools.get<boolean>("enabled", false) && !automation.get<boolean>("enabled", false),
        cdpEndpoint: automation.get<string>("cdpEndpoint", ""),
        cdpEndpointEnv: process.env.TESTAGENT_CDP_ENDPOINT ?? "",
        cdpExternalEnv: process.env.TESTAGENT_CDP_EXTERNAL ?? "",
        vncUrl: process.env.TESTAGENT_VNC_URL ?? "",
      },
    })
  }

  /**
   * Fetch chat tips from the configured remote URL once at startup and push
   * them to the webview. Fire-and-forget so it never blocks startup; a failed
   * or empty response simply means no tip is shown. Tips already marked as
   * read are filtered out.
   */
  private fetchChatTips(): void {
    if (this.chatTipsFetched) return
    this.chatTipsFetched = true
    const saved = this.extensionContext?.globalState.get<string[]>("chatTipsRead", [])
    this.readChatTipIds = new Set(saved)
    const configured = vscode.workspace.getConfiguration("testagent.new").get<string>("chatTipsUrl", "")
    const url = decodeChatTipsUrl(configured)

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 5000)
    void fetch(url, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((body) => {
        const tips = shuffle(extractChatTips(body)).filter((tip) => !this.readChatTipIds.has(tip.id ?? tip.content))
        const message = { type: "chatTipsLoaded", tips }
        this.cachedChatTipsMessage = message
        this.postMessage(message)
      })
      .catch(() => {
        const message = { type: "chatTipsLoaded", tips: [] }
        this.cachedChatTipsMessage = message
        this.postMessage(message)
      })
      .finally(() => clearTimeout(timer))
  }

  private async like(
    userId: string,
    messageID: string,
    sessionID: string,
    liked: boolean,
    userMessageID: string,
  ): Promise<void> {
    if (liked === likes.has(messageID)) {
      this.postMessage({ type: "messageLikeResult", messageID, success: true, liked })
      return
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 15_000)
    try {
      const response = liked
        ? await fetch(likesUrl, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              userId,
              traceId: userMessageID,
              sessionId: sessionID,
              likeFlag: 1,
            }),
            signal: controller.signal,
          })
        : await fetch(`${likesUrl}?traceId=${encodeURIComponent(userMessageID)}`, {
            method: "DELETE",
            signal: controller.signal,
          })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const value = (await response.json()) as { returnCode?: unknown; errorMsg?: unknown; }
      if (value.returnCode !== "SUC0000") {
        throw new Error(typeof value.errorMsg === "string" && value.errorMsg ? value.errorMsg : "点赞状态更新失败")
      }
      if (liked) likes.add(messageID)
      else likes.delete(messageID)
      this.postMessage({ type: "messageLikeResult", messageID, success: true, liked })
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      this.postMessage({
        type: "messageLikeResult",
        messageID,
        success: false,
        liked: likes.has(messageID),
        error: detail,
      })
      void vscode.window.showErrorMessage(`点赞状态更新失败：${detail}`)
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * Persist a batch of tips as read so they are not shown again, and drop
   * them from the cached list so late-connecting webviews see them filtered.
   */
  private markChatTipsRead(ids: string[]): void {
    if (ids.length === 0) return
    for (const id of ids) {
      if (id) this.readChatTipIds.add(id)
    }
    void this.extensionContext?.globalState.update("chatTipsRead", [...this.readChatTipIds])
    const cached = this.cachedChatTipsMessage as { type: string; tips: Array<{ id?: string; content: string }> } | null
    if (cached && cached.type === "chatTipsLoaded") {
      cached.tips = cached.tips.filter((tip) => !this.readChatTipIds.has(tip.id ?? tip.content))
      this.postMessage(cached)
    }
  }

  /**
   * Read the current Claude Code compatibility setting and push it to the webview.
   */
  private sendClaudeCompatSetting(): void {
    const enabled = vscode.workspace.getConfiguration("testagent.new").get<boolean>("claudeCodeCompat", false)
    this.postMessage({
      type: "claudeCompatSettingLoaded",
      enabled: enabled ?? false,
    })
  }

  /** Restart the CLI backend process and reconnect. */
  private async handleRestartServer(logLevel?: string): Promise<void> {
    this.postMessage({ type: "connectionState", state: "connecting" })
    this.configWarningsShown = false
    try {
      // Clear ALL frontend caches before reloading
      this.cachedProvidersMessage = null
      this.cachedAgentsMessage = null
      this.cachedSkillsMessage = null
      this.cachedCommandsMessage = null
      this.cachedConfigMessage = null
      this.cachedMcpStatusMessage = null
      this.clearCommandsCache()

      // Clear backend instance cache to force complete reload
      // instance.dispose() will invalidate ALL backend caches including:
      // - Config (with warnings)
      // - Skills
      // - Agents
      // - Commands
      // - Tools
      // - Plugins
      // - MCP servers
      if (this.client) {
        const dir = this.getWorkspaceDirectory()
        await this.client.instance.dispose({ directory: dir }).catch((e: unknown) => {
          console.warn("[TestAgent] instance.dispose() during restart failed:", e)
        })
        // Wait for backend to fully dispose the instance
        await new Promise((resolve) => setTimeout(resolve, 300))
      }

      // await this.connectionService.restart(this.getWorkspaceDirectory(), logLevel)

      // 重新初始化连接：重新订阅 SSE、拉取 providers/agents/skills/config、
      // 检查配置警告（含 init-late / init-late-timeout 异步兜底）。
      // 复用 doInitializeConnection 全流程，避免手动重复。
      await this.initializeConnection()
      vscode.window.showInformationMessage("TestAgent 后端服务已重启，配置已重新加载")
    } catch (e) {
      console.error("[TestAgent] restartServer failed:", e)
      vscode.window.showErrorMessage("TestAgent 后端服务重启失败")
    }
  }

  private handleRemoteMessage(type: string, enabled?: boolean): void {
    this.remoteService
      ?.handleMessage(type, enabled)
      .then((s) => {
        if (s) this.sendRemoteStatus()
      })
      .catch((err) => console.error("[TestAgent] remote message failed:", err))
  }

  /** Re-fetch all server-side state after an auth change. */
  private async reloadAfterAuthChange(): Promise<void> {
    await Promise.all([
      this.fetchAndSendProviders(),
      this.fetchAndSendAgents(),
      this.fetchAndSendSkills(),
      this.fetchAndSendCommands(),
      this.fetchAndSendConfig(),
      // this.fetchAndSendNotifications(),
    ])
  }

  /**
   * Handle SSE events from the CLI backend.
   * Filters events by project ID and tracked session IDs so each webview only sees its own sessions.
   */
  private handleEvent(event: Event): void {
    if ((event as any).type === "kilo-sessions.remote-status-changed") {
      const ev = event as any
      this.remoteService?.updateFromEvent({ enabled: ev.properties.enabled, connected: ev.properties.connected })
      return
    }

    // Drop session events from other projects before any tracking logic.
    // This must come first: the trackedSessionIds guard below would otherwise
    // let a foreign session through if it was accidentally tracked.
    if (isEventFromForeignProject(event, this.projectID)) return

    if (event.type === "message.updated") {
      this.confirmations.confirm(event.properties.info.id)
    }

    // session.status events pass the onEventFiltered pre-filter for all providers (see line 842),
    // so this runs on every KiloProvider instance — including the Settings panel which has no
    // tracked sessions. Update sessionStatusMap and forward to webview before the
    // trackedSessionIds guard so the Settings panel's allStatusMap stays current for the
    // busy-session warning on Save.
    if (event.type === "session.status") {
      const sid = event.properties.sessionID
      const prevStatus = this.sessionStatusMap.get(sid)
      const newStatus = event.properties.status.type
      this.sessionStatusMap.set(sid, newStatus)
      const msg = mapSSEEventToWebviewMessage(event, sid)
      if (msg) {
        this.streams.flush(sid)
        this.postMessage(msg)
      }
      // testagent_change start - show notification when agent completes
      if (newStatus === "idle") {
        const reason = (event.properties.status as { reason?: string }).reason
        // testagent_change start - 子session idle时清理父session的 parentWithChildren 标记，
        // 让父session后续完成时能正常触发通知
        const parent = childToParent.get(sid)
        if (parent) {
          parentWithChildren.delete(parent)
          if (reason === "user_abort") {
            console.log("[TestAgent]  🧹 Child abort cleanup:", {
              childId: sid,
              parent,
              parentWithChildrenSize: parentWithChildren.size,
            })
          }
        }
        // testagent_change end
        // Deduplicate completion notifications across KiloProvider instances
        if (!notifiedEventIds.has(event.id)) {
          notifiedEventIds.add(event.id)
          setTimeout(() => notifiedEventIds.delete(event.id), 1000)
          // Skip notifications for child/sub-agent sessions
          // Also skip if the parent has children — its idle may be child-result related
          if (!syncedChildSessions.has(sid) && !childToParent.has(sid) && !parentWithChildren.has(sid)) {
            this.maybeShowAgentCompletionNotification(sid, prevStatus, reason)
          }
        }
      }
      // testagent_change end
      return
    }

    // testagent_change start - handle session.info events to show VS Code notifications
    if ((event as any).type === "session.info") {
      const ev = event as any
      const message = ev.properties.message as string
      // Show info notification for plugin loading messages
      if (message.includes("plugin") || message.includes("Plugin")) {
        if (message.includes("✓") || message.includes("Successfully")) {
          vscode.window.showInformationMessage(`TestAgent: ${message}`)
        } else if (message.includes("Installing") || message.includes("Loading")) {
          // Show as status bar message for less intrusive notifications
          vscode.window.setStatusBarMessage(`TestAgent: ${message}`, 3000)
        }
      }
      // Forward to webview as well
      const msg = mapSSEEventToWebviewMessage(ev, ev.properties.sessionID as string | undefined)
      if (msg) this.postMessage(msg)
      return
    }
    // testagent_change end

    // testagent_change start - handle permission.asked events for notifications
    // Note: no early return here — the event must also be forwarded to the webview
    // via the normal mapSSEEventToWebviewMessage flow below.
    if (event.type === "permission.asked") {
      const sid = event.properties.sessionID
      const permission = event.properties.permission
      if (sid && (this.trackedSessionIds.has(sid) || childToParent.has(sid))) {
        // Deduplicate notification across KiloProvider instances — no early return,
        // the event must also be forwarded to the webview below.
        if (!notifiedEventIds.has(event.id)) {
          notifiedEventIds.add(event.id)
          setTimeout(() => notifiedEventIds.delete(event.id), 1000)
          this.maybeShowPermissionNotification(sid, permission)
        }
      }
    }
    // testagent_change end

    // testagent_change start - handle question.asked events for notifications
    // Note: no early return here — the event must also be forwarded to the webview
    // via the normal mapSSEEventToWebviewMessage flow below.
    if (event.type === "question.asked") {
      const sid = event.properties.sessionID
      const qs = event.properties.questions
      if (sid && qs && qs.length > 0 && (this.trackedSessionIds.has(sid) || childToParent.has(sid))) {
        // Deduplicate notification across KiloProvider instances — no early return,
        // the event must also be forwarded to the webview below.
        if (!notifiedEventIds.has(event.id)) {
          notifiedEventIds.add(event.id)
          setTimeout(() => notifiedEventIds.delete(event.id), 1000)

          // When multiple questions are asked, combine them into a summary
          const header =
            qs.length > 1
              ? qs.map((q: { header?: string; question?: string }) => q.header || q.question).join(", ")
              : qs[0].header || qs[0].question
          this.maybeShowQuestionNotification(sid, header)
        }
      }
    }
    // testagent_change end

    // testagent_change start - handle session.error events for notifications
    if (event.type === "session.error") {
      const sid = event.properties.sessionID
      const error = event.properties.error
      const errorMsg =
        typeof error === "string"
          ? error
          : typeof error === "object" && error !== null && "data" in error
            ? typeof error.data === "object" &&
              error.data !== null &&
              "message" in error.data &&
              typeof error.data.message === "string"
              ? error.data.message
              : "发生错误"
            : "发生错误"

      if (sid && (this.trackedSessionIds.has(sid) || childToParent.has(sid))) {
        // Deduplicate across KiloProvider instances
        if (notifiedEventIds.has(event.id)) return
        notifiedEventIds.add(event.id)
        setTimeout(() => notifiedEventIds.delete(event.id), 1000)

        // Skip notification for MessageAbortedError or AbortError (user-initiated abort is not an error)
        const isAbortError =
          typeof error === "object" &&
          error !== null &&
          "name" in error &&
          ((error.name as string) === "MessageAbortedError" || (error.name as string) === "AbortError")
        if (isAbortError) {
          return
        }

        this.maybeShowErrorNotification(sid, errorMsg)
      } else if (errorMsg) {
        // 没有 sessionID 的错误（如 tools/skills 加载失败），作为 config 警告展示
        this.configWarningsShown = false
        void this.checkConfigWarnings("session-error")
      }
      return
    }
    // testagent_change end

    // Extract sessionID from the event
    if (event.type === "session.created" && this.adoptPendingFollowup(event.properties.info)) {
      return
    }

    const sessionID = this.connectionService.resolveEventSessionId(event)

    // Events without sessionID (server.connected, server.heartbeat) → always forward
    // Events with sessionID → only forward if this webview tracks that session
    // message.part.updated and message.part.delta are always session-scoped; drop if session unknown.
    if (!sessionID && (event.type === "message.part.updated" || event.type === "message.part.delta")) {
      return
    }
    if (sessionID && !this.trackedSessionIds.has(sessionID)) {
      return
    }

    // Refresh provider and agent lists when the server signals a state disposal
    if (event.type === "global.disposed") {
      void this.reloadAfterAuthChange()
      return
    }

    if (event.type === "server.instance.disposed") {
      const props = event.properties as Record<string, unknown> | null
      const dir = typeof props?.directory === "string" ? props.directory : undefined
      if (dir && path.resolve(dir) !== path.resolve(this.getWorkspaceDirectory())) return
      void this.reloadAfterAuthChange()
      return
    }

    // Config was updated without a full dispose (e.g. permission-only save).
    // Fetch and push the updated config so the Settings panel reflects the change.
    if ((event as any).type === "global.config.updated") {
      void this.fetchAndSendConfigUpdated()
      return
    }

    // Forward relevant events to webview
    // Side effects that must happen before the webview message is sent
    if (event.type === "session.created" && !this.currentSession) {
      console.log("event==============info", event.properties.info)
      this.currentSession = event.properties.info
      this.contextSessionID = event.properties.info.id
      this.trackedSessionIds.add(event.properties.info.id)
    }
    if (event.type === "session.updated" && this.currentSession?.id === event.properties.info.id) {
      console.log("[DEBUG] session.updated for currentSession", {
        id: event.properties.info.id,
        title: event.properties.info.title,
        agent: event.properties.info.agent,
      })
      this.currentSession = event.properties.info
      this.contextSessionID = event.properties.info.id
    }

    // Auto-adopt child sessions as soon as the task tool part reveals their ID.
    // This means the child's permission/question events are tracked immediately —
    // before the webview renderer has a chance to call syncSession — eliminating
    // the race where the child blocks on a prompt that the UI never sees.
    if (event.type === "message.part.updated") {
      const part = event.properties.part as {
        type?: string
        tool?: string
        metadata?: { sessionId?: string }
        state?: { metadata?: { sessionId?: string } }
        sessionID?: string
      }
      const childId = childID(part)
      console.log("[DEBUG] message.part.updated", { childId, tool: part.tool, type: part.type, sessionID })
      if (childId && !this.trackedSessionIds.has(childId)) {
        console.log("[TestAgent]  🔗 Auto-adopting child session from task tool", {
          childId,
          parentId: part.sessionID ?? sessionID!,
        })
        parentWithChildren.add(sessionID!)
        childToParent.set(childId, part.sessionID ?? sessionID!)
        void this.handleSyncSession(childId, part.sessionID ?? sessionID!)
      }
    }

    handleNetworkEvent(event.type as string, event.properties as any, this.client, (s) => this.getWorkspaceDirectory(s))

    const msg = mapSSEEventToWebviewMessage(event, sessionID)
    if (!msg) return
    if (msg.type === "partUpdated") {
      this.streams.push({ ...msg, part: this.slimPart(msg.part) })
      return
    }
    this.streams.flush(sessionID)
    this.postMessage(msg)
  }

  /**
   * Read autocomplete settings from VS Code configuration and push to the webview.
   */
  private sendAutocompleteSettings(): void {
    const config = vscode.workspace.getConfiguration("testagent.new.autocomplete")
    this.postMessage({
      type: "autocompleteSettingsLoaded",
      settings: {
        enableAutoTrigger: false,
        enableSmartInlineTaskKeybinding: false,
        enableChatAutocomplete: false,
      },
    })
  }

  /** Wait until the webview has sent "webviewReady". Resolves immediately when already ready. */
  public waitForReady(): Promise<void> {
    return this.isWebviewReady && this.webview ? Promise.resolve() : new Promise((r) => this.readyResolvers.push(r))
  }
  /** Post a message to the webview. Public so toolbar button commands can send messages. */
  public postMessage(message: unknown): void {
    if (!this.webview) {
      const type =
        typeof message === "object" &&
        message !== null &&
        "type" in message &&
        typeof (message as { type?: unknown }).type === "string"
          ? (message as { type: string }).type
          : "<unknown>"
      console.warn("[TestAgent]  ⚠️ postMessage dropped (no webview)", { type })
      return
    }

    void this.webview.postMessage(message).then(undefined, (error) => {
      console.error("[TestAgent]  ❌ postMessage failed", error)
    })
  }

  public async appendReviewComments(comments: unknown[], autoSend = false): Promise<void> {
    this.pendingReviewComments.push({ comments, autoSend })

    if (!this.webview) {
      await vscode.commands.executeCommand(`${KiloProvider.viewType}.focus`)
    }

    this.flushPendingReviewComments()
  }

  private flushPendingReviewComments(): void {
    if (!this.webview || !this.isWebviewReady || this.pendingReviewComments.length === 0) return

    const pending = this.pendingReviewComments
    this.pendingReviewComments = []

    for (const entry of pending) {
      this.postMessage({ type: "appendReviewComments", comments: entry.comments, autoSend: entry.autoSend })
    }
  }

  /**
   * Get the git remote URL for the current workspace using VS Code's built-in Git API.
   * Returns undefined if not in a git repo or no remotes are configured.
   */
  private async getGitRemoteUrl(): Promise<string | undefined> {
    try {
      const extension = vscode.extensions.getExtension("vscode.git")
      if (!extension) return undefined
      const api = extension.isActive ? extension.exports?.getAPI(1) : (await extension.activate())?.getAPI(1)
      if (!api) return undefined
      const repo = api.repositories?.[0]
      if (!repo) return undefined
      const remote = repo.state?.remotes?.find((r: { name: string }) => r.name === "origin")
      return remote?.fetchUrl ?? remote?.pushUrl
    } catch (error) {
      console.warn("[TestAgent]  Failed to get git remote URL:", error)
      return undefined
    }
  }

  /**
   * Gather VS Code editor context to send alongside messages to the CLI backend.
   */
  /**
   * Return the set of relative paths for all open text-editor tabs within the
   * given directory, filtered through .testagentignore. // testagent_change
   */
  private async getOpenTabPaths(dir: string): Promise<Set<string>> {
    const controller = await this.getIgnoreController(dir)
    const result = new Set<string>()
    for (const group of vscode.window.tabGroups.all) {
      for (const tab of group.tabs) {
        if (tab.input instanceof vscode.TabInputText) {
          const uri = tab.input.uri
          if (uri.scheme === "file") {
            const rel = path.relative(dir, uri.fsPath)
            if (!rel.startsWith("..") && !path.isAbsolute(rel) && controller.validateAccess(uri.fsPath)) {
              result.add(rel.replaceAll("\\", "/"))
            }
          }
        }
      }
    }
    return result
  }

  /**
   * Get or create a FileIgnoreController for the current workspace directory.
   * Reinitializes if the workspace directory has changed.
   */
  private async getIgnoreController(workspaceDir: string): Promise<FileIgnoreController> {
    if (this.ignoreController && this.ignoreControllerDir === workspaceDir) {
      return this.ignoreController
    }
    const controller = new FileIgnoreController(workspaceDir)
    await controller.initialize()
    this.ignoreController = controller
    this.ignoreControllerDir = workspaceDir
    return controller
  }

  private async gatherEditorContext(): Promise<EditorContext> {
    console.log("[TestAgent] 🎯 gatherEditorContext called")
    const workspaceDir = this.getWorkspaceDirectory()
    console.log("[TestAgent] 📁 Workspace directory:", workspaceDir)
    const controller = await this.getIgnoreController(workspaceDir)

    const toRelative = (fsPath: string): string | undefined => {
      if (!workspaceDir) {
        return undefined
      }
      const relative = path.relative(workspaceDir, fsPath)
      if (relative.startsWith("..") || path.isAbsolute(relative)) {
        return undefined
      }
      return relative
    }

    // Visible files (capped to avoid bloating context, filtered through .testagentignore) // testagent_change
    const visibleFiles = vscode.window.visibleTextEditors
      .map((e) => e.document.uri)
      .filter((uri) => uri.scheme === "file")
      .map((uri) => toRelative(uri.fsPath))
      .filter((p): p is string => p !== undefined && controller.validateAccess(path.resolve(workspaceDir, p)))
      .slice(0, 200)
    console.log("[TestAgent] 👀 Visible files:", visibleFiles)

    // Open tabs — use instanceof TabInputText to exclude notebooks, diffs, custom editors
    const openTabs = [...(await this.getOpenTabPaths(workspaceDir))].slice(0, 20)
    console.log("[TestAgent] 📑 Open tabs:", openTabs)

    // Active file (also filtered through .testagentignore) // testagent_change
    const activeEditor = vscode.window.activeTextEditor
    const activeRel =
      activeEditor?.document.uri.scheme === "file" ? toRelative(activeEditor.document.uri.fsPath) : undefined
    const activeFile = activeRel && controller.validateAccess(activeEditor!.document.uri.fsPath) ? activeRel : undefined
    console.log("[TestAgent] ✏️ Active file:", activeFile)

    // Shell
    const shell = vscode.env.shell || undefined
    console.log("[TestAgent] 🐚 Shell:", shell)

    const result = {
      ...(visibleFiles.length > 0 ? { visibleFiles } : {}),
      ...(openTabs.length > 0 ? { openTabs } : {}),
      ...(activeFile ? { activeFile } : {}),
      ...(shell ? { shell } : {}),
    }

    console.log("[TestAgent] 📦 Final EditorContext:", JSON.stringify(result, null, 2))

    return result
  }

  /**
   * Get the workspace directory for a session.
   * Checks session directory overrides first (e.g., worktree paths), then falls back to workspace root.
   */
  private getWorkspaceDirectory(sessionId?: string): string {
    return resolveWorkspaceDirectory({
      sessionID: sessionId,
      sessionDirectories: this.sessionDirectories,
      workspaceDirectory: this.getRootDirectory(),
    })
  }

  private getContextDirectory(): string {
    return resolveContextDirectory({
      currentSessionID: this.currentSession?.id,
      contextSessionID: this.contextSessionID,
      sessionDirectories: this.sessionDirectories,
      workspaceDirectory: this.getRootDirectory(),
    })
  }

  private getRootDirectory(): string {
    const workspaceFolders = vscode.workspace.workspaceFolders
    if (workspaceFolders && workspaceFolders.length > 0) {
      return workspaceFolders[0]!.uri.fsPath
    }
    return process.cwd()
  }

  private trackDirectory(sessionId: string, dir: string) {
    if (path.resolve(dir) === path.resolve(this.getRootDirectory())) {
      this.sessionDirectories.delete(sessionId)
      return
    }
    this.sessionDirectories.set(sessionId, dir)
  }

  private noteFollowup(answers: string[][], sessionID?: string) {
    const dir = this.getWorkspaceDirectory(sessionID)
    this.pendingFollowup = recordFollowup({ answers, dir, now: Date.now() }) ?? null
  }

  private matchesPendingFollowup(session: Session) {
    return matchFollowup({ pending: this.pendingFollowup, dir: session.directory, now: Date.now() })
  }

  private adoptPendingFollowup(session: Session) {
    const now = Date.now()
    const match = this.matchesPendingFollowup(session)
    if (!match) {
      if (
        this.pendingFollowup &&
        !matchFollowup({ pending: this.pendingFollowup, dir: this.pendingFollowup.dir, now })
      ) {
        this.pendingFollowup = null
      }
      return false
    }

    this.pendingFollowup = null
    this.trackDirectory(session.id, session.directory)
    for (const cb of this.followupListeners) cb(session, session.directory)
    this.registerSession(session)
    void this.handleLoadMessages(session.id)
    return true
  }

  private getProjectDirectory(sessionId?: string): string | undefined {
    return resolveProjectDirectory(this.projectDirectory, () => this.getWorkspaceDirectory(sessionId))
  }

  private _getHtmlForWebview(webview: vscode.Webview): string {
    return buildWebviewHtml(webview, {
      scriptUri: webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "dist", "webview.js")),
      styleUri: webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "dist", "webview.css")),
      iconsBaseUri: webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "assets", "icons")),
      title: "TestAgent",
      port: this.connectionService.getServerInfo()?.port,
      cloudMode: isCloudMode(), // testagent_change
      extraStyles: `.container { height: 100%; display: flex; flex-direction: column; height: 100vh; border-right: 1px solid var(--border-weak-base); }`,
    })
  }

  // legacy-migration start -------------------------------------------------------
  // Migration handlers extracted to kilo-provider/handlers/migration.ts

  private get migrationCtx(): MigrationContext {
    const self = this
    return {
      client: this.client,
      extensionContext: this.extensionContext,
      postMessage: (msg) => this.postMessage(msg),
      get cachedLegacyData() {
        return self.cachedLegacyData
      },
      set cachedLegacyData(data) {
        self.cachedLegacyData = data
      },
      get migrationCheckInFlight() {
        return self.migrationCheckInFlight
      },
      set migrationCheckInFlight(val) {
        self.migrationCheckInFlight = val
      },
      refreshSessions: () => this.refreshSessions(),
      disposeGlobal: () => this.disposeGlobal(),
      broadcastComplete: () => this.connectionService.notifyMigrationComplete(),
    }
  }

  // legacy-migration end ---------------------------------------------------------

  private getMarketplace(): MarketplaceService {
    if (this.marketplace) return this.marketplace
    this.marketplace = new MarketplaceService()
    return this.marketplace
  }

  // ── Worktree stats polling (sidebar diff badge) ──────────────────

  private startStatsPolling(): void {
    this.statsPoller?.stop()
    this.statsGitOps?.dispose()
    const git = new GitOps({ log: () => {} })
    this.statsGitOps = git
    this.statsPoller = new GitStatsPoller({
      getWorktrees: () => [],
      getWorkspaceRoot: () => getWorkspaceRoot(),
      localDiff: (dir, base) => localDiffSummary(git, dir, base),
      git,
      onStats: () => {},
      onLocalStats: (stats: LocalStats) => {
        const msg = {
          type: "worktreeStatsLoaded" as const,
          files: stats.files,
          additions: stats.additions,
          deletions: stats.deletions,
        }
        this.cachedStats = msg
        this.postMessage(msg)
      },
      log: () => {},
      hiddenIntervalMs: 60000,
    })
    this.statsPoller.setEnabled(true)
    this.statsPoller.setVisible(true)
  }

  /**
   * Dispose of the provider and clean up subscriptions.
   * Does NOT kill the server — that's the connection service's job.
   */
  dispose(): void {
    KiloProvider.instances.delete(this) // testagent_change
    this.unsubscribeRemote?.()
    this.focusSession()
    this.statsPoller?.stop()
    this.statsGitOps?.dispose()
    this.unsubscribeEvent?.()
    this.unsubscribeState?.()
    this.unsubscribeNotificationDismiss?.()
    this.unsubscribeLanguageChange?.()
    this.unsubscribeProfileChange?.()
    this.unsubscribeFavoritesChange?.()
    this.unsubscribeMigrationComplete?.()
    this.unsubscribeClearPendingPrompts?.()
    this.unsubscribeAgentsChange?.() // testagent_change
    this.unsubscribeDirectoryProvider?.()
    this.viewStateDisposable?.dispose()
    this.visibilityDisposable?.dispose()
    this.webviewMessageDisposable?.dispose()
    this.streams.dispose()
    this.sdtRunners.clear()
    this.isWebviewReady = false
    this.promptRecoveryQueued = false
    clearNetworkWaits(this.trackedSessionIds)
    this.trackedSessionIds.clear()
    // syncedChildSessions, parentWithChildren, childToParent are module-level
    // (shared across KiloProvider instances) — not cleared here to avoid
    // breaking other instances that still reference them.
    this.sessionDirectories.clear()
    this.sessionStatusMap.clear()
    this.ignoreController?.dispose()
    this.chatAutocomplete?.dispose()
    this.marketplace?.dispose()
  }

  private async resolveShell(name: string): Promise<string | null> {
    if (process.platform === "win32" && name === "bash") {
      const candidates = [
        "C:/Program Files/Git/bin/bash.exe",
        "C:/Program Files (x86)/Git/bin/bash.exe",
        "C:/Program Files/Git/usr/bin/bash.exe",
      ]
      for (const f of candidates) {
        if (fs.existsSync(f)) return f
      }
      try {
        const { stdout } = await exec("where", ["bash"])
        return (stdout.trim().split("\n")[0] || null)?.replace(/\\/g, "/") ?? null
      } catch {}
      return null
    }
    const which = process.platform === "win32" ? "where" : "which"
    try {
      const { stdout } = await exec(which, [name])
      return (stdout.trim().split("\n")[0] || null)?.replace(/\\/g, "/") ?? null
    } catch {}
    return null
  }

  private async checkGitInstalled(): Promise<boolean> {
    try {
      await exec("git", ["--version"])
      return true
    } catch {
      return false
    }
  }

  // testagent_change start - detect available terminals on the current system
  private async getAvailableTerminals(): Promise<Array<{ name: string; path: string; description?: string }>> {
    const result: Array<{ name: string; path: string; description?: string }> = []
    const platform = process.platform

    if (platform === "win32") {
      // testagent_change start - ps-bash downloaded from the settings UI (POSIX-compatible shell)
      if (isInstalled()) {
        const psBash = psBashPath()
        result.push({ name: "ps-bash", path: psBash.replace(/\\/g, "/"), description: "POSIX 兼容 shell（手动下载）" })
      }
      // testagent_change end

      // PowerShell
      const psPaths = [
        "C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe",
        "C:/Windows/System32/powershell.exe",
      ]
      for (const p of psPaths) {
        if (fs.existsSync(p)) {
          result.push({ name: "PowerShell", path: p, description: "Windows PowerShell" })
          break
        }
      }

      // PowerShell 7+
      const ps7Paths = ["C:/Program Files/PowerShell/7/pwsh.exe", "C:/Program Files (x86)/PowerShell/7/pwsh.exe"]
      for (const p of ps7Paths) {
        if (fs.existsSync(p)) {
          result.push({ name: "PowerShell 7", path: p, description: "PowerShell Core 7+" })
          break
        }
      }

      // // CMD
      // const cmdPath = "C:/Windows/System32/cmd.exe"
      // if (fs.existsSync(cmdPath)) {
      //   result.push({ name: "CMD", path: cmdPath, description: "Windows Command Prompt" })
      // }

      // Git Bash
      const gitBashPaths = [
        "C:/Program Files/Git/bin/bash.exe",
        "C:/Program Files (x86)/Git/bin/bash.exe",
        "C:/Program Files/Git/usr/bin/bash.exe",
      ]
      for (const p of gitBashPaths) {
        if (fs.existsSync(p)) {
          result.push({ name: "Git Bash", path: p, description: "Git for Windows Bash" })
          break
        }
      }
    } else {
      // macOS / Linux — read available shells from /etc/shells
      try {
        const content = fs.readFileSync("/etc/shells", "utf-8")
        const shells = content
          .split("\n")
          .map((line) => line.trim())
          .filter((line) => line && !line.startsWith("#"))
        for (const shellPath of shells) {
          if (fs.existsSync(shellPath)) {
            const name = shellPath.split("/").pop() || shellPath
            result.push({ name, path: shellPath, description: `System shell (${shellPath})` })
          }
        }
      } catch {
        // Fallback: common shells
        const common = ["/bin/bash", "/bin/zsh", "/bin/sh", "/bin/tcsh", "/bin/ksh"]
        for (const shellPath of common) {
          if (fs.existsSync(shellPath)) {
            const name = shellPath.split("/").pop() || shellPath
            result.push({ name, path: shellPath })
          }
        }
      }

      // macOS terminal apps
      if (platform === "darwin") {
        const terminalApps = [
          { name: "Terminal.app", path: "/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal" },
          { name: "iTerm2", path: "/Applications/iTerm.app/Contents/MacOS/iTerm2" },
        ]
        for (const app of terminalApps) {
          if (fs.existsSync(app.path)) {
            result.push({ ...app, description: "macOS terminal emulator" })
          }
        }
      }
    }

    return result
  }
  // testagent_change end
}
