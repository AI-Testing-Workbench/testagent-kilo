import { For, Show, createSignal, onCleanup, type ParentComponent } from "solid-js"
import { Button } from "@kilocode/kilo-ui/button"
import { useLanguage } from "../../context/language"
import { useVSCode } from "../../context/vscode"
import type { ExtensionMessage } from "../../types/messages"

const BatchImport: ParentComponent<{ limit: number; image: string; created: (id: string) => void }> = (props) => {
  const language = useLanguage()
  const vscode = useVSCode()
  const now = new Date()
  const day = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
  const [from, setFrom] = createSignal(day + "T00:00:00")
  const [until, setUntil] = createSignal(day + "T23:59:59")
  const [kind, setKind] = createSignal("")
  const [configured, setConfigured] = createSignal(false)
  const [error, setError] = createSignal("")
  const [sending, setSending] = createSignal(false)
  const state = { token: "" }

  function request() {
    const start = Date.parse(from())
    const end = Date.parse(until()) + 999
    if (!(start <= end)) return setError(language.t("eval.batch.invalid"))
    if (!Number.isInteger(props.limit) || props.limit < 1 || props.limit > 2147483647)
      return setError(language.t("eval.collect.import.needLimit"))
    state.token = crypto.randomUUID()
    setSending(true)
    setError("")
    vscode.postMessage({
      type: "evalBatch",
      token: state.token,
      filters: { start, end, configured: configured(), containerType: kind(), maxMessages: props.limit, image: props.image },
    })
  }

  const unsubscribe = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type !== "evalBatchLoaded" || message.token !== state.token) return
    setSending(false)
    if (!message.batch) return setError(message.message || language.t("eval.collect.import.loadFailed"))
    if (message.batch.id) props.created(message.batch.id)
  })
  onCleanup(unsubscribe)

  return (
    <section class="eval-import">
      <div class="eval-muted">{language.t("eval.batch.hint")}</div>
      <div class="eval-import-row">
        <label class="eval-field">
          <span class="eval-label">{language.t("eval.batch.start")}</span>
          <input type="datetime-local" class="eval-input" step="1" value={from()} onInput={(e) => setFrom(e.currentTarget.value)} />
        </label>
        <label class="eval-field">
          <span class="eval-label">{language.t("eval.batch.end")}</span>
          <input type="datetime-local" class="eval-input" step="1" value={until()} onInput={(e) => setUntil(e.currentTarget.value)} />
        </label>
        <label class="eval-field">
          <span class="eval-label">{language.t("eval.batch.type")}</span>
          <select class="eval-input" onChange={(e) => setKind(e.currentTarget.value)}>
            <option value="">{language.t("eval.batch.all")}</option>
            <For each={["testagent_cloud", "testagent_cloud_chrome", "autotest_cloud", "evaluation_cloud"]}>
              {(type) => <option value={type}>{type}</option>}
            </For>
          </select>
        </label>
        <label class="eval-field">
          <span class="eval-label">{language.t("eval.batch.gitee")}</span>
          <select class="eval-input" onChange={(e) => setConfigured(e.currentTarget.value === "yes")}>
            <option value="no">{language.t("eval.batch.no")}</option>
            <option value="yes">{language.t("eval.batch.yes")}</option>
          </select>
        </label>
        {props.children}
        <Button size="small" disabled={sending()} onClick={request}>
          {language.t("eval.collect.import.submit")}
        </Button>
      </div>
      <Show when={error()}><div class="eval-import-error">{error()}</div></Show>
      <div class="eval-muted">{language.t("eval.history.submitHint")}</div>
    </section>
  )
}

export default BatchImport
