import { For, Show, createMemo, createSignal, onCleanup, onMount, type Component } from "solid-js"
import { Button } from "@kilocode/kilo-ui/button"
import { Dialog } from "@kilocode/kilo-ui/dialog"
import { useLanguage } from "../../context/language"
import { useVSCode } from "../../context/vscode"
import type { EvalModelHistory, EvalModelReport } from "../../../../src/shared/eval-suite"
import TrendChart from "./TrendChart"

const ModelTrend: Component<{
  model: EvalModelReport
  source: "real" | "mock"
  dataset?: string
  close: () => void
}> = (props) => {
  const language = useLanguage()
  const vscode = useVSCode()
  const [data, setData] = createSignal<EvalModelHistory>()
  const [dataset, setDataset] = createSignal(props.dataset || "")
  const [busy, setBusy] = createSignal(true)
  const [error, setError] = createSignal("")
  const request = { token: "" }
  const load = () => {
    request.token = crypto.randomUUID()
    setBusy(true)
    setError("")
    vscode.postMessage({
      type: "requestEvalModelHistory", token: request.token, source: props.source,
      modelId: props.model.id, provider: props.model.provider,
    })
  }
  onCleanup(vscode.onMessage((message) => {
    if (message.type !== "evalModelHistoryLoaded" || message.token !== request.token) return
    setBusy(false)
    setError(message.message || "")
    setData(message.history)
  }))
  onMount(load)
  const datasets = createMemo(() => data()?.datasets || [])
  const selected = createMemo(() => datasets().filter((row) => !dataset() || row.id === dataset()))
  return (
    <Dialog title={props.model.name + " · " + language.t("eval.trend.title")} class="eval-dialog eval-trend-dialog" size="large" fit>
      <div class="eval-trend-content">
        <div class="eval-toolbar">
          <div>
            <code>{props.model.provider} / {props.model.id}</code>
            <div class="eval-muted">{language.t(props.source === "mock" ? "eval.trend.mock" : "eval.trend.hint")}</div>
          </div>
          <div class="eval-toolbar-controls">
            <label class="eval-inline">
              <span>{language.t("eval.datasets.name")}</span>
              <select class="eval-input eval-input--fit" value={dataset()} onChange={(event) => setDataset(event.currentTarget.value)}>
                <option value="">{language.t("eval.trend.all")}</option>
                <For each={datasets()}>{(row) => <option value={row.id}>{row.name}</option>}</For>
              </select>
            </label>
            <Button size="small" disabled={busy()} onClick={load}>{language.t("eval.batch.refresh")}</Button>
          </div>
        </div>
        <Show when={error()}><div class="eval-import-error">{error()}</div></Show>
        <Show when={busy()}><div class="eval-view-empty">{language.t("common.loading")}</div></Show>
        <Show when={!busy() && data()}>
          <div class="eval-muted">{language.t("eval.trend.count", { count: data()!.points.length })}</div>
          <Show when={data()!.points.length > 0} fallback={<div class="eval-view-empty">{language.t("eval.trend.empty")}</div>}>
            <TrendChart points={data()!.points} datasets={selected()} />
          </Show>
        </Show>
        <div class="dialog-confirm-actions">
          <Button onClick={props.close}>{language.t("common.close")}</Button>
        </div>
      </div>
    </Dialog>
  )
}

export default ModelTrend
