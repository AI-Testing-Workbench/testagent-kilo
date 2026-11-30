import { Component, createSignal, onMount, onCleanup, createMemo, Show, For } from "solid-js"
import { Card } from "@kilocode/kilo-ui/card"
import { Button } from "@kilocode/kilo-ui/button"
import { Select } from "@kilocode/kilo-ui/select"
import { TextField } from "@kilocode/kilo-ui/text-field" // testagent_change
import { showToast } from "@kilocode/kilo-ui/toast"
import { useConfig } from "../../context/config"
import { useVSCode } from "../../context/vscode"
import SettingsRow from "./SettingsRow"
import type { ExtensionMessage, AvailableTerminalInfo } from "../../types/messages"

interface SelectOption {
  value: string
  label: string
}

const LOG_LEVEL_OPTIONS: SelectOption[] = [
  { value: "DEBUG", label: "DEBUG" },
  { value: "INFO", label: "INFO" },
  { value: "WARN", label: "WARN" },
  { value: "ERROR", label: "ERROR" },
]

const RUNTIME_OPTIONS: SelectOption[] = [
  { value: "nodejs", label: "Node.js (默认)" },
  { value: "bun", label: "Bun" },
]

const NormalSetting: Component = () => {
  const { config, updateConfig } = useConfig()
  const vscode = useVSCode()
  const [gitInstalled, setGitInstalled] = createSignal<boolean | null>(null)
  const [runtime, setRuntime] = createSignal<"bun" | "nodejs">("nodejs")
  const [availableTerminals, setAvailableTerminals] = createSignal<AvailableTerminalInfo[]>([])
  const [platform, setPlatform] = createSignal<string>("")
  const [downloading, setDownloading] = createSignal(false)

  onMount(() => {
    vscode.postMessage({ type: "checkGitInstalled" })
    // Load runtime from VS Code config
    vscode.postMessage({ type: "getRuntime" })
    // Load available terminals
    vscode.postMessage({ type: "getAvailableTerminals" })
  })

  const unsubMsg = vscode.onMessage((msg: ExtensionMessage) => {
    if (msg.type === "gitInstalledResult") {
      setGitInstalled(msg.installed)
    }
    if (msg.type === "shellPathResolved") {
      if (msg.path) {
        const normalized = msg.path.replace(/\\/g, "/")
        // Avoid marking dirty if config already has this value (e.g. Select re-fired on config load)
        if (normalized === (config().shell ?? "")) return
        updateConfig({ shell: normalized })
      } else {
        showToast({
          variant: "error",
          title: "未找到 Shell 路径",
          description: `无法解析 ${msg.name} 的安装路径，请手动在配置文件中设置`,
        })
      }
    }
    if (msg.type === "runtimeResult") {
      setRuntime(msg.runtime)
    }
    if (msg.type === "availableTerminalsResult") {
      setAvailableTerminals(msg.terminals)
      setPlatform(msg.platform ?? "")
    }
    if (msg.type === "psBashDownloadResult") {
      setDownloading(false)
      if (msg.ok && msg.path) {
        showToast({ variant: "success", title: "ps-bash 下载完成", description: `${msg.path}，可在下方列表中点击填入路径` })
        vscode.postMessage({ type: "getAvailableTerminals" })
      } else {
        showToast({ variant: "error", title: "ps-bash 下载失败", description: msg.error ?? "未知错误，请检查内网连通性后重试" })
      }
    }
  })
  onCleanup(unsubMsg)

  const currentShell = createMemo(() => config().shell ?? "")

  const handleShellInput = (e: Event) => {
    const target = e.target as HTMLInputElement
    const value = target.value.trim()
    updateConfig({ shell: value || undefined })
  }

  const handleTerminalClick = (term: AvailableTerminalInfo) => {
    updateConfig({ shell: term.path })
  }

  const psBashInstalled = createMemo(() => availableTerminals().some((term) => term.name === "ps-bash"))

  const handleDownload = () => {
    setDownloading(true)
    vscode.postMessage({ type: "downloadPsBash" })
  }


  const currentRuntime = (): SelectOption | undefined => {
    return RUNTIME_OPTIONS.find((opt) => opt.value === runtime())
  }

  const handleRuntimeChange = (option: SelectOption | undefined) => {
    const value = option?.value as "bun" | "nodejs" | undefined
    if (!value || value === runtime()) return

    vscode.postMessage({ type: "changeRuntime", runtime: value })
    showToast({
      variant: "success",
      title: "运行时切换中",
      description: `正在切换到 ${value === "bun" ? "Bun" : "Node.js"} 运行时并重启 CLI...`,
    })
  }

  return (
    <div>
      {/* testagent_change: npm源已在后端强制配置，前端不再展示 */}
      <Card style={{ "margin-bottom": "12px" }}>
        <SettingsRow
          title="后端服务运行时"
          description={`选择后端运行时 (当前: ${runtime() === "bun" ? "Bun" : "Node.js"})`}
        >
          <Select
            options={RUNTIME_OPTIONS}
            current={currentRuntime()}
            value={(opt) => opt.value}
            label={(opt) => opt.label}
            onSelect={handleRuntimeChange}
            variant="secondary"
            size="small"
            triggerVariant="settings"
          />
        </SettingsRow>

        {/* testagent_change start - disable plugin toggle from UI
        <SettingsRow title="插件功能" description="关闭后插件系统将被禁用，所有插件功能将无法使用">
          <Switch
            checked={config().plugin_enable !== false}
            onChange={(checked) => updateConfig({ plugin_enable: checked })}
            hideLabel
          />
        </SettingsRow>
        testagent_change end */}

        <SettingsRow title="终端 Shell" description="输入 agent 使用的默认终端路径，或点击下方列表中的项快速填入">
          <div style={{ display: "flex", "flex-direction": "column", gap: "6px", "min-width": "360px", "width": "100%" }}>
            <input
              type="text"
              value={currentShell()}
              onInput={handleShellInput}
              placeholder="例如: /bin/bash 或 C:/Windows/System32/cmd.exe"
              style={{
                width: "100%",
                padding: "6px 10px",
                border: "1px solid var(--vscode-input-border, #ccc)",
                "border-radius": "4px",
                background: "var(--vscode-input-background, #fff)",
                color: "var(--vscode-input-foreground, #000)",
                "font-size": "13px",
                "box-sizing": "border-box",
              }}
            />
          </div>
        </SettingsRow>

        {/* testagent_change start - 全局 LLM 流式 chunk 超时设置 */}
        <SettingsRow
          title="LLM 流式超时（秒）"
          description="流式响应超过该时长没有新数据将中断本次请求并报错重试，避免会话无限卡在“撰写回复”；默认 300 秒，填 0 表示关闭"
        >
          <div style={{ display: "flex", "align-items": "center", gap: "6px", width: "120px" }}>
            <TextField
              type="number"
              min="0"
              step="10"
              value={String(Math.floor((config().chunk_timeout ?? 300_000) / 1000))}
              onChange={(value) => {
                const raw = value.trim()
                if (!raw) return
                const sec = Number(raw)
                if (!Number.isFinite(sec) || sec < 0) return
                updateConfig({ chunk_timeout: Math.floor(sec * 1000) })
              }}
              hideLabel
              label="LLM 流式超时（秒）"
            />
            <span style={{ color: "var(--text-weak-base, var(--vscode-descriptionForeground))" }}>秒</span>
          </div>
        </SettingsRow>
        {/* testagent_change end */}

        <Show when={platform() === "win32"}>
          <SettingsRow title="ps-bash Shell" description="AI 写的命令多是 Linux 风格，在 Windows 默认终端里常会报错；用ps-bash兼容解决">
            <Button
              variant="secondary"
              size="small"
              disabled={downloading() || psBashInstalled()}
              onClick={handleDownload}
            >
              {psBashInstalled() ? "ps-bash 已安装" : downloading() ? "正在下载 ps-bash..." : "下载 ps-bash"}
            </Button>
          </SettingsRow>
        </Show>
        <Show when={availableTerminals().length > 0}>
          <div style={{ "margin": "10px 10px" }}>
            <div style={{ "font-size": "12px", color: "var(--vscode-descriptionForeground, #888)", "margin-bottom": "4px" }}>
              系统可用终端（点击行填入路径）:
            </div>
            <div style={{
              border: "1px solid var(--vscode-editorWidget-border, #ccc)",
              "border-radius": "4px",
              "overflow": "hidden",
            }}>
              <For each={availableTerminals()}>
                {(term, index) => (
                  <div
                    onClick={() => handleTerminalClick(term)}
                    style={{
                      display: "flex",
                      "align-items": "center",
                      padding: "6px 10px",
                      "font-size": "12px",
                      cursor: "pointer",
                      background: index() % 2 === 0
                        ? "var(--vscode-list-hoverBackground, transparent)"
                        : "transparent",
                      "border-bottom": index() < availableTerminals().length - 1
                        ? "1px solid var(--vscode-editorWidget-border, #eee)"
                        : "none",
                    }}
                    onMouseEnter={(e) => {
                      (e.currentTarget as HTMLElement).style.background = "var(--vscode-list-hoverBackground, #e8e8e8)"
                    }}
                    onMouseLeave={(e) => {
                      (e.currentTarget as HTMLElement).style.background = index() % 2 === 0
                        ? "var(--vscode-list-hoverBackground, transparent)"
                        : "transparent"
                    }}
                  >
                    <span style={{ "font-weight": "600", "min-width": "80px", "margin-right": "8px" }}>{term.name}</span>
                    <span style={{ color: "var(--vscode-textLink-foreground, #06c)", "word-break": "break-all" }}>{term.path}</span>
                  </div>
                )}
              </For>
            </div>
          </div>
        </Show>
      </Card>
    </div>
  )
}

export default NormalSetting
