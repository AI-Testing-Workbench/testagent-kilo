import * as vscode from "vscode"
import * as path from "path"
import * as net from "net" // testagent_change - import net at top level
import { isTestagentBun } from "./services/cli-backend/runtime"
import { isCloudMode } from "./services/cli-backend/cloud-mode" // testagent_change
import { KiloProvider } from "./KiloProvider"
import { AgentManagerProvider } from "./agent-manager/AgentManagerProvider"
import { VscodeHost } from "./agent-manager/vscode-host"
// testagent_change - KiloClaw disabled
// import { KiloClawProvider } from "./kiloclaw/KiloClawProvider"
import { DiffViewerProvider } from "./DiffViewerProvider"
import { DiffVirtualProvider } from "./DiffVirtualProvider"
import { SettingsEditorProvider } from "./SettingsEditorProvider"
import { SubAgentViewerProvider } from "./SubAgentViewerProvider"
import { EXTENSION_DISPLAY_NAME } from "./constants"
import { KiloConnectionService } from "./services/cli-backend"
// testagent_change start - workspace archive synchronization
import { createCoreArchiveApi } from "./testagent/cloud/archive-api"
import { cloudSyncRegistry } from "./testagent/cloud/coordinator"
import { loadRemoteSshApi } from "./testagent/cloud/ssh-api"
import { CloudArchiveSyncService } from "./testagent/cloud/sync-service"
// testagent_change end
import { formatWebUiLink, sessionPath } from "./services/cli-backend/share-link" // testagent_change - copy web UI share link
import { registerAutocompleteProvider } from "./services/autocomplete"
import { ensureBackendForAutocomplete } from "./services/autocomplete/ensure-backend"
import { AutocompleteServiceManager } from "./services/autocomplete/AutocompleteServiceManager"
import { BrowserAutomationService } from "./services/browser-automation"
import { VscodeBrowserToolsService } from "./services/vscode-browser-tools"
import { TelemetryProxy } from "./services/telemetry"
import { registerCommitMessageService } from "./services/commit-message"
import { registerCodeActions, registerTerminalActions, KiloCodeActionProvider } from "./services/code-actions"
import { registerToggleAutoApprove } from "./commands/toggle-auto-approve"
import { ensureCliInPath } from "./services/env-path"
import { registerHeapSnapshot } from "./commands/heap-snapshot"
import { RemoteStatusService } from "./services/RemoteStatusService"
import { PythonInterpreterService } from "./services/python-interpreter" // testagent_change
import { registerDesktopPetBridge } from "./services/desktop-pet/desktop-pet-bridge" // testagent_change
import {
  parseSkillEvaluation,
  parseSkillEvaluationResultCleanup,
  parseSkillEvaluationSession,
  parseSkillEvaluationResultDelete,
  parseSkillEvaluationResultRefresh,
  SKILL_EVALUATION_COMMAND,
  SKILL_EVALUATION_RESULT_CLEANUP_COMMAND,
  SKILL_EVALUATION_RESULT_DELETE_COMMAND,
  SKILL_EVALUATION_RESULT_REFRESH_COMMAND,
  SKILL_EVALUATION_SESSION_COMMAND,
  SKILL_EVALUATION_RESULTS_COMMAND,
} from "./agent-manager/skill-evaluation"

// testagent_change start - observe repositories created after a folder is opened
interface GitRepository {
  rootUri: vscode.Uri
}

interface GitAPI {
  repositories: GitRepository[]
  onDidOpenRepository: vscode.Event<GitRepository>
}

interface GitExtensionExports {
  getAPI(version: number): GitAPI
}
// testagent_change end

// Activated via "onStartupFinished" (package.json) so that commands, code actions, keybindings,
// autocomplete, commit-message generation, and URI deep links all work immediately — without
// requiring the user to open a Kilo sidebar or panel first. The CLI backend is NOT spawned here;
// it starts lazily when a webview connects or when ensureBackendForAutocomplete() triggers it.
export function activate(context: vscode.ExtensionContext) {
  console.log("TestAgent extension is now active")

  // testagent_change start - only expose the "copy Web UI link" command in cloud mode
  vscode.commands.executeCommand("setContext", "testagent.new.cloudMode", isCloudMode())
  // testagent_change end

  // testagent_change start - Initialize Python interpreter service
  console.log("[TestAgent] Initializing Python interpreter service...")
  const pythonInterpreterService = new PythonInterpreterService(context)
  pythonInterpreterService
    .start()
    .then(() => {
      console.log("[TestAgent] Python interpreter service initialized successfully")
    })
    .catch((err) => {
      console.error("[TestAgent] Failed to start Python interpreter service:", err)
    })
  context.subscriptions.push(pythonInterpreterService)
  // testagent_change end

  // Add CLI to PATH on first activation (Windows only)
  void ensureCliInPath(context)

  const telemetry = isTestagentBun() ? TelemetryProxy.getInstance() : null

  // Create shared connection service (one server for all webviews)
  const connectionService = new KiloConnectionService(context)

  // testagent_change start - start local/cloud archive synchronization from TestAgent's own mode signal
  const log = (msg: string) => console.error(`[TestAgent] ${msg}`)
  // testagent_change end
  // testagent_change start - rediscover backend project identity when Git opens in the active folder
  const gitExt = vscode.extensions.getExtension<GitExtensionExports>("vscode.git")
  if (gitExt) {
    const out = vscode.window.createOutputChannel("TestAgent")
    context.subscriptions.push(out)
    void (async () => {
      const api = gitExt.isActive ? gitExt.exports?.getAPI(1) : (await gitExt.activate()).getAPI(1)
      if (!api) return
      const refresh = (dir: string) => {
        void KiloProvider.refreshGitRepository(dir).catch((err: unknown) => {
          const code = err instanceof Error ? err.name : "unknown"
          out.appendLine(`[TestAgent] stage=git_project_refresh code=${code}`)
          void vscode.window.showErrorMessage("刷新会话记录失败。")
        })
      }
      context.subscriptions.push(api.onDidOpenRepository((repo) => refresh(repo.rootUri.fsPath)))
      for (const repo of api.repositories) refresh(repo.rootUri.fsPath)
    })().catch((err: unknown) => {
      const code = err instanceof Error ? err.name : "unknown"
      out.appendLine(`[TestAgent] stage=git_api code=${code}`)
    })
  }
  // testagent_change end
  // testagent_change start - start local/cloud archive synchronization from TestAgent's own mode signal
  const cloudSync = new CloudArchiveSyncService({
    mode: isCloudMode() ? "cloud" : "local",
    registry: cloudSyncRegistry,
    archive: createCoreArchiveApi(connectionService),
    remote: loadRemoteSshApi,
    context: (dir) => ({ directory: dir, workspace: process.env.OPENCODE_WORKSPACE_ID }),
    onImported: () => {
      for (const provider of KiloProvider.instances) provider.refreshSessions()
    },
    onError: (issue) => log(`stage=${issue.stage} serviceId=${issue.serviceId ?? "-"} code=${issue.code}`),
  })
  context.subscriptions.push(new vscode.Disposable(() => void cloudSync.dispose()))
  const refreshCloud = (uri: vscode.Uri) => {
    void cloudSync.refresh(uri.fsPath).catch((err) => {
      const code = err instanceof Error && "code" in err && typeof err.code === "string" ? err.code : "unknown"
      log(`stage=workspace serviceId=- code=${code}`)
    })
  }
  const refreshImports = (uri: vscode.Uri) => {
    refreshCloud(uri)
    for (const provider of KiloProvider.instances) provider.refreshArchives()
  }
  const infoWatch = vscode.workspace.createFileSystemWatcher("**/.testagent/cloud/info.json")
  const importWatch = vscode.workspace.createFileSystemWatcher("**/.testagent/cloud/import/**/*.json")
  context.subscriptions.push(
    infoWatch,
    importWatch,
    infoWatch.onDidCreate(refreshCloud),
    infoWatch.onDidChange(refreshCloud),
    importWatch.onDidCreate(refreshImports),
    importWatch.onDidChange(refreshImports),
    vscode.workspace.onDidChangeWorkspaceFolders((event) => {
      event.added.forEach((folder) => refreshCloud(folder.uri))
    }),
  )
  vscode.workspace.workspaceFolders?.forEach((folder) => refreshCloud(folder.uri))
  // testagent_change end

  // testagent_change - relay TestAgent pet states to the TSCode desktop pet
  context.subscriptions.push(registerDesktopPetBridge(connectionService))

  // Create browser automation service (manages Playwright MCP registration)
  const browserAutomationService = new BrowserAutomationService(connectionService)
  browserAutomationService.syncWithSettings()

  // Create VS Code browser tools service (exposes VS Code's integrated browser tools to the agent)
  const vscodeBrowserToolsService = new VscodeBrowserToolsService(connectionService)
  vscodeBrowserToolsService.syncWithSettings()

  // Create remote status service (one status bar item for all webviews)
  // Only available with testagent backend (depends on kilo-specific remote.* API)
  const remoteService = isTestagentBun() ? new RemoteStatusService() : null
  if (remoteService) {
    context.subscriptions.push(remoteService)
    connectionService.setRemoteService(remoteService)
  }

  // Re-register browser automation MCP server on CLI backend reconnect, configure telemetry,
  // set remote service client, and reload autocomplete so it picks up the now-available backend connection.
  const unsubscribeStateChange = connectionService.onStateChange((state) => {
    if (state === "connected") {
      browserAutomationService.reregisterIfEnabled()
      vscodeBrowserToolsService.reregisterIfEnabled()
      if (telemetry) {
        const config = connectionService.getServerConfig()
        if (config) {
          telemetry.configure(config.baseUrl, config.password)
        }
      }
      if (remoteService) {
        try {
          remoteService.setClient(connectionService.getClient())
          console.log("[TestAgent New] CLI connected, calling remoteService.refresh()")
          remoteService.refresh().catch((err) => console.warn("[TestAgent New] initial remote refresh failed:", err))
        } catch {
          remoteService.setClient(null)
        }
      }
      AutocompleteServiceManager.getInstance()?.load()
    } else {
      if (remoteService) {
        remoteService.clearState()
        remoteService.setClient(null)
      }
    }
  })

  // Prewarm the CLI backend early so autocomplete is ready before first editor use.
  ensureBackendForAutocomplete(connectionService)

  // Track all open tab panel providers so toolbar button commands can target them.
  // NOTE: The editor/title toolbar for tab panels intentionally omits Agent Manager
  // and Marketplace buttons (unlike the sidebar). Too many icons causes VS Code to
  // collapse them into a "..." overflow menu, hiding important buttons like Settings.
  const tabPanels = new Map<vscode.WebviewPanel, KiloProvider>()
  const activeTabProvider = () => {
    for (const [panel, p] of tabPanels) {
      if (panel.active) return p
    }
    return undefined
  }

  // Create the provider with shared service
  const provider = new KiloProvider(context.extensionUri, connectionService, context)
  if (remoteService) provider.setRemoteService(remoteService)

  // Register the webview view provider for the sidebar.
  // retainContextWhenHidden keeps the webview alive when switching to other sidebar panels.
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(KiloProvider.viewType, provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
  )

  // Focus the view on startup so resolveWebviewView is triggered immediately,
  // preventing a blank panel that requires a manual click to initialize.
  vscode.commands.executeCommand(`${KiloProvider.viewType}.focus`).then(undefined, () => {
    // Ignore errors if the view container isn't visible yet
  })

  // Ensure Agent Manager navigation keybindings work when a VS Code terminal has focus.
  // The terminal intercepts all keystrokes unless the command is listed in
  // terminal.integrated.commandsToSkipShell, which only contains built-in
  // commands by default.
  const skip = ["testagent.new.agentManagerOpen", "testagent.new.agentManager.showTerminal"]
  if (process.platform === "darwin") skip.push("testagent.new.agentManager.runScript")
  ensureCommandsSkipShell(skip)

  // testagent_change - KiloClaw disabled
  // Create KiloClaw chat provider for editor panel
  // const kiloClawProvider = new KiloClawProvider(context.extensionUri, connectionService)
  // context.subscriptions.push(kiloClawProvider)

  // Create Agent Manager provider for editor panel
  const agentManagerHost = new VscodeHost(context.extensionUri, connectionService, context)
  const agentManagerProvider = new AgentManagerProvider(
    agentManagerHost,
    connectionService,
    context.globalStorageUri.fsPath,
  )
  context.subscriptions.push(agentManagerProvider)

  // Wire "Continue in Worktree" from sidebar → Agent Manager
  provider.setContinueInWorktreeHandler((sessionId, progress) =>
    agentManagerProvider.continueFromSidebar(sessionId, progress),
  )
  provider.setReplayInWorktreeHandler((args, progress) => agentManagerProvider.replayFromSidebar(args, progress))

  // Register serializer so Agent Manager restores when VS Code restarts
  context.subscriptions.push(
    vscode.window.registerWebviewPanelSerializer(AgentManagerProvider.viewType, {
      deserializeWebviewPanel(panel: vscode.WebviewPanel) {
        const ctx = agentManagerHost.wrapExistingPanel(panel, {
          onBeforeMessage: (msg) => agentManagerProvider.handleMessage(msg),
        })
        agentManagerProvider.deserializePanel(ctx)
        return Promise.resolve()
      },
    }),
  )

  // testagent_change - KiloClaw disabled
  // Register serializer so KiloClaw panel restores when VS Code restarts
  // context.subscriptions.push(
  //   vscode.window.registerWebviewPanelSerializer(KiloClawProvider.viewType, {
  //     deserializeWebviewPanel(panel: vscode.WebviewPanel) {
  //       kiloClawProvider.restorePanel(panel)
  //       return Promise.resolve()
  //     },
  //   }),
  // )

  // Register serializer so "Open in Tab" restores when VS Code restarts
  context.subscriptions.push(
    vscode.window.registerWebviewPanelSerializer("testagent.new.TabPanel", {
      deserializeWebviewPanel(panel: vscode.WebviewPanel) {
        const tabProvider = new KiloProvider(context.extensionUri, connectionService, context)
        if (remoteService) tabProvider.setRemoteService(remoteService)
        tabProvider.setContinueInWorktreeHandler((sessionId, progress) =>
          agentManagerProvider.continueFromSidebar(sessionId, progress),
        )
        tabProvider.setReplayInWorktreeHandler((args, progress) =>
          agentManagerProvider.replayFromSidebar(args, progress),
        )
        tabProvider.setDiffVirtualProvider(diffVirtualProvider)
        tabProvider.resolveWebviewPanel(panel)
        tabPanels.set(panel, tabProvider)
        panel.onDidDispose(
          () => {
            console.log("[TestAgent] Tab panel restored from restart disposed")
            tabPanels.delete(panel)
            tabProvider.dispose()
          },
          null,
          context.subscriptions,
        )
        return Promise.resolve()
      },
    }),
  )

  // Create standalone diff viewer provider for the sidebar "Show Changes" action
  const diffViewerProvider = new DiffViewerProvider(context.extensionUri, connectionService)
  diffViewerProvider.setCommentHandler((comments, autoSend) => {
    void provider.appendReviewComments(comments, autoSend)
  })
  context.subscriptions.push(diffViewerProvider)

  // Create diff virtual provider (lightweight single-file diff for permission approval)
  const diffVirtualProvider = new DiffVirtualProvider(context.extensionUri, connectionService) // testagent_change - add connectionService
  provider.setDiffVirtualProvider(diffVirtualProvider)
  agentManagerHost.setDiffVirtualProvider(diffVirtualProvider)
  context.subscriptions.push(diffVirtualProvider)

  // Create settings/profile editor provider (opens in editor area, not sidebar)
  const settingsEditorProvider = new SettingsEditorProvider(context.extensionUri, connectionService, context)
  if (remoteService) settingsEditorProvider.setRemoteService(remoteService)
  context.subscriptions.push(settingsEditorProvider)

  // Create sub-agent viewer provider (read-only editor panel for sub-agent sessions)
  const subAgentViewerProvider = new SubAgentViewerProvider(context.extensionUri, connectionService, context)
  context.subscriptions.push(subAgentViewerProvider)

  // Register serializers so settings/diff/sub-agent panels restore on restart
  const settingsViews = ["settingsPanel", "profilePanel", "marketplacePanel", "evalPanel"] as const
  for (const suffix of settingsViews) {
    context.subscriptions.push(
      vscode.window.registerWebviewPanelSerializer(`testagent.new.${suffix}`, {
        deserializeWebviewPanel(panel: vscode.WebviewPanel) {
          settingsEditorProvider.deserializePanel(panel)
          return Promise.resolve()
        },
      }),
    )
  }

  context.subscriptions.push(
    vscode.window.registerWebviewPanelSerializer(DiffViewerProvider.viewType, {
      deserializeWebviewPanel(panel: vscode.WebviewPanel) {
        diffViewerProvider.deserializePanel(panel)
        return Promise.resolve()
      },
    }),
  )

  context.subscriptions.push(
    vscode.window.registerWebviewPanelSerializer("testagent.new.SubAgentViewerPanel", {
      deserializeWebviewPanel(panel: vscode.WebviewPanel) {
        // Sub-agent viewer requires a session ID that can't be recovered
        // after restart, so dispose the stale panel cleanly.
        panel.dispose()
        return Promise.resolve()
      },
    }),
  )

  // Register toolbar button command handlers
  context.subscriptions.push(
    vscode.commands.registerCommand("testagent.new.plusButtonClicked", () => {
      const tab = activeTabProvider()
      if (tab) tab.postMessage({ type: "action", action: "plusButtonClicked" })
      else provider.postMessage({ type: "action", action: "plusButtonClicked" })
    }),
    // testagent_change start - copy a shareable web UI link (with auth_token) to the clipboard
    vscode.commands.registerCommand("testagent.new.copyWebUiLink", async () => {
      const config = connectionService.getServerConfig()
      const port = connectionService.getServerInfo()?.port
      if (!config || !port) {
        vscode.window.showWarningMessage("Web UI 尚未启动")
        return
      }
      const target = activeTabProvider() ?? provider
      const sessionID = target.getCurrentSessionId() ?? provider.getCurrentSessionId()
      const directory = sessionID ? await target.resolveSessionDirectory(sessionID) : undefined
      const path = sessionID && directory ? sessionPath(directory, sessionID) : undefined
      const url = formatWebUiLink({ port, password: config.password, path })
      await vscode.env.clipboard.writeText(url)
      const open = "打开"
      vscode.window.showInformationMessage(`Web UI 链接已复制：${url}`, open).then((pick) => {
        if (pick === open) vscode.env.openExternal(vscode.Uri.parse(url))
      })
    }),
    // testagent_change end
    // testagent_change 增加reloadSkills
    vscode.commands.registerCommand("testagent.new.reloadSkills", async () => {
      try {
        console.log("[TestAgent] Reload skills command triggered")
        await provider.reloadSkills()
        return { success: true }
      } catch (error) {
        console.error("[TestAgent] Failed to reload skills:", error)
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error),
        }
      }
    }),
    // testagent_change 增加reloadMcp
    vscode.commands.registerCommand("testagent.new.reloadMcp", async () => {
      try {
        console.log("[TestAgent] Reload MCP command triggered")
        await Promise.all([provider.reloadMcp(), settingsEditorProvider.reloadMcp()])
        return { success: true }
      } catch (error) {
        console.error("[TestAgent] Failed to reload MCP:", error)
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error),
        }
      }
    }),
    // testagent_change start - 外部插件命令：开启/关闭 YOLO 模式（广播到所有 provider 实例）
    vscode.commands.registerCommand("testagent.new.setYolo", async (enabled?: boolean) => {
      // if (!isCloudMode()) {
      //   return { success: false, error: "YOLO 模式仅在云端环境可用" }
      // }
      if (typeof enabled !== "boolean") {
        return { success: false, error: "缺少参数 enabled（boolean）" }
      }
      for (const instance of KiloProvider.instances) {
        await instance.handleYoloToggle(enabled)
      }
      return { success: true, enabled }
    }),
    // testagent_change end
    // testagent_change start - Broadcast enableThinkings updates to all webviews
    // Internal command triggered by KiloProvider after saving enableThinkings to globalState
    vscode.commands.registerCommand("testagent.internal.broadcastEnableThinkings", async () => {
      const enableThinkings = context.globalState.get<Record<string, boolean>>("enableThinkings") ?? {}
      provider.broadcastEnableThinkings(enableThinkings)
      settingsEditorProvider.broadcastEnableThinkings(enableThinkings)
      // Note: Tab providers are created dynamically and share the same globalState,
      // so they will receive updates when they call requestEnableThinkings
    }),
    // testagent_change end
    // testagent_change start - Agent Manager with experimental toggle check
    vscode.commands.registerCommand("testagent.new.agentManagerOpen", async () => {
      try {
        const config = await connectionService.client.config.get()
        const enabled = config.data?.experimental?.agent_manager ?? false

        if (!enabled) {
          const result = await vscode.window.showInformationMessage(
            "Agent Manager 是实验性功能，需要在设置中启用。是否现在打开设置？",
            "打开设置",
            "取消",
          )
          if (result === "打开设置") {
            vscode.commands.executeCommand("testagent.new.settingsButtonClicked")
          }
          return false
        }

        agentManagerProvider.openPanel()
        return true
      } catch (error) {
        // If config fetch fails, allow opening (fail-open for better UX)
        agentManagerProvider.openPanel()
        return true
      }
    }),
    vscode.commands.registerCommand(SKILL_EVALUATION_COMMAND, async (input: unknown) => {
      const parsed = parseSkillEvaluation(input)
      if (!parsed.ok) return { accepted: false, error: parsed.error }

      const existing = await agentManagerProvider.openSkillEvaluationSession(parsed.value.skillId)
      if (!existing.success) return { accepted: false, error: existing.error }
      if (existing.running) {
        return {
          accepted: false,
          error: { code: "evaluation_in_progress", message: "Agent Manager 当前已有 worktree，已打开当前会话。" },
        }
      }
      let models
      try {
        models = await agentManagerProvider.listSkillEvaluationModels()
      } catch (error) {
        return {
          accepted: false,
          error: {
            code: "models_unavailable",
            message: `无法读取可用模型：${error instanceof Error ? error.message : String(error)}`,
          },
        }
      }
      if (models.length === 0) {
        return {
          accepted: false,
          error: { code: "models_unavailable", message: "当前没有可用模型，请先配置模型后再评测。" },
        }
      }
      const picked = await vscode.window.showQuickPick(
        models.map((model) => ({
          label: `${model.providerName || model.providerID} / ${model.name || model.modelID}`,
          description: model.isDefault ? "默认模型" : model.modelID,
          detail: `${model.providerID}/${model.modelID}`,
          model,
        })),
        { title: "选择 Skill 版本评测模型", placeHolder: "请选择用于所有选中版本的模型" },
      )
      if (!picked) {
        return { accepted: false, error: { code: "model_selection_cancelled", message: "已取消模型选择。" } }
      }
      const prompt = await vscode.window.showInputBox({
        title: "输入 Skill 评测提示词",
        prompt: "提示词会追加到 Skill 内容末尾，并用于所有选中版本。留空表示不追加。",
        placeHolder: "请输入本次评测要执行的任务（可留空）",
        ignoreFocusOut: true,
      })
      if (prompt === undefined) {
        return { accepted: false, error: { code: "prompt_input_cancelled", message: "已取消提示词输入。" } }
      }
      agentManagerProvider.openPanel()
      const accepted = await agentManagerProvider.prepareSkillEvaluation({
        ...parsed.value,
        prompt,
        model: {
          providerID: picked.model.providerID,
          modelID: picked.model.modelID,
          name: picked.model.name,
          providerName: picked.model.providerName,
        },
      })
      if (!accepted) {
        const current = await agentManagerProvider.openSkillEvaluationSession(parsed.value.skillId)
        return {
          accepted: false,
          error: current.running
            ? { code: "evaluation_in_progress", message: "Agent Manager 当前已有 worktree，已打开当前会话。" }
            : { code: "agent_manager_unavailable", message: "无法打开 Agent Manager。" },
        }
      }
      return { accepted: true, count: parsed.value.versions.length }
    }),
    vscode.commands.registerCommand(SKILL_EVALUATION_SESSION_COMMAND, async (input: unknown) => {
      const parsed = parseSkillEvaluationSession(input)
      if (!parsed.ok) return { success: false, running: false, error: parsed.error }
      try {
        return await agentManagerProvider.openSkillEvaluationSession(parsed.value.skillId, parsed.value.open)
      } catch (error) {
        return {
          success: false,
          running: false,
          error: {
            code: "evaluation_session_unavailable",
            message: error instanceof Error ? error.message : String(error),
          },
        }
      }
    }),
    vscode.commands.registerCommand(SKILL_EVALUATION_RESULTS_COMMAND, async (input: unknown) => {
      const data = input && typeof input === "object" ? (input as Record<string, unknown>) : undefined
      const skillId = typeof data?.skillId === "string" ? data.skillId.trim() : ""
      if (!skillId) return { success: false, error: { code: "invalid_request", message: "Skill id is required" } }
      try {
        return { success: true, results: await agentManagerProvider.getSkillEvaluationResults(skillId) }
      } catch (error) {
        return {
          success: false,
          error: {
            code: "evaluation_results_unavailable",
            message: error instanceof Error ? error.message : String(error),
          },
        }
      }
    }),
    vscode.commands.registerCommand(SKILL_EVALUATION_RESULT_REFRESH_COMMAND, async (input: unknown) => {
      const parsed = parseSkillEvaluationResultRefresh(input)
      if (!parsed.ok) return { success: false, error: parsed.error }
      try {
        const result = await agentManagerProvider.refreshSkillEvaluationResult(
          parsed.value.skillId,
          parsed.value.sessionId,
        )
        if (result) return { success: true, result }
        return {
          success: false,
          error: { code: "evaluation_result_not_found", message: "Evaluation result was not found" },
        }
      } catch (error) {
        return {
          success: false,
          error: {
            code: "evaluation_result_refresh_failed",
            message: error instanceof Error ? error.message : String(error),
          },
        }
      }
    }),
    vscode.commands.registerCommand(SKILL_EVALUATION_RESULT_DELETE_COMMAND, async (input: unknown) => {
      const parsed = parseSkillEvaluationResultDelete(input)
      if (!parsed.ok) return { success: false, error: parsed.error }
      try {
        return await agentManagerProvider.deleteSkillEvaluationResult(parsed.value.skillId, parsed.value.sessionId)
      } catch (error) {
        return {
          success: false,
          error: {
            code: "evaluation_result_delete_failed",
            message: error instanceof Error ? error.message : String(error),
          },
        }
      }
    }),
    vscode.commands.registerCommand(SKILL_EVALUATION_RESULT_CLEANUP_COMMAND, async (input: unknown) => {
      const parsed = parseSkillEvaluationResultCleanup(input)
      if (!parsed.ok) return { success: false, error: parsed.error }
      try {
        return await agentManagerProvider.cleanupSkillEvaluationResult(parsed.value.skillId)
      } catch (error) {
        return {
          success: false,
          error: {
            code: "evaluation_result_cleanup_failed",
            message: error instanceof Error ? error.message : String(error),
          },
        }
      }
    }),
    // testagent_change end
    // testagent_change start - cross-window handoff (Agents window <-> editor plugin)
    // Focus the sidebar chat panel on a specific backend session.
    vscode.commands.registerCommand(
      "testagent.new.openSession",
      async (sessionID: string, directory?: string, agentHostResource?: string) => {
        if (typeof sessionID !== "string" || !sessionID) return
        await vscode.commands.executeCommand("testagent.SidebarProvider.focus")
        provider.openSession(
          sessionID,
          typeof directory === "string" ? directory : undefined,
          typeof agentHostResource === "string" ? agentHostResource : undefined,
        )
        return true
      },
    ),
    // Report the sidebar chat panel's active session so another window can focus it.
    vscode.commands.registerCommand("testagent.new.getActiveSession", () => provider.getActiveSessionHandoff()),
    // testagent_change end
    //testagent_change 注释
    // vscode.commands.registerCommand("testagent.new.marketplaceButtonClicked", (directory?: string) => {
    //   settingsEditorProvider.openPanel("marketplace", undefined, directory)
    // }),
    // testagent_change - KiloClaw disabled
    // vscode.commands.registerCommand("testagent.new.kiloClawOpen", () => {
    //   kiloClawProvider.openPanel()
    // }),
    vscode.commands.registerCommand("testagent.new.historyButtonClicked", () => {
      const tab = activeTabProvider()
      if (tab) tab.postMessage({ type: "action", action: "historyButtonClicked" })
      else provider.postMessage({ type: "action", action: "historyButtonClicked" })
    }),
    vscode.commands.registerCommand("testagent.new.cycleAgentMode", () => {
      const tab = activeTabProvider()
      if (tab) tab.postMessage({ type: "action", action: "cycleAgentMode" })
      else provider.postMessage({ type: "action", action: "cycleAgentMode" })
      agentManagerProvider.postMessage({ type: "action", action: "cycleAgentMode" })
    }),
    vscode.commands.registerCommand("testagent.new.cyclePreviousAgentMode", () => {
      const tab = activeTabProvider()
      if (tab) tab.postMessage({ type: "action", action: "cyclePreviousAgentMode" })
      else provider.postMessage({ type: "action", action: "cyclePreviousAgentMode" })
      agentManagerProvider.postMessage({ type: "action", action: "cyclePreviousAgentMode" })
    }),
    // testagent_change start - programmatically select an agent / provider+model in the chat panel
    vscode.commands.registerCommand("testagent.selectAgent", (agent?: string) => {
      if (!agent) return
      const tab = activeTabProvider()
      if (tab) tab.postMessage({ type: "action", action: "selectAgent", agent })
      else provider.postMessage({ type: "action", action: "selectAgent", agent })
    }),
    vscode.commands.registerCommand("testagent.selectModel", (providerID?: string, modelID?: string) => {
      if (!providerID || !modelID) return
      const tab = activeTabProvider()
      if (tab) tab.postMessage({ type: "action", action: "selectModel", providerID, modelID })
      else provider.postMessage({ type: "action", action: "selectModel", providerID, modelID })
    }),
    // testagent_change end
    // vscode.commands.registerCommand("testagent.new.profileButtonClicked", () => {
    //   settingsEditorProvider.openPanel("profile")
    // }), // testagent_change
    vscode.commands.registerCommand("testagent.new.settingsButtonClicked", (tab?: string) => {
      settingsEditorProvider.openPanel("settings", tab)
    }),
    vscode.commands.registerCommand("testagent.new.evalButtonClicked", (tab?: string) => {
      settingsEditorProvider.openPanel("eval", tab)
    }),
    vscode.commands.registerCommand("testagent.new.toggleZhAnswer", async () => {
      const config = vscode.workspace.getConfiguration("testagent.new.notifications")
      const enabled = config.get<boolean>("zhAnswer", false)
      await config.update("zhAnswer", !enabled, vscode.ConfigurationTarget.Global)
      vscode.window.showInformationMessage(`招乎回答已${enabled ? "关闭" : "开启"}`)
    }),
    // legacy-migration start
    vscode.commands.registerCommand("testagent.new.openMigrationWizard", () => {
      provider.postMessage({ type: "migrationState", needed: true })
    }),
    // legacy-migration end
    vscode.commands.registerCommand("testagent.new.generateTerminalCommand", async () => {
      const input = await vscode.window.showInputBox({
        prompt: "Describe the terminal command you want to generate",
        placeHolder: "e.g., find all .ts files modified in the last 24 hours",
      })
      if (!input) return
      await vscode.commands.executeCommand("testagent.SidebarProvider.focus")
      await provider.waitForReady()
      provider.postMessage({ type: "triggerTask", text: `Generate a terminal command: ${input}` })
    }),
    // testagent_change 去掉openinTab
    // vscode.commands.registerCommand("testagent.new.openInTab", () => {
    //   return openKiloInNewTab(context, connectionService, agentManagerProvider, tabPanels)
    // }),
    vscode.commands.registerCommand("testagent.new.openTestagentTerminal", async () => {
      const port = 16384 // testagent_change - fixed port

      // testagent_change start - check if CLI is already running on this port
      console.log("[TestAgent] Checking if port", port, "is in use...")
      const isPortInUse = await checkPortInUse(port)
      console.log("[TestAgent] Port", port, "in use:", isPortInUse)

      if (isPortInUse) {
        // Port is in use, show error and don't create/show terminal
        console.log("[TestAgent] Showing error message: CLI already running")
        vscode.window.showErrorMessage("TestAgent CLI 已启动")
        return
      }

      // Check if terminal already exists
      const existingTerminal = vscode.window.terminals.find((t) => t.name === "testagent")
      console.log("[TestAgent] Existing terminal found:", !!existingTerminal)
      if (existingTerminal) {
        // Terminal exists, just show it (don't create a new one)
        console.log("[TestAgent] Showing existing terminal")
        existingTerminal.show()
        return
      }
      // testagent_change end

      console.log("[TestAgent] Creating new terminal...")

      // testagent_change start - inject user ID into terminal env (non-blocking)
      let userId: string | undefined
      let userName: string | undefined

      // Don't wait for auth - get it in background and create terminal immediately
      const authPromise = (async () => {
        try {
          const session = await vscode.authentication.getSession("tscode-oauth", [], { createIfNone: false })
          userId = session?.account.id
          userName = session?.account.label
        } catch {
          // non-critical, ignore
        }
      })()

      // Create terminal immediately without waiting for auth
      const terminal = vscode.window.createTerminal({
        name: "testagent",
        iconPath: {
          light: vscode.Uri.file(context.asAbsolutePath("assets/icons/testagent_chat.png")),
          dark: vscode.Uri.file(context.asAbsolutePath("assets/icons/testagent_chat.png")),
        },
        location: { viewColumn: vscode.ViewColumn.Beside },
        env: { TESTAGENT_CALLER: "vscode" },
        // On Windows, use PowerShell so quoted paths with spaces work correctly
        ...(process.platform === "win32" && {
          shellPath: "powershell.exe",
          shellArgs: ["-NoLogo"],
        }),
      })

      terminal.show()

      // Wait for auth to complete, then send command with env vars if available
      await authPromise

      let command = `testagent --port ${port}`
      if (userId) {
        // On Windows PowerShell, use $env: syntax; on Unix shells, use export
        if (process.platform === "win32") {
          command = `$env:TESTAGENT_USER_ID="${userId}"; ${userName ? `$env:TESTAGENT_USER_NAME="${userName}"; ` : ""}${command}`
        } else {
          command = `TESTAGENT_USER_ID="${userId}" ${userName ? `TESTAGENT_USER_NAME="${userName}" ` : ""}${command}`
        }
      }

      terminal.sendText(command)
      console.log("[TestAgent] Terminal created and command sent")
      // testagent_change end
    }),
    vscode.commands.registerCommand("testagent.new.showChanges", () => {
      diffViewerProvider.openPanel()
    }),
    vscode.commands.registerCommand(
      "testagent.new.openSubAgentViewer",
      (sessionID: string, title?: string, dir?: string) => {
        subAgentViewerProvider.openPanel(sessionID, title, dir)
      },
    ),
    vscode.commands.registerCommand("testagent.new.agentManager.previousSession", () => {
      agentManagerProvider.postMessage({ type: "action", action: "sessionPrevious" })
    }),
    vscode.commands.registerCommand("testagent.new.agentManager.nextSession", () => {
      agentManagerProvider.postMessage({ type: "action", action: "sessionNext" })
    }),
    vscode.commands.registerCommand("testagent.new.agentManager.previousTab", () => {
      agentManagerProvider.postMessage({ type: "action", action: "tabPrevious" })
    }),
    vscode.commands.registerCommand("testagent.new.agentManager.nextTab", () => {
      agentManagerProvider.postMessage({ type: "action", action: "tabNext" })
    }),
    vscode.commands.registerCommand("testagent.new.agentManager.showTerminal", () => {
      agentManagerProvider.showTerminalForCurrentSession()
    }),
    vscode.commands.registerCommand("testagent.new.agentManager.runScript", () => {
      agentManagerProvider.postMessage({ type: "action", action: "runScript" })
    }),
    vscode.commands.registerCommand("testagent.new.agentManager.toggleDiff", () => {
      agentManagerProvider.postMessage({ type: "action", action: "toggleDiff" })
    }),
    vscode.commands.registerCommand("testagent.new.agentManager.showShortcuts", () => {
      agentManagerProvider.postMessage({ type: "action", action: "showShortcuts" })
    }),

    vscode.commands.registerCommand("testagent.new.agentManager.newTab", () => {
      agentManagerProvider.postMessage({ type: "action", action: "newTab" })
    }),
    vscode.commands.registerCommand("testagent.new.agentManager.closeTab", () => {
      agentManagerProvider.postMessage({ type: "action", action: "closeTab" })
    }),
    vscode.commands.registerCommand("testagent.new.agentManager.newWorktree", () => {
      agentManagerProvider.postMessage({ type: "action", action: "newWorktree" })
    }),
    vscode.commands.registerCommand("testagent.new.agentManager.openWorktree", () => {
      agentManagerProvider.postMessage({ type: "action", action: "openWorktree" })
    }),
    vscode.commands.registerCommand("testagent.new.agentManager.closeWorktree", () => {
      agentManagerProvider.postMessage({ type: "action", action: "closeWorktree" })
    }),
    vscode.commands.registerCommand("testagent.new.agentManager.advancedWorktree", () => {
      agentManagerProvider.postMessage({ type: "action", action: "advancedWorktree" })
    }),
    ...Array.from({ length: 9 }, (_, i) =>
      vscode.commands.registerCommand(`testagent.new.agentManager.jumpTo${i + 1}`, () => {
        agentManagerProvider.postMessage({ type: "action", action: `jumpTo${i + 1}` })
      }),
    ),
  )

  // Register URI handler for session imports (vscode://testagent.testagent-tscode/kilocode/s/{sessionId})
  context.subscriptions.push(
    vscode.window.registerUriHandler({
      async handleUri(uri: vscode.Uri) {
        const match = uri.path.match(/^\/kilocode\/s\/([a-zA-Z0-9_-]+)$/)
        if (!match) return
        const sessionId = match[1]
        if (!sessionId) return
        console.log("[TestAgent New] URI handler: opening cloud session:", sessionId)
        await vscode.commands.executeCommand(`${KiloProvider.viewType}.focus`)
        provider.openCloudSession(sessionId)
      },
    }),
  )

  // Register autocomplete provider
  registerAutocompleteProvider(context, connectionService)

  // Register commit message generation
  registerCommitMessageService(context, connectionService)

  // Register toggle auto-approve shortcut (Ctrl+Alt+A / Cmd+Alt+A)
  const defaultDir = () => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd()
  registerToggleAutoApprove(
    context,
    connectionService,
    (sessionId) => {
      if (sessionId) {
        const dir =
          provider.getSessionDirectories().get(sessionId) ?? agentManagerProvider.getSessionDirectories().get(sessionId)
        if (dir) return dir
      }
      return defaultDir()
    },
    () => {
      const dirs = new Set([defaultDir()])
      for (const dir of provider.getSessionDirectories().values()) dirs.add(dir)
      for (const dir of agentManagerProvider.getSessionDirectories().values()) dirs.add(dir)
      return [...dirs]
    },
  )

  registerHeapSnapshot(context, connectionService)

  // Register code actions (editor context menus, terminal context menus, keyboard shortcuts)
  registerCodeActions(context, provider, agentManagerProvider)
  registerTerminalActions(context, provider, agentManagerProvider)

  // Register public API for external plugins to append, clear or send prompt input
  context.subscriptions.push(
    vscode.commands.registerCommand("testagent.appendToPromptInput", async (content: string) => {
      if (!content || typeof content !== "string") {
        vscode.window.showErrorMessage("Invalid content: expected a string")
        return
      }
      const target = agentManagerProvider?.isActive() ? agentManagerProvider : provider
      target.postMessage({
        type: "appendChatBoxMessage",
        text: content,
      })
    }),
    vscode.commands.registerCommand("testagent.clearPromptInput", () => {
      const target = agentManagerProvider?.isActive() ? agentManagerProvider : provider
      target.postMessage({
        type: "setChatBoxMessage",
        text: "",
      })
    }),
    vscode.commands.registerCommand("testagent.sendPromptInput", (content?: string) => {
      const target = agentManagerProvider?.isActive() ? agentManagerProvider : provider
      if (typeof content === "string" && content.trim()) {
        target.postMessage({ type: "appendChatBoxMessage", text: content })
      }
      target.postMessage({ type: "sendChatBoxMessage" })
    }),
  )

  // Register CodeActionProvider (lightbulb quick fixes)
  context.subscriptions.push(
    vscode.languages.registerCodeActionsProvider(
      { scheme: "file" },
      new KiloCodeActionProvider(),
      KiloCodeActionProvider.metadata,
    ),
  )

  // Dispose services when extension deactivates (kills the server)
  context.subscriptions.push({
    dispose: () => {
      unsubscribeStateChange()
      browserAutomationService.dispose()
      vscodeBrowserToolsService.dispose()
      provider.dispose()
      connectionService.dispose()
    },
  })
}

export function deactivate() {
  TelemetryProxy.getInstance().shutdown()
}

async function openKiloInNewTab(
  context: vscode.ExtensionContext,
  connectionService: KiloConnectionService,
  agentManagerProvider: AgentManagerProvider,
  tabPanels: Map<vscode.WebviewPanel, KiloProvider>,
  diffVirtualProvider: DiffVirtualProvider,
  remoteService: RemoteStatusService,
) {
  const lastCol = Math.max(...vscode.window.visibleTextEditors.map((e) => e.viewColumn || 0), 0)
  const hasVisibleEditors = vscode.window.visibleTextEditors.length > 0

  if (!hasVisibleEditors) {
    await vscode.commands.executeCommand("workbench.action.newGroupRight")
  }

  const targetCol = hasVisibleEditors ? Math.max(lastCol + 1, 1) : vscode.ViewColumn.Two

  const panel = vscode.window.createWebviewPanel("testagent.new.TabPanel", EXTENSION_DISPLAY_NAME, targetCol, {
    enableScripts: true,
    retainContextWhenHidden: true,
    localResourceRoots: [context.extensionUri],
  })

  panel.iconPath = {
    light: vscode.Uri.joinPath(context.extensionUri, "assets", "icons", "kilo-light.png"),
    dark: vscode.Uri.joinPath(context.extensionUri, "assets", "icons", "kilo-dark.png"),
  }

  const tabProvider = new KiloProvider(context.extensionUri, connectionService, context)
  if (remoteService) tabProvider.setRemoteService(remoteService)
  tabProvider.setContinueInWorktreeHandler((sessionId, progress) =>
    agentManagerProvider.continueFromSidebar(sessionId, progress),
  )
  tabProvider.setReplayInWorktreeHandler((args, progress) => agentManagerProvider.replayFromSidebar(args, progress))
  tabProvider.setDiffVirtualProvider(diffVirtualProvider)
  tabProvider.resolveWebviewPanel(panel)
  tabPanels.set(panel, tabProvider)

  // Wait for the new panel to become active before locking the editor group.
  // This avoids the race where VS Code hasn't switched focus yet.
  await waitForWebviewPanelToBeActive(panel)
  await vscode.commands.executeCommand("workbench.action.lockEditorGroup")

  panel.onDidDispose(
    () => {
      console.log("[TestAgent] Tab panel disposed")
      tabPanels.delete(panel)
      tabProvider.dispose()
    },
    null,
    context.subscriptions,
  )
}

/**
 * Add extension commands to terminal.integrated.commandsToSkipShell so they
 * work when a VS Code terminal has focus. The setting only ships with built-in
 * commands; extension commands must be added explicitly.
 */
function ensureCommandsSkipShell(commands: string[]): void {
  const config = vscode.workspace.getConfiguration("terminal.integrated")
  const info = config.inspect<string[]>("commandsToSkipShell")
  // Update whichever scope already carries an override so we don't
  // shadow workspace settings or leak workspace values into global.
  const [existing, target] = info?.workspaceFolderValue
    ? [info.workspaceFolderValue, vscode.ConfigurationTarget.WorkspaceFolder]
    : info?.workspaceValue
      ? [info.workspaceValue, vscode.ConfigurationTarget.Workspace]
      : [info?.globalValue ?? [], vscode.ConfigurationTarget.Global]
  const missing = commands.filter((cmd) => !existing.includes(cmd))
  if (missing.length === 0) return
  config.update("commandsToSkipShell", [...existing, ...missing], target)
}

function waitForWebviewPanelToBeActive(panel: vscode.WebviewPanel): Promise<void> {
  if (panel.active) {
    return Promise.resolve()
  }

  return new Promise((resolve) => {
    const disposable = panel.onDidChangeViewState((event) => {
      if (!event.webviewPanel.active) {
        return
      }
      disposable.dispose()
      resolve()
    })
  })
}

// testagent_change start - check if port is in use
async function checkPortInUse(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer()

    server.once("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "EADDRINUSE") {
        resolve(true)
      } else {
        resolve(false)
      }
    })

    server.once("listening", () => {
      server.close(() => {
        resolve(false)
      })
    })

    // Set a timeout to prevent hanging
    const timeout = setTimeout(() => {
      try {
        server.close()
      } catch {
        // ignore
      }
      resolve(false)
    }, 500)

    server.on("close", () => {
      clearTimeout(timeout)
    })

    try {
      server.listen(port, "127.0.0.1")
    } catch {
      clearTimeout(timeout)
      resolve(false)
    }
  })
}
// testagent_change end
