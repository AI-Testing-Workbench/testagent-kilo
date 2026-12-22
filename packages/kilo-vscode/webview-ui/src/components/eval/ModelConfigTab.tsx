/**
 * Registered models for EvalScope / SkillsBench jobs.
 * Keys stay on the scheduler; this page never reads chat provider secrets.
 */

import Table from "./Table"
import { Component, For, Show, createSignal, onCleanup, onMount } from "solid-js"
import { Button } from "@kilocode/kilo-ui/button"
import { Dialog } from "@kilocode/kilo-ui/dialog"
import { useDialog } from "@kilocode/kilo-ui/context/dialog"
import { showToast } from "@kilocode/kilo-ui/toast"
import { useLanguage } from "../../context/language"
import { useVSCode } from "../../context/vscode"
import { formatDate } from "../../utils/date"
import type { EvalModelCfg, ExtensionMessage } from "../../types/messages"

interface FormProps {
  item?: EvalModelCfg
  onClose: () => void
  onSaved: () => void
}

const ModelForm: Component<FormProps> = (props) => {
  const language = useLanguage()
  const vscode = useVSCode()
  const [name, setName] = createSignal(props.item?.name ?? "")
  const [mid, setMid] = createSignal(props.item?.modelId ?? "")
  const [url, setUrl] = createSignal(props.item?.apiUrl ?? "")
  const [key, setKey] = createSignal("")
  const [fail, setFail] = createSignal("")
  const [busy, setBusy] = createSignal(false)

  const unsub = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type !== "evalModelCfgSaved") return
    if (!busy()) return
    setBusy(false)
    if (!message.ok) {
      setFail(message.message || language.t("eval.models.saveFailed"))
      return
    }
    props.onSaved()
  })

  onCleanup(unsub)

  const save = () => {
    const title = name().trim()
    const model = mid().trim()
    const api = url().trim()
    if (!title) {
      setFail(language.t("eval.models.needName"))
      return
    }
    if (!model) {
      setFail(language.t("eval.models.needId"))
      return
    }
    if (!api) {
      setFail(language.t("eval.models.needUrl"))
      return
    }
    setFail("")
    setBusy(true)
    vscode.postMessage({
      type: "saveEvalModelCfg",
      id: props.item?.id,
      name: title,
      modelId: model,
      apiUrl: api,
      apiKey: key().trim() || undefined,
    })
  }

  return (
    <Dialog
      title={language.t(props.item ? "eval.models.form.edit" : "eval.models.form.create")}
      class="eval-dialog"
      size="large"
      fit
    >
      <div class="eval-form">
        <label class="eval-field">
          <span class="eval-label">{language.t("eval.models.name")}</span>
          <input
            class="eval-input"
            type="text"
            maxlength={128}
            value={name()}
            onInput={(event) => setName(event.currentTarget.value)}
          />
        </label>
        <label class="eval-field">
          <span class="eval-label">{language.t("eval.models.modelId")}</span>
          <input
            class="eval-input"
            type="text"
            maxlength={255}
            placeholder="qwen3-32b"
            value={mid()}
            onInput={(event) => setMid(event.currentTarget.value)}
          />
        </label>
        <label class="eval-field">
          <span class="eval-label">{language.t("eval.models.apiUrl")}</span>
          <input
            class="eval-input"
            type="text"
            maxlength={512}
            placeholder="https://api.example.com/v1"
            value={url()}
            onInput={(event) => setUrl(event.currentTarget.value)}
          />
        </label>
        <label class="eval-field">
          <span class="eval-label">{language.t("eval.models.apiKey")}</span>
          <input
            class="eval-input"
            type="password"
            maxlength={512}
            placeholder={props.item?.hasKey ? language.t("eval.models.apiKey.keep") : ""}
            value={key()}
            onInput={(event) => setKey(event.currentTarget.value)}
          />
          <span class="eval-hint">{language.t("eval.models.apiKey.hint")}</span>
        </label>
        <Show when={fail()}>
          <div class="eval-form-error">{fail()}</div>
        </Show>
        <div class="dialog-confirm-actions">
          <Button variant="ghost" size="large" onClick={() => props.onClose()}>
            {language.t("common.cancel")}
          </Button>
          <Button variant="primary" size="large" disabled={busy()} onClick={save}>
            {language.t("eval.schedule.submit")}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

const ModelConfigTab: Component = () => {
  const language = useLanguage()
  const vscode = useVSCode()
  const dialog = useDialog()
  const [rows, setRows] = createSignal<EvalModelCfg[]>([])
  const [busy, setBusy] = createSignal(true)

  const load = () => {
    setBusy(true)
    vscode.postMessage({ type: "requestEvalModelCfgs" })
  }

  const unsub = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type === "evalModelCfgsLoaded") {
      setRows(message.items)
      setBusy(false)
      if (message.message) {
        showToast({ variant: "error", title: language.t("eval.models.loadFailed"), description: message.message })
      }
      return
    }
    if (message.type === "evalModelCfgSaved") {
      if (!message.ok) return
      showToast({ variant: "success", title: language.t("eval.models.saved") })
      const item = message.item
      if (!item) {
        load()
        return
      }
      setRows((curr) => {
        if (curr.every((row) => row.id !== item.id)) return [item, ...curr]
        return curr.map((row) => (row.id === item.id ? item : row))
      })
      return
    }
    if (message.type !== "evalModelCfgDeleted") return
    if (!message.ok) {
      showToast({
        variant: "error",
        title: language.t("eval.models.deleteFailed"),
        description: message.message,
      })
      return
    }
    setRows((curr) => curr.filter((row) => row.id !== message.id))
    showToast({ variant: "success", title: language.t("eval.models.deleted") })
  })

  onCleanup(unsub)
  onMount(load)

  const edit = (item?: EvalModelCfg) => {
    dialog.show(() => (
      <ModelForm
        item={item}
        onClose={() => dialog.close()}
        onSaved={() => {
          dialog.close()
          load()
        }}
      />
    ))
  }

  const drop = (item: EvalModelCfg) => {
    dialog.show(() => (
      <Dialog title={language.t("eval.models.delete.title")} fit>
        <div class="dialog-confirm-body">
          <span>{language.t("eval.models.delete.confirm", { name: item.name })}</span>
          <div class="dialog-confirm-actions">
            <Button variant="ghost" size="large" onClick={() => dialog.close()}>
              {language.t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              size="large"
              onClick={() => {
                vscode.postMessage({ type: "deleteEvalModelCfg", id: item.id })
                dialog.close()
              }}
            >
              {language.t("eval.datasets.delete")}
            </Button>
          </div>
        </div>
      </Dialog>
    ))
  }

  return (
    <div class="eval-datasets">
      <div class="eval-toolbar">
        <div class="eval-toolbar-copy">
          <div class="eval-toolbar-title">{language.t("eval.tab.models")}</div>
          <div class="eval-muted">{language.t("eval.models.hint")}</div>
        </div>
        <Button size="small" onClick={() => edit()}>
          {language.t("eval.models.create")}
        </Button>
      </div>
      <div class="eval-table-wrap">
        <Show when={busy()}>
          <div class="eval-view-empty">{language.t("common.loading")}</div>
        </Show>
        <Show when={!busy() && rows().length === 0}>
          <div class="eval-view-empty">{language.t("eval.models.empty")}</div>
        </Show>
        <Show when={!busy() && rows().length > 0}>
          <Table
            name="configs"
            columns={[
              { label: language.t("eval.models.name"), width: 170 },
              { label: language.t("eval.models.modelId"), width: 210 },
              { label: language.t("eval.models.apiUrl"), width: 260 },
              { label: language.t("eval.models.hasKey"), width: 105 },
              { label: language.t("eval.datasets.time"), width: 186 },
              { label: language.t("eval.datasets.actions"), width: 170 },
            ]}
          >
            <tbody>
              <For each={rows()}>
                {(item) => (
                  <tr>
                    <td>
                      <div class="eval-task">{item.name}</div>
                    </td>
                    <td class="eval-muted">{item.modelId}</td>
                    <td class="eval-muted">{item.apiUrl}</td>
                    <td>
                      <span class={item.hasKey ? "eval-tag eval-tag--on" : "eval-tag eval-tag--off"}>
                        {language.t(item.hasKey ? "eval.models.hasKey.yes" : "eval.models.hasKey.no")}
                      </span>
                    </td>
                    <td>{item.createdAt ? formatDate(item.createdAt) : "—"}</td>
                    <td>
                      <div class="eval-actions">
                        <button type="button" class="eval-action" onClick={() => edit(item)}>
                          {language.t("eval.models.edit")}
                        </button>
                        <button type="button" class="eval-action eval-action--danger" onClick={() => drop(item)}>
                          {language.t("eval.datasets.delete")}
                        </button>
                      </div>
                    </td>
                  </tr>
                )}
              </For>
            </tbody>
          </Table>
        </Show>
      </div>
    </div>
  )
}

export default ModelConfigTab
