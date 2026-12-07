/**
 * Create or edit a session-manage collection rule.
 */

import { Component, Show, createSignal, onCleanup } from "solid-js"
import { Button } from "@kilocode/kilo-ui/button"
import { Dialog } from "@kilocode/kilo-ui/dialog"
import { useLanguage } from "../../context/language"
import { useVSCode } from "../../context/vscode"
import type { EvalRule, ExtensionMessage } from "../../types/messages"

interface Props {
  item?: EvalRule
  onClose: () => void
  onSaved: () => void
}

const CollectForm: Component<Props> = (props) => {
  const language = useLanguage()
  const vscode = useVSCode()
  const [name, setName] = createSignal(props.item?.name ?? "")
  const [pattern, setPattern] = createSignal(props.item?.pattern ?? "")
  const [note, setNote] = createSignal(props.item?.description ?? "")
  const [boxes, setBoxes] = createSignal(props.item?.sandboxIds ?? "")
  const [pace, setPace] = createSignal(String(props.item?.scheduleIerval ?? 0))
  const [live, setLive] = createSignal(props.item?.enabled !== false)
  const [fail, setFail] = createSignal("")
  const [busy, setBusy] = createSignal(false)

  const unsub = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type !== "evalRuleSaved") return
    if (!busy()) return
    setBusy(false)
    if (!message.ok) {
      setFail(message.message || language.t("eval.collect.saveFailed"))
      return
    }
    props.onSaved()
  })

  onCleanup(unsub)

  const save = (runNow: boolean) => {
    const title = name().trim()
    const regex = pattern()
    if (!title) {
      setFail(language.t("eval.collect.needName"))
      return
    }
    if (!regex) {
      setFail(language.t("eval.collect.needPattern"))
      return
    }
    const secs = Number(pace())
    if (!Number.isInteger(secs) || secs < 0 || secs > 86400) {
      setFail(language.t("eval.collect.needInterval"))
      return
    }
    setFail("")
    setBusy(true)
    vscode.postMessage({
      type: "saveEvalRule",
      id: props.item?.id,
      name: title,
      pattern: regex,
      description: note().trim(),
      sandboxIds: boxes().trim(),
      scheduleIerval: secs,
      enabled: live(),
      runNow: runNow && !props.item,
    })
  }

  return (
    <Dialog
      title={language.t(props.item ? "eval.collect.form.edit" : "eval.collect.form.create")}
      class="eval-dialog"
      size="large"
      fit
    >
      <div class="eval-form">
        <label class="eval-field">
          <span class="eval-label">{language.t("eval.collect.name")}</span>
          <input
            class="eval-input"
            type="text"
            maxlength={128}
            value={name()}
            onInput={(event) => setName(event.currentTarget.value)}
          />
        </label>

        <label class="eval-field">
          <span class="eval-label">{language.t("eval.collect.pattern")}</span>
          <textarea
            class="eval-input eval-textarea"
            rows={4}
            placeholder={language.t("eval.collect.pattern.placeholder")}
            value={pattern()}
            onInput={(event) => setPattern(event.currentTarget.value)}
          />
          <span class="eval-hint">{language.t("eval.collect.pattern.hint")}</span>
        </label>

        <label class="eval-field">
          <span class="eval-label">{language.t("eval.collect.description")}</span>
          <input
            class="eval-input"
            type="text"
            maxlength={512}
            value={note()}
            onInput={(event) => setNote(event.currentTarget.value)}
          />
        </label>

        <label class="eval-field">
          <span class="eval-label">{language.t("eval.collect.sandbox")}</span>
          <input
            class="eval-input"
            type="text"
            maxlength={1024}
            value={boxes()}
            onInput={(event) => setBoxes(event.currentTarget.value)}
          />
          <span class="eval-hint">{language.t("eval.collect.sandbox.hint")}</span>
        </label>

        <label class="eval-field">
          <span class="eval-label">{language.t("eval.collect.interval")}</span>
          <input
            class="eval-input"
            type="number"
            min={0}
            max={86400}
            step={1}
            value={pace()}
            onInput={(event) => setPace(event.currentTarget.value)}
          />
          <span class="eval-hint">{language.t("eval.collect.interval.hint")}</span>
        </label>

        <label class="eval-radio">
          <input type="checkbox" checked={live()} onChange={(event) => setLive(event.currentTarget.checked)} />
          {language.t("eval.collect.enabled")}
        </label>

        <Show when={fail()}>
          <div class="eval-form-error">{fail()}</div>
        </Show>

        <div class="dialog-confirm-actions">
          <Button variant="ghost" size="large" onClick={() => props.onClose()}>
            {language.t("common.cancel")}
          </Button>
          <Show when={!props.item}>
            <Button variant="secondary" size="large" disabled={busy() || !live()} onClick={() => save(true)}>
              {language.t("eval.collect.runNow")}
            </Button>
          </Show>
          <Button variant="primary" size="large" disabled={busy()} onClick={() => save(false)}>
            {language.t("eval.schedule.submit")}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

export default CollectForm
