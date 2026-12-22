import { Show, createSignal, onCleanup, type Component } from "solid-js"
import { Button } from "@kilocode/kilo-ui/button"
import { Dialog } from "@kilocode/kilo-ui/dialog"
import { useDialog } from "@kilocode/kilo-ui/context/dialog"
import { showToast } from "@kilocode/kilo-ui/toast"
import { useLanguage } from "../../context/language"
import { useVSCode } from "../../context/vscode"
import type { EvalRemoval } from "../../../../src/shared/eval-suite"

const [hidden, setHidden] = createSignal(new Set<string>())
export const omitted = (key: string) => hidden().has(key)

type Props = {
  description: string
  detail: string
  target: EvalRemoval | string[]
  disabled?: boolean
}

export function useRemoval(refresh: () => void) {
  const language = useLanguage()
  const dialog = useDialog()
  const vscode = useVSCode()
  const [pending, setPending] = createSignal("")
  const success = () => showToast({ variant: "success", title: language.t("eval.remove.done") })
  onCleanup(vscode.onMessage((message) => {
    if (message.type !== "evalResultDeleted" || message.token !== pending()) return
    setPending("")
    if (!message.ok) {
      showToast({ variant: "error", title: language.t("eval.remove.failed"), description: message.message })
      return
    }
    success()
    refresh()
  }))

  const Remove: Component<Props> = (props) => {
    const confirm = () => {
      const target = props.target
      const detail = props.detail
      const description = props.description
      const submit = () => {
        dialog.close()
        if (Array.isArray(target)) {
          setHidden((prev) => new Set([...prev, ...target]))
          success()
          return
        }
        const token = crypto.randomUUID()
        setPending(token)
        vscode.postMessage({ type: "deleteEvalResult", token, target })
      }
      dialog.show(() => (
        <Dialog title={language.t("eval.remove.title")} fit>
          <div class="dialog-confirm-body">
            <span>{description}</span>
            <code class="eval-removal-detail">{detail}</code>
            <Show when={Array.isArray(target)}>
              <span class="eval-muted">{language.t("eval.remove.mock")}</span>
            </Show>
            <div class="dialog-confirm-actions">
              <Button variant="ghost" size="large" onClick={() => dialog.close()}>{language.t("common.cancel")}</Button>
              <Button variant="primary" size="large" onClick={submit}>{language.t("eval.datasets.delete")}</Button>
            </div>
          </div>
        </Dialog>
      ))
    }
    return (
      <button type="button" class="eval-action eval-action--danger" disabled={props.disabled || !!pending()} onClick={confirm}>
        {language.t("eval.datasets.delete")}
      </button>
    )
  }
  return Remove
}
