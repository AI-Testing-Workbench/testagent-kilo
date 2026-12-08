import * as vscode from "vscode"
import { ServerManager } from "./server-manager"
import { NodeServerManager } from "./node-server-manager"
import { isTestagentBun } from "./runtime"
import { createKiloClient, type KiloClient, type Event } from "@kilocode/sdk/v2/client"
import { SdkSSEAdapter } from "./sdk-sse-adapter"
import type { ServerConfig } from "./types"
import { resolveEventSessionId as resolveEventSessionIdPure } from "./connection-utils"
import { handleClearRemoteEnvVars, handleEnsureRemoteEnvVars } from "../../kilo-provider/handlers/env-vars" // testagent_change

export type ConnectionState = "connecting" | "connected" | "disconnected" | "error"
type SSEEventListener = (event: Event) => void
type StateListener = (state: ConnectionState) => void
type SSEEventFilter = (event: Event) => boolean
type NotificationDismissListener = (notificationId: string) => void
type LanguageChangeListener = (locale: string) => void
type ProfileChangeListener = (data: unknown) => void
type MigrationCompleteListener = () => void
type FavoritesChangeListener = (favorites: Array<{ providerID: string; modelID: string }>) => void
type ClearPendingPromptsListener = () => void
type AgentsChangeListener = () => void // testagent_change
// testagent_change - fired after /mcp/reload rebuilds MCP state from the config file
type McpReloadListener = () => void
type DirectoryProvider = () => string[]

// Poll /global/health at the same interval as packages/app/src/context/server.tsx.
// This provides a second detection channel for server death independent of the SSE heartbeat.
const HEALTH_POLL_INTERVAL_MS = 20_000

// How many consecutive health-check failures before forcing an SSE reconnect.
// This guards against spurious reconnects when the extension host event loop
// is temporarily blocked (e.g. by other extensions or CPU-heavy work).
// The threshold is low (3) so real server deaths are still caught within ~30s.
const HEALTH_CHECK_FAIL_THRESHOLD = 3

/**
 * Reject all pending network-offline waits for a given directory.
 * The network namespace is not yet in the SDK KiloClient type (pending SDK regeneration),
 * so we access it via a type assertion.
 */
async function drainNetworkWaits(client: KiloClient, dir: string) {
  const net = (client as any).network as
    | {
        list: (p: { directory: string }) => Promise<{ data?: { id: string }[]; error?: unknown }>
        reject: (p: { requestID: string; directory: string }) => Promise<{ error?: unknown }>
      }
    | undefined
  if (!net) return
  const { data: waits, error: err } = await net.list({ directory: dir })
  if (err) throw new Error(`Failed to list network waits for ${dir}: ${String(err)}`)
  if (!waits) return
  for (const w of waits) {
    const { error } = await net.reject({ requestID: w.id, directory: dir })
    if (error) throw new Error(`Failed to reject network wait ${w.id}: ${String(error)}`)
  }
}

/**
 * Shared connection service that owns the single ServerManager, KiloClient (SDK), and SdkSSEAdapter.
 * Multiple KiloProvider instances subscribe to it for SSE events and state changes.
 */
export class KiloConnectionService {
  private serverManager: ServerManager | NodeServerManager // testagent_change - remove readonly for runtime switching
  private client: KiloClient | null = null
  private sseClient: SdkSSEAdapter | null = null
  private info: { port: number } | null = null
  private config: ServerConfig | null = null
  private state: ConnectionState = "disconnected"
  private connectPromise: Promise<void> | null = null
  private healthPollTimer: ReturnType<typeof setInterval> | null = null
  private remoteService: import("../RemoteStatusService").RemoteStatusService | null = null
  // testagent_change start - track health check failures on the instance so SSE
  // reconnect can reset them (the original closure-local counter could only be
  // reset from within the poll callback, causing false-positive "forcing SSE
  // reconnect" after the SSE had already self-healed).
  private healthFailures = 0
  // testagent_change end

  private readonly eventListeners: Set<SSEEventListener> = new Set()
  private readonly stateListeners: Set<StateListener> = new Set()
  private readonly notificationDismissListeners: Set<NotificationDismissListener> = new Set()
  private readonly languageChangeListeners: Set<LanguageChangeListener> = new Set()
  private readonly profileChangeListeners: Set<ProfileChangeListener> = new Set()
  private readonly migrationCompleteListeners: Set<MigrationCompleteListener> = new Set()
  private readonly favoritesChangeListeners: Set<FavoritesChangeListener> = new Set()
  private readonly clearPendingPromptsListeners: Set<ClearPendingPromptsListener> = new Set()
  private readonly agentsChangeListeners: Set<AgentsChangeListener> = new Set() // testagent_change
  private readonly mcpReloadListeners: Set<McpReloadListener> = new Set() // testagent_change
  private readonly directoryProviders: Set<DirectoryProvider> = new Set()
  // testagent_change start - track current session ID for aborting retry on auto-compaction
  private getCurrentSessionId: (() => string | undefined) | null = null
  private autoCompactionListeners: Set<() => void> = new Set()

  setCurrentSessionIdGetter(getter: () => string | undefined) {
    this.getCurrentSessionId = getter
  }

  onAutoCompaction(listener: () => void) {
    this.autoCompactionListeners.add(listener)
    return () => this.autoCompactionListeners.delete(listener)
  }
  // testagent_change end

  /**
   * Shared mapping used to resolve session scope for events that don't reliably include a sessionID.
   * Used primarily for message.part.updated where only messageID may be present.
   */
  private readonly messageSessionIdsByMessageId: Map<string, string> = new Map()

  // testagent_change start - CLI crash self-heal state
  /** Workspace dir passed to the last connect(), reused when respawning after a crash. */
  private workspaceDir: string | null = null
  /** Timestamps of recent unexpected server deaths, used to stop respawning crash loops. */
  private crashTimes: number[] = []
  /** Consecutive SSE errors while disconnected; triggers a health-probed revive as fallback. */
  private sseFailures = 0
  // testagent_change end

  /** Provider key → single focused session ID. */
  private readonly focused: Map<string, string> = new Map()
  /** Provider key → all open (background) session IDs. */
  private readonly opened: Map<string, string[]> = new Map()
  private debounceTimer: ReturnType<typeof setTimeout> | null = null
  private unsubRemote: (() => void) | null = null

  constructor(context: vscode.ExtensionContext) {
    // testagent_change start - support runtime switching
    const savedRuntime = context.globalState.get<"bun" | "nodejs">("testagent.runtime")
    const currentRuntime = savedRuntime || (isTestagentBun() ? "bun" : "nodejs")
    this.serverManager =
      currentRuntime === "bun"
        ? new ServerManager(context, () => this.enableAutoCompaction())
        : new NodeServerManager(context, () => this.enableAutoCompaction(), () => void this.handleServerCrash())
    // testagent_change end

    // testagent_change start - sync user ID to CLI whenever auth session changes
    // if (isTestagentBun()) {
    context.subscriptions.push(
      vscode.authentication.onDidChangeSessions(async (e) => {
        if (e.provider.id === "tscode-oauth") {
          await this.syncUserId()
        }
      }),
    )
    // }
    // testagent_change end

    // testagent_change start - 设置页「通知」菜单「招乎回答」开关：运行时热切换运行中的 serve
    context.subscriptions.push(
      vscode.workspace.onDidChangeConfiguration(async (e) => {
        if (!e.affectsConfiguration("testagent.new.notifications.zhAnswer")) return
        const enabled = vscode.workspace
          .getConfiguration("testagent.new.notifications")
          .get<boolean>("zhAnswer", false)
        console.log(`[TestAgent] 招乎回答设置变更: ${enabled}`)
        try {
          await this.serverManager.setZhAnswerEnabled(enabled)
        } catch (err) {
          console.error("[TestAgent] 切换招乎回答失败:", err)
        }
      }),
    )
    // testagent_change end
  }

  /**
   * Lazily start server + SSE. Multiple callers share the same promise.
   */
  async connect(workspaceDir: string): Promise<void> {
    if (this.connectPromise) {
      return this.connectPromise
    }
    if (this.state === "connected") {
      return
    }

    // Mark as connecting early so concurrent callers won't start another connection attempt.
    this.setState("connecting")

    this.connectPromise = this.doConnect(workspaceDir)
    try {
      await this.connectPromise
    } catch (error) {
      // If doConnect() fails before SSE can emit a state transition, avoid leaving consumers stuck in "connecting".
      this.setState("error")
      throw error
    } finally {
      this.connectPromise = null
    }
  }

  /**
   * Get the shared SDK client. Throws if not connected.
   */
  getClient(): KiloClient {
    if (!this.client) {
      throw new Error("Not connected — call connect() first")
    }
    return this.client
  }

  /**
   * Get the shared SDK client, auto-connecting if not yet started.
   * Accepts an optional directory to use as the workspace root; falls back
   * to the first VS Code workspace folder. Throws if neither is available
   * or if the connection fails.
   */
  async getClientAsync(dir?: string): Promise<KiloClient> {
    if (this.client) return this.client
    const root = dir ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
    if (!root) throw new Error("No workspace folder open")
    await this.connect(root)
    return this.client!
  }

  /**
   * Get server info (port). Returns null if not connected.
   */
  getServerInfo(): { port: number } | null {
    return this.info
  }

  /**
   * Get server config (baseUrl + password). Returns null if not connected.
   * Used by TelemetryProxy to POST events to the CLI server.
   */
  getServerConfig(): ServerConfig | null {
    return this.config
  }

  /**
   * Set the remote status service. When remote is disabled, flushViewed()
   * is a no-op. When remote becomes enabled (startup refresh, user toggle,
   * or SSE event), the accumulated focused/opened state is automatically
   * flushed so the server is never left unaware of already-open sessions.
   */
  setRemoteService(service: import("../RemoteStatusService").RemoteStatusService | null): void {
    this.unsubRemote?.()
    this.unsubRemote = null
    this.remoteService = service
    if (service) {
      this.unsubRemote = service.onChange((state) => {
        if (state.enabled) this.flushViewed()
      })
    }
  }

  private isRemoteEnabled(): boolean {
    return this.remoteService?.getState().enabled ?? false
  }

  /**
   * Current connection state.
   */
  getConnectionState(): ConnectionState {
    return this.state
  }

  /**
   * Subscribe to SSE events. Returns unsubscribe function.
   */
  onEvent(listener: SSEEventListener): () => void {
    this.eventListeners.add(listener)
    return () => {
      this.eventListeners.delete(listener)
    }
  }

  /**
   * Subscribe to SSE events with a filter. The filter runs for every incoming SSE event.
   */
  onEventFiltered(filter: SSEEventFilter, listener: SSEEventListener): () => void {
    const wrapped: SSEEventListener = (event) => {
      if (!filter(event)) {
        return
      }
      listener(event)
    }
    return this.onEvent(wrapped)
  }

  /**
   * Record a messageID -> sessionID mapping, typically from message.updated or from HTTP message history.
   */
  recordMessageSessionId(messageId: string, sessionId: string): void {
    if (!messageId || !sessionId) {
      return
    }
    this.messageSessionIdsByMessageId.set(messageId, sessionId)
  }

  /**
   * Remove all messageID → sessionID entries for a given session.
   * Called when a session is deleted or otherwise pruned so the map
   * does not grow unbounded over the extension lifetime.
   */
  pruneSession(sessionId: string): void {
    for (const [mid, sid] of this.messageSessionIdsByMessageId) {
      if (sid === sessionId) this.messageSessionIdsByMessageId.delete(mid)
    }
  }

  /**
   * Best-effort sessionID extraction for an SSE event.
   * Returns undefined for global events.
   */
  resolveEventSessionId(event: Event): string | undefined {
    return resolveEventSessionIdPure(
      event,
      (messageId) => this.messageSessionIdsByMessageId.get(messageId),
      (messageId, sessionId) => this.recordMessageSessionId(messageId, sessionId),
    )
  }

  /**
   * Subscribe to notification dismiss events broadcast from any KiloProvider. Returns unsubscribe function.
   */
  onNotificationDismissed(listener: NotificationDismissListener): () => void {
    this.notificationDismissListeners.add(listener)
    return () => {
      this.notificationDismissListeners.delete(listener)
    }
  }

  /**
   * Broadcast a notification dismiss event to all subscribed KiloProvider instances.
   */
  notifyNotificationDismissed(notificationId: string): void {
    for (const listener of this.notificationDismissListeners) {
      listener(notificationId)
    }
  }

  /**
   * Subscribe to language change events broadcast from any KiloProvider. Returns unsubscribe function.
   */
  onLanguageChanged(listener: LanguageChangeListener): () => void {
    this.languageChangeListeners.add(listener)
    return () => {
      this.languageChangeListeners.delete(listener)
    }
  }

  /**
   * Broadcast a language change event to all subscribed KiloProvider instances.
   */
  notifyLanguageChanged(locale: string): void {
    for (const listener of this.languageChangeListeners) {
      listener(locale)
    }
  }

  /**
   * Subscribe to profile change events broadcast from any KiloProvider. Returns unsubscribe function.
   */
  onProfileChanged(listener: ProfileChangeListener): () => void {
    this.profileChangeListeners.add(listener)
    return () => {
      this.profileChangeListeners.delete(listener)
    }
  }

  /**
   * Broadcast a profile change event to all subscribed KiloProvider instances.
   */
  notifyProfileChanged(data: unknown): void {
    for (const listener of this.profileChangeListeners) {
      listener(data)
    }
  }

  /**
   * Subscribe to migration-complete events broadcast from any KiloProvider. Returns unsubscribe function.
   */
  onMigrationComplete(listener: MigrationCompleteListener): () => void {
    this.migrationCompleteListeners.add(listener)
    return () => {
      this.migrationCompleteListeners.delete(listener)
    }
  }

  /**
   * Broadcast a migration-complete event to all subscribed KiloProvider instances.
   */
  notifyMigrationComplete(): void {
    for (const listener of this.migrationCompleteListeners) {
      listener()
    }
  }

  /**
   * Subscribe to favorites change events broadcast from any KiloProvider. Returns unsubscribe function.
   */
  onFavoritesChanged(listener: FavoritesChangeListener): () => void {
    this.favoritesChangeListeners.add(listener)
    return () => {
      this.favoritesChangeListeners.delete(listener)
    }
  }

  /**
   * Broadcast a favorites change event to all subscribed KiloProvider instances.
   */
  notifyFavoritesChanged(favorites: Array<{ providerID: string; modelID: string }>): void {
    for (const listener of this.favoritesChangeListeners) {
      listener(favorites)
    }
  }

  /**
   * Subscribe to clear-pending-prompts broadcast. Returns unsubscribe function.
   * Fired after a config save drains all pending permissions/questions so each
   * webview can clear stale prompt UI.
   */
  onClearPendingPrompts(listener: ClearPendingPromptsListener): () => void {
    this.clearPendingPromptsListeners.add(listener)
    return () => {
      this.clearPendingPromptsListeners.delete(listener)
    }
  }

  /**
   * Subscribe to agents change events broadcast from any KiloProvider. Returns unsubscribe function.
   * testagent_change
   */
  onAgentsChanged(listener: AgentsChangeListener): () => void {
    this.agentsChangeListeners.add(listener)
    return () => {
      this.agentsChangeListeners.delete(listener)
    }
  }

  /**
   * Broadcast an agents change event to all subscribed KiloProvider instances.
   * testagent_change
   */
  notifyAgentsChanged(): void {
    for (const listener of this.agentsChangeListeners) {
      listener()
    }
  }

  /**
   * Subscribe to MCP reload events. Returns unsubscribe function.
   * testagent_change - `/mcp/reload` rebuilds MCP state from the config file alone, so servers
   * that were registered at runtime (such as the VS Code browser tools bridge) are dropped.
   * Subscribers that own such a server use this to register it again.
   */
  onMcpReloaded(listener: McpReloadListener): () => void {
    this.mcpReloadListeners.add(listener)
    return () => {
      this.mcpReloadListeners.delete(listener)
    }
  }

  /**
   * Broadcast that the backend reloaded its MCP servers from config.
   * testagent_change
   */
  notifyMcpReloaded(): void {
    for (const listener of this.mcpReloadListeners) {
      listener()
    }
  }

  /**
   * Register a callback that returns workspace directories tracked by a
   * KiloProvider (root + worktree dirs). Used by drainPendingPrompts() to
   * cover all active Instance directories across every provider.
   */
  registerDirectoryProvider(provider: DirectoryProvider): () => void {
    this.directoryProviders.add(provider)
    return () => {
      this.directoryProviders.delete(provider)
    }
  }

  /**
   * Reject all pending permission requests and questions across every
   * directory known to any KiloProvider **and** every project the CLI
   * backend has ever opened. The project list covers worktree sessions
   * whose provider was disposed (panel/sidebar closed) while the CLI
   * backend kept running.
   *
   * Must be called before operations that trigger Instance.disposeAll()
   * (e.g. config save) to prevent orphaned Promises from freezing
   * sessions.
   *
   * Throws if any list/reject call fails so callers can abort the
   * destructive operation.
   */
  async drainPendingPrompts(): Promise<void> {
    if (!this.client) return

    // Collect directories from all mounted providers (root + worktree dirs).
    const dirs = new Set<string>()
    for (const provider of this.directoryProviders) {
      for (const dir of provider()) {
        dirs.add(dir)
      }
    }

    // Also include every project directory the CLI backend knows about.
    // This covers worktree sessions whose KiloProvider was already disposed.
    const { data: projects, error: projectsErr } = await this.client.project.list()
    if (projectsErr) throw new Error(`Failed to list projects: ${String(projectsErr)}`)
    if (projects) {
      for (const p of projects) {
        dirs.add(p.worktree)
      }
    }

    for (const dir of dirs) {
      const { data: perms, error: permsErr } = await this.client.permission.list({ directory: dir })
      if (permsErr) throw new Error(`Failed to list permissions for ${dir}: ${String(permsErr)}`)
      if (perms) {
        for (const perm of perms) {
          const { error } = await this.client.permission.reply({ requestID: perm.id, reply: "reject", directory: dir })
          if (error) throw new Error(`Failed to reject permission ${perm.id}: ${String(error)}`)
        }
      }
      const { data: qs, error: qsErr } = await this.client.question.list({ directory: dir })
      if (qsErr) throw new Error(`Failed to list questions for ${dir}: ${String(qsErr)}`)
      if (qs) {
        for (const q of qs) {
          const { error } = await this.client.question.reject({ requestID: q.id, directory: dir })
          if (error) throw new Error(`Failed to reject question ${q.id}: ${String(error)}`)
        }
      }
      // testagent_change - these APIs only exist on the Kilo/testagent backend
      if (isTestagentBun()) {
        await drainSuggestions(this.client, dir)
        await drainNetworkWaits(this.client, dir)
      }
    }
    for (const listener of this.clearPendingPromptsListeners) {
      listener()
    }
  }

  /**
   * Subscribe to connection state changes. Returns unsubscribe function.
   */
  onStateChange(listener: StateListener): () => void {
    this.stateListeners.add(listener)
    return () => {
      this.stateListeners.delete(listener)
    }
  }

  /**
   * Register the session a provider is actively viewing (focused).
   * After any change the aggregated set is sent to the server (debounced).
   */
  registerFocused(key: string, sessionID: string): void {
    if (this.focused.get(key) === sessionID) return
    this.focused.set(key, sessionID)
    this.flushViewed()
  }

  /**
   * Unregister a provider's focused session (e.g. on dispose, hidden, or clearSession).
   */
  unregisterFocused(key: string): void {
    if (!this.focused.has(key)) return
    this.focused.delete(key)
    this.flushViewed()
  }

  /**
   * Register the open (background tab) session IDs for a provider.
   * Sessions that appear in both focused and open are reported as focused only.
   */
  registerOpen(key: string, ids: string[]): void {
    const prev = this.opened.get(key)
    if (prev && prev.length === ids.length && prev.every((v, i) => v === ids[i])) return
    this.opened.set(key, ids)
    this.flushViewed()
  }

  /** Debounced: send the aggregated focused + open session IDs to the server. */
  flushViewed(): void {
    if (!this.isRemoteEnabled()) return
    if (this.debounceTimer) clearTimeout(this.debounceTimer)
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null
      const focus = new Set(this.focused.values())
      const open = new Set<string>()
      for (const ids of this.opened.values()) {
        for (const id of ids) {
          if (!focus.has(id)) open.add(id)
        }
      }
      this.client?.session
        .viewed({ focused: [...focus], open: [...open] })
        .catch((err) => console.warn("[TestAgent New] ConnectionService: viewed flush failed:", err))
    }, 150)
  }

  /**
   * Clean up everything: kill server, close SSE, clear listeners.
   */
  async restart(workspaceDir: string, logLevel?: string): Promise<void> {
    this.stopHealthPoll()
    this.sseClient?.dispose()
    this.serverManager.dispose()
    this.sseClient = null
    this.client = null
    this.config = null
    this.info = null
    this.connectPromise = null
    this.setState("connecting")
    this.serverManager.setLogLevel(logLevel)
    await this.connect(workspaceDir)
  }

  // testagent_change start - self-heal after the CLI server process dies unexpectedly (e.g. OOM)
  /**
   * Called by the server manager when the spawned CLI process exits without a
   * prior dispose(). Without this the extension host keeps reconnecting SSE to
   * the dead port forever and every webview silently goes blank. Respawns the
   * server and reconnects; gives up on a crash loop (3 deaths in 5 minutes).
   */
  private async handleServerCrash(): Promise<void> {
    const now = Date.now()
    this.crashTimes = this.crashTimes.filter((ts) => now - ts < 5 * 60 * 1000)
    this.crashTimes.push(now)
    if (this.crashTimes.length > 3) {
      console.error("[TestAgent] ConnectionService: 💥 CLI server crashed repeatedly, giving up auto-recovery")
      this.setState("error")
      return
    }
    console.warn(`[TestAgent] ConnectionService: ♻️ CLI server crashed, respawning (attempt ${this.crashTimes.length}/3)`)
    this.setState("connecting")
    this.stopHealthPoll()
    this.sseClient?.dispose()
    this.sseClient = null
    this.client = null
    this.info = null
    this.config = null
    this.connectPromise = null
    const dir = this.workspaceDir ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
    if (!dir) {
      console.error("[TestAgent] ConnectionService: ❌ No workspace dir available to respawn CLI server")
      this.setState("error")
      return
    }
    try {
      await this.connect(dir)
      this.crashTimes = []
      console.log("[TestAgent] ConnectionService: ✅ CLI server respawned after crash")
    } catch (err) {
      console.error("[TestAgent] ConnectionService: ❌ CLI server respawn failed:", err)
      this.setState("error")
    }
  }

  /**
   * Fallback path: SSE keeps failing but no exit event fired (detached daemon
   * death, missed spawn event). Probe health; if the server is unreachable,
   * dispose the cached instance and respawn through the crash handler.
   */
  private async tryReviveServer(): Promise<void> {
    this.sseFailures = 0
    const cfg = this.config
    if (!cfg) return
    const alive = await this.checkHealth(cfg.baseUrl, cfg.password)
    if (alive) return
    console.error("[TestAgent] ConnectionService: 🪦 Server unreachable after repeated SSE errors, forcing respawn")
    this.serverManager.dispose()
    await this.handleServerCrash()
  }
  // testagent_change end

  // testagent_change start - switch runtime
  /**
   * Switch between Bun and Node.js runtime and restart the server.
   * Only available when both runtimes are bundled in the extension.
   */
  async switchRuntime(context: vscode.ExtensionContext, runtime: "bun" | "nodejs"): Promise<void> {
    console.log(`[TestAgent] Switching runtime to: ${runtime}`)

    // Save the runtime preference
    await context.globalState.update("testagent.runtime", runtime)

    // Dispose current server
    this.stopHealthPoll()
    this.sseClient?.dispose()
    this.serverManager.dispose()
    this.sseClient = null
    this.client = null
    this.config = null
    this.info = null
    this.connectPromise = null

    // Create new server manager based on runtime
    this.serverManager =
      runtime === "bun"
        ? new ServerManager(context, () => this.enableAutoCompaction())
        : new NodeServerManager(context, () => this.enableAutoCompaction(), () => void this.handleServerCrash())

    // Reconnect - use workspace dir if available, otherwise use temp dir
    const workspaceDir = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? require("os").tmpdir()
    this.setState("connecting")
    await this.connect(workspaceDir)
  }

  /**
   * Get current runtime type.
   */
  getCurrentRuntime(context: vscode.ExtensionContext): "bun" | "nodejs" {
    const saved = context.globalState.get<"bun" | "nodejs">("testagent.runtime")
    return saved || (isTestagentBun() ? "bun" : "nodejs")
  }
  // testagent_change end

  // testagent_change start - enable auto compaction on user confirmation
  private async enableAutoCompaction(): Promise<void> {
    if (!this.client) return
    try {
      // 通知监听器（KiloProvider），走统一 abort 流程（cancelRetry + handleAbort）
       this.autoCompactionListeners.forEach((fn) => fn())

      // 清理后端实例缓存，停止正在进行的 retry
      const workspaceFolders = vscode.workspace.workspaceFolders
      const dir = workspaceFolders?.[0]?.uri.fsPath
      if (dir) {
        await this.client.instance.dispose({ directory: dir })
        console.log("[TestAgent] 后端实例已清理")
      }

      // 最后更新配置，下次请求时新实例会加载新配置
      await this.client.global.config.update({ config: { compaction: { auto: true } } })
      console.log("[TestAgent] 自动压缩已开启")
    } catch (err) {
      console.error("[TestAgent] 开启自动压缩失败:", err)
    }
  }
  // testagent_change end

  dispose(): void {
    this.stopHealthPoll()
    this.sseClient?.dispose()
    this.serverManager.dispose()
    this.eventListeners.clear()
    this.stateListeners.clear()
    this.notificationDismissListeners.clear()
    this.profileChangeListeners.clear()
    this.migrationCompleteListeners.clear()
    this.favoritesChangeListeners.clear()
    this.clearPendingPromptsListeners.clear()
    this.mcpReloadListeners.clear()
    this.directoryProviders.clear()
    this.messageSessionIdsByMessageId.clear()
    this.focused.clear()
    this.opened.clear()
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
    this.unsubRemote?.()
    this.unsubRemote = null
    this.client = null
    this.sseClient = null
    this.config = null
    this.info = null
    this.state = "disconnected"
  }

  private setState(state: ConnectionState): void {
    this.state = state
    for (const listener of this.stateListeners) {
      listener(state)
    }
  }

  /**
   * Start polling GET /global/health every 10 seconds.
   * Ported from packages/app/src/context/server.tsx (HEALTH_POLL_INTERVAL_MS).
   * Provides a second detection channel for server death independent of the SSE heartbeat.
   * If the health check fails while we believe we are connected, the SSE client is
   * disconnected so its reconnect loop kicks in immediately.
   */
  // testagent_change start - reset health failure counter from outside the
  // poll callback (called by SSE onStateChange when the stream reconnects).
  // Without this, the counter accumulates across an SSE self-heal and triggers
  // a spurious "forcing SSE reconnect" right after the SSE already recovered.
  private resetHealthFailures(): void {
    this.healthFailures = 0
  }
  // testagent_change end

  private startHealthPoll(baseUrl: string, password: string): void {
    this.stopHealthPoll()
    this.healthFailures = 0

    this.healthPollTimer = setInterval(async () => {
      if (this.state !== "connected") {
        this.healthFailures = 0
        return
      }
      const healthy = await this.checkHealth(baseUrl, password)
      if (!healthy && this.state === "connected") {
        this.healthFailures++
        if (this.healthFailures >= HEALTH_CHECK_FAIL_THRESHOLD) {
          console.warn(
            `[TestAgent] ConnectionService: ❤️‍🩹 Health check failed ${this.healthFailures} times — forcing SSE reconnect`,
          )
          // Reset so we don't immediately re-trigger on the next tick while
          // the SSE reconnect is in flight.
          this.healthFailures = 0
          this.sseClient?.reconnect()
        } else {
          console.warn(
            `[TestAgent] ConnectionService: ❤️‍🩹 Health check failed (${this.healthFailures}/${HEALTH_CHECK_FAIL_THRESHOLD})`,
          )
        }
      } else {
        this.healthFailures = 0
      }
    }, HEALTH_POLL_INTERVAL_MS)

    // Don't keep the extension host alive just for the health poll
    this.healthPollTimer.unref?.()
  }

  private stopHealthPoll(): void {
    if (this.healthPollTimer) {
      clearInterval(this.healthPollTimer)
      this.healthPollTimer = null
    }
  }

  private async checkHealth(baseUrl: string, password: string): Promise<boolean> {
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 3000)
      const res = await fetch(`${baseUrl}/global/health`, {
        headers: { Authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}` },
        signal: controller.signal,
      })
      clearTimeout(timer)
      return res.ok
    } catch {
      return false
    }
  }

  private async doConnect(workspaceDir: string): Promise<void> {
    this.workspaceDir = workspaceDir // testagent_change - remember for crash respawn
    // If we reconnect, ensure the previous SSE connection is cleaned up first.
    this.stopHealthPoll()
    this.sseClient?.dispose()

    const server = await this.serverManager.getServer()
    this.info = { port: server.port }

    const config: ServerConfig = {
      baseUrl: `http://127.0.0.1:${server.port}`,
      password: server.password,
    }

    this.config = config

    // Create SDK client with Basic Auth header
    const authHeader = `Basic ${Buffer.from(`opencode:${server.password}`).toString("base64")}`
    this.client = createKiloClient({
      baseUrl: config.baseUrl,
      headers: {
        Authorization: authHeader,
      },
    })

    this.sseClient = new SdkSSEAdapter(this.client)

    // Wait until SSE actually reaches a terminal state before resolving connect().
    let resolveConnected: (() => void) | null = null
    let rejectConnected: ((error: Error) => void) | null = null
    const connectedPromise = new Promise<void>((resolve, reject) => {
      resolveConnected = resolve
      rejectConnected = reject
    })

    let didConnect = false

    // Wire SSE events → broadcast to all registered listeners
    this.sseClient.onEvent((event) => {
      for (const listener of this.eventListeners) {
        listener(event)
      }
    })

    this.sseClient.onError((error) => {
      this.setState("error")
      rejectConnected?.(error)
      resolveConnected = null
      rejectConnected = null
      // testagent_change start - fallback when the server dies without an exit
      // event (e.g. detached daemon): repeated SSE failures against a dead
      // port would otherwise loop forever and every webview goes blank.
      this.sseFailures++
      if (this.sseFailures >= 8) void this.tryReviveServer()
      // testagent_change end
    })

    // Wire SSE state → broadcast to all registered state listeners
    this.sseClient.onStateChange((sseState) => {
      this.setState(sseState)

      if (sseState === "connected") {
        didConnect = true
        this.sseFailures = 0 // testagent_change
        // testagent_change start - SSE just (re)connected, so any health
        // failures accumulated while the stream was down are now stale.
        // Without this the health poll keeps its counter and forces
        // another SSE reconnect shortly after a successful self-heal.
        this.resetHealthFailures()
        // testagent_change end
        resolveConnected?.()
        resolveConnected = null
        rejectConnected = null
        return
      }

      if (!didConnect && sseState === "disconnected") {
        rejectConnected?.(new Error(`SSE connection ended in state: ${sseState}`))
        resolveConnected = null
        rejectConnected = null
      }
    })

    this.sseClient.connect()

    await connectedPromise

    // Start the independent health poll once we are confirmed connected.
    this.startHealthPoll(config.baseUrl, config.password)

    // testagent_change start - push current user ID to CLI after connection
    // if (isTestagentBun()) {
    await this.syncUserId()
    // }
    // testagent_change end
  }

  // testagent_change start - sync VS Code auth session user ID to CLI server
  private async syncUserId(): Promise<void> {
    if (!this.config) return
    try {
      const session = await vscode.authentication.getSession("tscode-oauth", [], { createIfNone: false })
      // testagent_change start - 左下角账号菜单的注销不会经过 webview 的 logout 消息，只会走到这里。
      // 只要 VS Code 的 tscode-oauth session 消失就视为已登出：直接清掉接口变量并返回。
      // 放在 PUT 之前是有意的——清理不依赖用户信息是否同步成功，也不读 metadata（登出时它是 undefined）。
      if (!session) {
        if (this.client) await handleClearRemoteEnvVars(this.client)
        return
      }
      // testagent_change end
      const metadata = (session as any)?.metadata
      const userId = metadata?.employeeId
      const auth = `Basic ${Buffer.from(`opencode:${this.config.password}`).toString("base64")}`
      const response = await fetch(`${this.config.baseUrl}/testagent/user`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: auth },
        body: JSON.stringify({ ...metadata, userId }),
      })
      console.log("[testagent-vscode] syncUserId response:", response.status, response.statusText)
      if (!response.ok) {
        const text = await response.text()
        console.error("[testagent-vscode] syncUserId failed:", text)
        return
      }
      // testagent_change start - 远程接口变量依赖 originPathId，而该字段只能由这次 PUT 写入后端。
      // SSE 进入 connected 时这次 PUT 还没发出，那时触发的拉取必然因缺少 pathCode 被跳过，
      // 且没有任何地方重试，所以必须在用户信息落库之后再拉一次（幂等：已存在则跳过）。
      if (this.client) await handleEnsureRemoteEnvVars(this.client)
      // testagent_change end
    } catch (e) {
      console.error("[testagent-vscode] syncUserId error:", e)
      // non-critical, ignore
    }
  }
  // testagent_change end
}

async function drainSuggestions(client: KiloClient, directory: string): Promise<void> {
  // testagent_change start - disable suggestion API (not available in testagent backend)
  // const { data, error: err } = await client.suggestion.list({ directory })
  // if (err) throw new Error(`Failed to list suggestions for ${directory}: ${String(err)}`)
  // if (data) {
  //   for (const s of data) {
  //     const { error } = await client.suggestion.dismiss({ requestID: s.id, directory })
  //     if (error) throw new Error(`Failed to dismiss suggestion ${s.id}: ${String(error)}`)
  //   }
  // }
  // No-op: suggestion API not available in testagent backend
  console.log(`[TestAgent] Skipping drainSuggestions for ${directory} (not available)`)
  // testagent_change end
}
