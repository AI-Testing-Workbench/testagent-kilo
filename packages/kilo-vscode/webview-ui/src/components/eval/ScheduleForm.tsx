/**
 * Create an evaluation job: datasets, model, immediate or scheduled run.
 */

import { Component, For, Show, createEffect, createSignal, onCleanup, onMount } from "solid-js"
import { Button } from "@kilocode/kilo-ui/button"
import { Dialog } from "@kilocode/kilo-ui/dialog"
import { showToast } from "@kilocode/kilo-ui/toast"
import { useLanguage } from "../../context/language"
import { useVSCode } from "../../context/vscode"
import type { EvalModel, EvalModelCfg, EvalSet, ExtensionMessage } from "../../types/messages"

interface Props {
  items: EvalSet[]
  pick: boolean
  onClose: () => void
  onSaved: () => void
}

const ScheduleForm: Component<Props> = (props) => {
  const language = useLanguage()
  const vscode = useVSCode()
  const [chat, setChat] = createSignal<EvalModel[]>([])
  const [cfgs, setCfgs] = createSignal<EvalModelCfg[]>([])
  const [catalog, setCatalog] = createSignal<EvalSet[]>(props.items)
  const [picked, setPicked] = createSignal(props.items.map((item) => item.id))
  const [modelId, setModelId] = createSignal("")
  const [mode, setMode] = createSignal<"now" | "later">("now")
  const [via, setVia] = createSignal<"time" | "cron">("time")
  const [at, setAt] = createSignal("")
  const [cron, setCron] = createSignal("")
  const [busy, setBusy] = createSignal(false)
  const [play, setPlay] = createSignal<"node" | "call">("node")
  const [images, setImages] = createSignal<string[]>([])
  const [image, setImage] = createSignal("")
  const [imageError, setImageError] = createSignal("")

  const domain = () => {
    const ids = picked()
    const rows = props.pick ? catalog() : props.items
    const selected = rows.filter((item) => ids.includes(item.id))
    return selected.length > 0 && selected.every((item) => item.kind !== "skillsbench" && item.kind !== "evalscope")
  }

  const models = () => (domain() ? chat() : cfgs())

  createEffect(() => {
    const list = models()
    if (list.some((item) => item.id === modelId())) return
    setModelId(list[0]?.id || "")
  })

  const unsub = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type === "evalImagesLoaded") {
      setImages(message.items)
      setImage(message.items[0] || "")
      setImageError(message.message || "")
      return
    }
    if (message.type === "evalModelsLoaded") {
      setChat(message.items)
      return
    }
    if (message.type === "evalModelCfgsLoaded") {
      setCfgs(message.items)
      if (message.message) {
        showToast({ variant: "error", title: language.t("eval.models.loadFailed"), description: message.message })
      }
      return
    }
    if (message.type === "evalCatalogLoaded") {
      setCatalog(message.items)
      if (message.message) {
        showToast({ variant: "error", title: language.t("eval.datasets.loadFailed"), description: message.message })
      }
      return
    }
    if (message.type !== "evalJobSaved") return
    setBusy(false)
    if (!message.ok) {
      showToast({
        variant: "error",
        title: language.t("eval.schedule.saveFailed"),
        description: message.message,
      })
      return
    }
    showToast({ variant: "success", title: language.t("eval.schedule.saved") })
    props.onSaved()
  })

  onCleanup(unsub)

  onMount(() => {
    vscode.postMessage({ type: "requestEvalModels" })
    vscode.postMessage({ type: "requestEvalImages" })
    vscode.postMessage({ type: "requestEvalModelCfgs" })
    if (props.pick) vscode.postMessage({ type: "requestEvalCatalog" })
  })

  const name = (item: EvalSet) => item.title || item.skillName || language.t("eval.datasets.untitled")

  const source = (item: EvalSet) => {
    if (item.kind === "skillsbench") return language.t("eval.datasets.source.skillsbench")
    if (item.kind === "evalscope") return language.t("eval.datasets.source.evalscope")
    return language.t("eval.datasets.source.trace")
  }

  const toggle = (id: string) => {
    setPicked((curr) => {
      if (curr.includes(id)) return curr.filter((row) => row !== id)
      return [...curr, id]
    })
  }

  const submit = () => {
    const ids = picked()
    if (ids.length === 0) {
      showToast({ variant: "error", title: language.t("eval.schedule.needDatasets") })
      return
    }
    if (!modelId()) {
      showToast({ variant: "error", title: language.t("eval.schedule.needModel") })
      return
    }
    if (domain() && play() === "node" && !image()) {
      showToast({ variant: "error", title: language.t("eval.schedule.image.required") })
      return
    }
    if (mode() === "later" && via() === "time" && !at()) {
      showToast({ variant: "error", title: language.t("eval.schedule.needTime") })
      return
    }
    if (mode() === "later" && via() === "cron" && !cron().trim()) {
      showToast({ variant: "error", title: language.t("eval.schedule.needCron") })
      return
    }
    setBusy(true)
    if (domain()) {
      vscode.postMessage({
        type: "saveEvalJob",
        datasetIds: ids,
        modelId: modelId(),
        modelIds: [modelId()],
        modelNames: [chat().find((item) => item.id === modelId())?.name || modelId()],
        mode: mode(),
        at: mode() === "later" && via() === "time" ? new Date(at()).toISOString() : undefined,
        cron: mode() === "later" && via() === "cron" ? cron().trim() : undefined,
        play: play(),
        image: play() === "node" ? image() : undefined,
      })
      return
    }
    vscode.postMessage({
      type: "saveEvalJob",
      datasetIds: ids,
      evalModelIds: [modelId()],
      mode: mode(),
      at: mode() === "later" && via() === "time" ? new Date(at()).toISOString() : undefined,
      cron: mode() === "later" && via() === "cron" ? cron().trim() : undefined,
    })
  }

  return (
    <Dialog title={language.t("eval.schedule.form.title")} class="eval-dialog" size="large" fit>
      <div class="eval-form">
        <label class="eval-field">
          <span class="eval-label">{language.t("eval.schedule.datasets")}</span>
          <Show
            when={props.pick}
            fallback={
              <ul class="eval-chip-list">
                <For each={props.items}>{(item) => <li class="eval-chip">{name(item)}</li>}</For>
              </ul>
            }
          >
            <div class="eval-pick-list">
              <For each={catalog()}>
                {(item) => (
                  <label class="eval-pick-row">
                    <input
                      type="checkbox"
                      checked={picked().includes(item.id)}
                      onChange={() => toggle(item.id)}
                    />
                    <span class="eval-pick-name">{name(item)}</span>
                    <span class="eval-muted">{source(item)}</span>
                  </label>
                )}
              </For>
            </div>
          </Show>
        </label>

        <label class="eval-field">
          <span class="eval-label">{language.t("eval.schedule.model")}</span>
          <Show
            when={models().length > 0}
            fallback={
              <div class="eval-muted">
                {language.t(domain() ? "eval.schedule.models.empty" : "eval.schedule.models.evalEmpty")}
              </div>
            }
          >
            <select class="eval-input" value={modelId()} onChange={(event) => setModelId(event.currentTarget.value)}>
              <For each={models()}>
                {(item) => (
                  <option value={item.id}>{"modelId" in item ? `${item.name} (${item.modelId})` : item.name}</option>
                )}
              </For>
            </select>
          </Show>
        </label>

        <Show when={domain() && play() === "node"}>
          <label class="eval-field">
            <span class="eval-label">{language.t("eval.schedule.image")}</span>
            <select class="eval-input" value={image()} onChange={(event) => setImage(event.currentTarget.value)}>
              <option value="">{language.t("eval.schedule.image.select")}</option>
              <For each={images()}>{(item) => <option value={item}>{item}</option>}</For>
            </select>
            <Show when={imageError()}><span class="eval-muted">{imageError()}</span></Show>
          </label>
        </Show>
        <Show when={domain()}>
          <fieldset class="eval-field">
            <legend class="eval-label">{language.t("eval.schedule.play")}</legend>
            <label class="eval-radio">
              <input type="radio" name="eval-play" checked={play() === "node"} onChange={() => setPlay("node")} />
              {language.t("eval.schedule.play.node")}
            </label>
            <label class="eval-radio">
              <input type="radio" name="eval-play" checked={play() === "call"} onChange={() => setPlay("call")} />
              {language.t("eval.schedule.play.call")}
            </label>
            <div class="eval-muted">{language.t("eval.schedule.play.hint")}</div>
          </fieldset>
        </Show>

        <fieldset class="eval-field">
          <legend class="eval-label">{language.t("eval.schedule.mode")}</legend>
          <label class="eval-radio">
            <input type="radio" name="eval-mode" checked={mode() === "now"} onChange={() => setMode("now")} />
            {language.t("eval.schedule.mode.now")}
          </label>
          <label class="eval-radio">
            <input type="radio" name="eval-mode" checked={mode() === "later"} onChange={() => setMode("later")} />
            {language.t("eval.schedule.mode.later")}
          </label>
        </fieldset>

        <Show when={mode() === "later"}>
          <fieldset class="eval-field">
            <legend class="eval-label">{language.t("eval.schedule.laterVia")}</legend>
            <label class="eval-radio">
              <input type="radio" name="eval-via" checked={via() === "time"} onChange={() => setVia("time")} />
              {language.t("eval.schedule.via.time")}
            </label>
            <label class="eval-radio">
              <input type="radio" name="eval-via" checked={via() === "cron"} onChange={() => setVia("cron")} />
              {language.t("eval.schedule.via.cron")}
            </label>
          </fieldset>
          <Show when={via() === "time"}>
            <label class="eval-field">
              <span class="eval-label">{language.t("eval.schedule.at")}</span>
              <input
                class="eval-input"
                type="datetime-local"
                value={at()}
                onInput={(event) => setAt(event.currentTarget.value)}
              />
            </label>
          </Show>
          <Show when={via() === "cron"}>
            <label class="eval-field">
              <span class="eval-label">{language.t("eval.schedule.cron")}</span>
              <input
                class="eval-input"
                type="text"
                placeholder="0 2 * * *"
                value={cron()}
                onInput={(event) => setCron(event.currentTarget.value)}
              />
            </label>
          </Show>
        </Show>

        <div class="dialog-confirm-actions">
          <Button variant="ghost" size="large" onClick={() => props.onClose()}>
            {language.t("common.cancel")}
          </Button>
          <Button variant="primary" size="large" disabled={busy() || models().length === 0} onClick={submit}>
            {language.t("eval.schedule.submit")}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

export default ScheduleForm
