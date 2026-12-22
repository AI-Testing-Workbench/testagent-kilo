import { Component, For, Show, createSignal, onCleanup, onMount } from "solid-js"
import { Button } from "@kilocode/kilo-ui/button"
import { showToast } from "@kilocode/kilo-ui/toast"
import { useLanguage } from "../../context/language"
import { useVSCode } from "../../context/vscode"
import { EVAL_CRON, EVAL_DATASETS, EVAL_KINDS } from "../../../../src/shared/eval-suite"
import type { EvalJob, EvalModel, EvalModelCfg, EvalSet, ExtensionMessage } from "../../types/messages"

interface Props {
  suite: "evalscope" | "skillsbench" | "tools" | "business"
  job?: EvalJob
  onBack: () => void
  onSaved: () => void
}

function local(value?: string) {
  if (!value) return ""
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ""
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 19)
}

const BuiltinTab: Component<Props> = (props) => {
  const language = useLanguage()
  const vscode = useVSCode()
  const job = props.job
  const bench = props.suite === "skillsbench"
  const domain = props.suite === "tools" || props.suite === "business"
  const title = language.t(domain ? (props.suite === "tools" ? "eval.builtin.tools" : "eval.builtin.business") : bench ? "eval.schedule.suite.skillsbench" : "eval.schedule.suite.evalscope")
  const [name, setName] = createSignal(job?.name || title)
  const [rows, setRows] = createSignal<EvalModelCfg[]>([])
  const [chat, setChat] = createSignal<EvalModel[]>([])
  const [images, setImages] = createSignal<string[]>([])
  const [image, setImage] = createSignal(job?.image || "")
  const [picked, setPicked] = createSignal<string[]>([])
  const [missing, setMissing] = createSignal<string[]>([])
  const [plan, setPlan] = createSignal(job?.at ? "at" : job?.mode === "now" ? "now" : "cron")
  const [cron, setCron] = createSignal<string>(job?.cron || EVAL_CRON)
  const [at, setAt] = createSignal(local(job?.at))
  const [busy, setBusy] = createSignal(false)
  const [loading, setLoading] = createSignal(bench || domain)
  const [catalog, setCatalog] = createSignal<EvalSet[]>(bench || domain ? [] : EVAL_DATASETS.map((item) => ({
    id: item.id,
    title: item.name,
    domain: language.t(EVAL_KINDS.find((kind) => kind.id === item.kind)!.key),
  })))
  const [ids, setIds] = createSignal(job?.datasetIds || catalog().map((item) => item.id))
  const items = () => {
    const list = catalog()
    const known = new Set(list.map((item) => item.id))
    const extra = job?.datasetIds.flatMap((id, index) => known.has(id) ? [] : [{ id, title: job.datasetNames[index] || id }])
    return list.concat(extra || [])
  }

  const error = (title: string, description?: string) => showToast({ variant: "error", title, description })
  const unsub = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type === "evalImagesLoaded") {
      setImages(message.items)
      if (message.message) error(language.t("eval.schedule.image"), message.message)
      return
    }
    if (message.type === "evalModelsLoaded" && domain) {
      setChat(message.items)
      if (!job) setPicked(message.items.map((item) => item.id))
      else {
        const wanted = (job.models || []).map((model) => model.provider ? `${model.provider}/${model.id}` : model.id)
        setPicked(wanted.filter((id) => message.items.some((item) => item.id === id)))
        setMissing(wanted.filter((id) => !message.items.some((item) => item.id === id)))
      }
      return
    }
    if (message.type === "evalDatasetsLoaded" && message.kind === "view" && domain && loading()) {
      const list = message.items.filter((item) => props.suite === "business" ? item.id.startsWith("business-") : !item.id.startsWith("business-"))
      setLoading(false)
      setCatalog(list)
      if (!job) setIds(list.map((item) => item.id))
      if (message.message) error(language.t("eval.datasets.loadFailed"), message.message)
      return
    }
    if (message.type === "evalDatasetsLoaded" && message.kind === "skillsbench" && loading()) {
      setLoading(false)
      setCatalog(message.items)
      if (!job) setIds(message.items.map((item) => item.id))
      if (message.message) error(language.t("eval.datasets.loadFailed"), message.message)
      return
    }
    if (message.type === "evalModelCfgsLoaded" && !domain) {
      setRows(message.items)
      if (message.message) error(language.t("eval.models.loadFailed"), message.message)
      if (!job) {
        setPicked(message.items.map((item) => item.id))
        return
      }
      const absent: string[] = []
      const selected = job.models?.flatMap((model) => {
        const matches = message.items.filter((item) => model.configId
          ? item.id === model.configId
          : item.modelId === model.id && item.name === model.name && (!model.apiUrl || model.apiUrl === item.apiUrl))
        if (matches.length === 1) return [matches[0].id]
        absent.push(model.name || model.id)
        return []
      })
      setPicked(selected || [])
      setMissing(absent)
      return
    }
    if (message.type !== "evalJobSaved" || !busy()) return
    setBusy(false)
    if (!message.ok) return error(language.t("eval.schedule.saveFailed"), message.message)
    showToast({ variant: "success", title: language.t("eval.schedule.saved") })
    props.onSaved()
  })

  onCleanup(unsub)
  onMount(() => {
    if (domain) {
      vscode.postMessage({ type: "requestEvalModels" })
      vscode.postMessage({ type: "requestEvalDatasets", kind: "view" })
      if (props.suite === "tools") vscode.postMessage({ type: "requestEvalImages" })
      return
    }
    vscode.postMessage({ type: "requestEvalModelCfgs" })
    if (bench) vscode.postMessage({ type: "requestEvalDatasets", kind: "skillsbench" })
  })

  const toggle = (list: string[], id: string) => list.includes(id) ? list.filter((v) => v !== id) : [...list, id]
  const save = () => {
    if (!name().trim()) return error(language.t("eval.builtin.needName"))
    if (!ids().length) return error(language.t("eval.schedule.needDatasets"))
    if (!picked().length) return error(language.t("eval.schedule.needModels"))
    if (props.suite === "tools" && !image().trim()) return error(language.t("eval.schedule.image.required"))
    if (plan() === "cron" && !cron().trim()) return error(language.t("eval.schedule.needCron"))
    if (plan() === "at" && !(Date.parse(at()) > Date.now())) return error(language.t("eval.builtin.future"))
    setBusy(true)
    vscode.postMessage({
      type: "saveEvalJob",
      id: job?.id,
      name: name().trim(),
      suite: domain ? "domain" : bench ? "skillsbench" : "builtin",
      datasetIds: ids(),
      evalModelIds: domain ? undefined : picked(),
      modelIds: domain ? picked() : undefined,
      modelNames: domain ? picked().map((id) => chat().find((item) => item.id === id)?.name || id) : undefined,
      play: domain ? (props.suite === "tools" ? "node" : "call") : undefined,
      image: props.suite === "tools" ? image() : undefined,
      mode: plan() === "now" ? "now" : "later",
      at: plan() === "at" ? new Date(at()).toISOString() : undefined,
      cron: plan() === "cron" ? cron().trim() : undefined,
    })
  }

  return (
    <div class="eval-builtin">
      <div class="eval-toolbar">
        <div>
          <button type="button" class="eval-action eval-back" disabled={busy()} onClick={props.onBack}>
            {language.t("common.goBack")}
          </button>
          <div class="eval-toolbar-title">{language.t(job ? "eval.builtin.edit" : "eval.builtin.add")} · {title}</div>
        </div>
        <Button size="small" disabled={busy() || loading() || !(domain ? chat().length : rows().length)} onClick={save}>
          {language.t(!job && plan() === "now" ? "eval.builtin.run" : "eval.schedule.submit")}
        </Button>
      </div>
      <div class="eval-import-row eval-builtin-cron">
        <Show when={props.suite === "tools"}>
          <label class="eval-field">
            <span class="eval-label">{language.t("eval.schedule.image")}</span>
            <select class="eval-input" value={image()} onChange={(e) => setImage(e.currentTarget.value)}>
              <option value="">{language.t("eval.schedule.image.select")}</option>
              <Show when={image() && !images().includes(image())}><option value={image()}>{image()}</option></Show>
              <For each={images()}>{(item) => <option value={item}>{item}</option>}</For>
            </select>
          </label>
        </Show>
        <label class="eval-field">
          <span class="eval-label">{language.t("eval.builtin.name")}</span>
          <input class="eval-input" maxlength={128} value={name()} onInput={(e) => setName(e.currentTarget.value)} />
        </label>
        <label class="eval-field">
          <span class="eval-label">{language.t("eval.schedule.when")}</span>
          <select class="eval-input" value={plan()} onChange={(e) => setPlan(e.currentTarget.value)}>
            <option value="cron">{language.t("eval.schedule.via.cron")}</option>
            <option value="at">{language.t("eval.schedule.via.time")}</option>
            <option value="now">{language.t(job ? "eval.builtin.manual" : "eval.schedule.mode.now")}</option>
          </select>
        </label>
        <Show when={plan() === "cron"}>
          <label class="eval-field">
            <span class="eval-label">{language.t("eval.schedule.cron")}</span>
            <input class="eval-input" value={cron()} onInput={(e) => setCron(e.currentTarget.value)} />
          </label>
        </Show>
        <Show when={plan() === "at"}>
          <label class="eval-field">
            <span class="eval-label">{language.t("eval.schedule.via.time")}</span>
            <input class="eval-input" type="datetime-local" step="1" value={at()} onInput={(e) => setAt(e.currentTarget.value)} />
          </label>
        </Show>
      </div>
      <div class="eval-builtin-grid">
        <section class="eval-builtin-pane">
          <div class="eval-toolbar-title">
            <input type="checkbox" checked={ids().length > 0 && ids().length === items().length}
              onChange={(e) => setIds(e.currentTarget.checked ? items().map((item) => item.id) : [])} />
            {language.t("eval.schedule.datasets")} ({ids().length}/{items().length})
          </div>
          <Show when={loading()}>{language.t("common.loading")}</Show>
          <Show when={!loading() && !items().length}>{language.t("eval.schedule.needDatasets")}</Show>
          <div class="eval-pick-list eval-pick-list--tall">
            <For each={items()}>{(item) => (
              <label class="eval-pick-row" title={item.id}>
                <input type="checkbox" checked={ids().includes(item.id)} onChange={() => setIds(toggle(ids(), item.id))} />
                <span class="eval-pick-name">{item.title || item.skillName || item.id}</span>
                <span class="eval-muted">{item.domain}</span>
              </label>
            )}</For>
          </div>
        </section>
        <section class="eval-builtin-pane">
          <div class="eval-toolbar-title">{language.t("eval.schedule.model")} ({picked().length}/{domain ? chat().length : rows().length})</div>
          <Show when={missing().length}>
            <div class="eval-import-error eval-builtin-cron">{language.t("eval.builtin.missing")} {missing().join("、")}</div>
          </Show>
          <Show when={domain ? !chat().length : !rows().length}>
            <div class="eval-view-empty">{language.t("eval.schedule.models.evalEmpty")}</div>
          </Show>
          <div class="eval-pick-list eval-pick-list--tall">
            <For each={domain ? chat() : rows()}>{(item) => (
              <label class="eval-pick-row">
                <input type="checkbox" checked={picked().includes(item.id)} onChange={() => setPicked(toggle(picked(), item.id))} />
                <span class="eval-pick-name">{item.name}</span>
                <span class="eval-muted">{"modelId" in item ? String(item.modelId) : item.id}</span>
              </label>
            )}</For>
          </div>
        </section>
      </div>
    </div>
  )
}

export default BuiltinTab
