import { Component, createSignal, onCleanup, Show } from "solid-js"
import { Button } from "@kilocode/kilo-ui/button"
import { Switch } from "@kilocode/kilo-ui/switch"
import { Select } from "@kilocode/kilo-ui/select"
import { Card } from "@kilocode/kilo-ui/card"
import { useVSCode } from "../../context/vscode"
import { useLanguage } from "../../context/language"
import type { ExtensionMessage } from "../../types/messages"
import SettingsRow from "./SettingsRow"

interface SoundOption {
  value: string
  labelKey: string
}

// testagent_change start - bundled attention sounds (mirrors upstream attention/sound.ts)
const groups = [
  { value: "alert", key: "alert", count: 10 },
  { value: "bip-bop", key: "bipbop", count: 10 },
  { value: "staplebops", key: "staplebops", count: 7 },
  { value: "nope", key: "nope", count: 12 },
  { value: "yup", key: "yup", count: 6 },
]

const SOUND_OPTIONS: SoundOption[] = [
  { value: "default", labelKey: "settings.notifications.sound.default" },
  { value: "system", labelKey: "settings.notifications.sound.system" },
  ...groups.flatMap((group) =>
    Array.from({ length: group.count }, (_, index) => {
      const suffix = String(index + 1).padStart(2, "0")
      return {
        value: `${group.value}-${suffix}`,
        labelKey: `sound.option.${group.key}${suffix}`,
      }
    }),
  ),
]
// testagent_change end

const NotificationsTab: Component = () => {
  const vscode = useVSCode()
  const language = useLanguage()
  const [zhAnswerNotify, setZhAnswerNotify] = createSignal(false) // testagent_change
  // testagent_change start - attention settings state
  const [enabled, setEnabled] = createSignal(false)
  const [workbench, setWorkbench] = createSignal(true)
  const [os, setOs] = createSignal(true)
  const [available, setAvailable] = createSignal(false)
  const [sound, setSound] = createSignal("default")
  const [testState, setTestState] = createSignal<"idle" | "testing" | "success" | "error">("idle")
  const [testError, setTestError] = createSignal<string>()
  // testagent_change end

  const unsubscribe = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type !== "notificationSettingsLoaded") {
      if (message.type === "osNotificationTestResult") {
        setTestState(message.ok ? "success" : "error")
        setTestError(message.error)
      }
      return
    }
    const s = message.settings
    setZhAnswerNotify(s.notifyZhAnswer ?? false) // testagent_change
    setEnabled(s.attentionEnabled)
    setWorkbench(s.attentionNotifications)
    setOs(s.attentionOSNotifications)
    setAvailable(s.osNotificationsAvailable)
    setSound(SOUND_OPTIONS.some((option) => option.value === s.attentionSound) ? s.attentionSound : "default")
  })

  onCleanup(unsubscribe)
  vscode.postMessage({ type: "requestNotificationSettings" })

  const save = (key: string, value: unknown) => {
    vscode.postMessage({ type: "updateSetting", key, value })
  }

  return (
    <div>
      <Card>
        {/* testagent_change start - 设置页「通知」菜单「招乎回答」开关 */}
        <SettingsRow
          title={language.t("settings.notifications.zhAnswer.title")}
          description={language.t("settings.notifications.zhAnswer.description")}
        >
          <Switch
            checked={zhAnswerNotify()}
            onChange={(checked) => {
              setZhAnswerNotify(checked)
              save("notifications.zhAnswer", checked)
            }}
            hideLabel
          >
            {language.t("settings.notifications.zhAnswer.title")}
          </Switch>
        </SettingsRow>
        {/* testagent_change end */}
        {/* testagent_change start - attention channels: workbench + OS toast */}
        <SettingsRow
          title={language.t("settings.notifications.workbench.title")}
          description={language.t("settings.notifications.workbench.description")}
        >
          <Switch
            checked={workbench()}
            onChange={(checked) => {
              setWorkbench(checked)
              save("attention.notifications", checked)
            }}
            hideLabel
          >
            {language.t("settings.notifications.workbench.title")}
          </Switch>
        </SettingsRow>
        <Show when={available()}>
          <SettingsRow
            title={language.t("settings.notifications.os.title")}
            description={language.t("settings.notifications.os.description")}
          >
            <div style={{ display: "flex", "flex-direction": "column", gap: "8px", "align-items": "flex-end" }}>
              <Switch
                checked={os()}
                onChange={(checked) => {
                  setOs(checked)
                  if (!checked) {
                    setTestState("idle")
                    setTestError(undefined)
                  }
                  save("attention.OSNotifications", checked)
                }}
                hideLabel
              >
                {language.t("settings.notifications.os.title")}
              </Switch>
              <Show when={os()}>
                <Button
                  variant="ghost"
                  size="small"
                  onClick={() => {
                    setTestState("testing")
                    setTestError(undefined)
                    vscode.postMessage({ type: "testOSNotification" })
                  }}
                >
                  {language.t("settings.notifications.testOS")}
                </Button>
                <Show when={testState() !== "idle"}>
                  <div
                    style={{
                      "font-size": "var(--kilo-font-size-12)",
                      color:
                        testState() === "error"
                          ? "var(--vscode-errorForeground)"
                          : testState() === "success"
                            ? "var(--vscode-testing-iconPassed, #89d185)"
                            : undefined,
                    }}
                  >
                    {testState() === "testing"
                      ? language.t("settings.notifications.testOS.testing")
                      : testState() === "success"
                        ? language.t("settings.notifications.testOS.success")
                        : `${language.t("settings.notifications.testOS.error")}${testError() ? `: ${testError()}` : ""}`}
                  </div>
                </Show>
              </Show>
            </div>
          </SettingsRow>
        </Show>
        <SettingsRow
          title={language.t("settings.notifications.enable.title")}
          description={language.t("settings.notifications.enable.description")}
        >
          <Switch
            checked={enabled()}
            onChange={(checked) => {
              setEnabled(checked)
              save("attention.enabled", checked)
            }}
            hideLabel
          >
            {language.t("settings.notifications.enable.title")}
          </Switch>
        </SettingsRow>
        <Show when={enabled()}>
          <SettingsRow
            title={language.t("settings.notifications.sounds")}
            description={language.t("settings.notifications.sound.description")}
            last
          >
            <div style={{ display: "flex", gap: "8px", "align-items": "center", "flex-wrap": "wrap" }}>
              <Select
                options={SOUND_OPTIONS}
                current={SOUND_OPTIONS.find((option) => option.value === sound())}
                value={(option) => option.value}
                label={(option) => language.t(option.labelKey)}
                onSelect={(option) => {
                  if (!option) return
                  setSound(option.value)
                  save("attention.sound", option.value)
                }}
                variant="secondary"
                size="small"
                triggerVariant="settings"
              />
              <Button
                variant="ghost"
                size="small"
                onClick={() => vscode.postMessage({ type: "testNotification", sound: sound() })}
              >
                {language.t("settings.notifications.testSound")}
              </Button>
            </div>
          </SettingsRow>
        </Show>
        {/* testagent_change end */}
      </Card>
    </div>
  )
}

export default NotificationsTab
