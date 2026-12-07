/**
 * Detail of one built-in nightly schedule.
 * EvalScope lists classified text datasets. SkillsBench lists the eight domains.
 */

import { Component, For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { Button } from "@kilocode/kilo-ui/button"
import { showToast } from "@kilocode/kilo-ui/toast"
import { useLanguage } from "../../context/language"
import { useProvider } from "../../context/provider"
import { useVSCode } from "../../context/vscode"
import { KILO_GATEWAY_ID, isSmall } from "../shared/model-selector-utils"
import { EVAL_CRON, EVAL_DATASETS, EVAL_KINDS } from "../../../../src/shared/eval-suite"
import { AGENT_DOMAINS } from "../../../../src/shared/eval-agent"
import type { ExtensionMessage } from "../../types/messages"

interface Props {
  suite: "evalscope" | "skillsbench"
  onBack: () => void
  onSaved: () => void
}

const BuiltinTab: Component<Props> = (props) => {
  const language = useLanguage()
  const vscode = useVSCode()
  const provider = useProvider()
  const [picked, setPicked] = createSignal<string[]>([])
  const [seeded, setSeeded] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  const bench = () => props.suite === "skillsbench"

  const rows = createMemo(() => {
    const on = provider.connected()
    return provider.models().filter((item) => {
      if (isSmall(item)) return false
      if (on.includes(item.providerID)) return true
      if (item.providerID !== KILO_GATEWAY_ID) return false
      return provider.providers()[item.providerID]?.source === "config"
    })
  })

  const token = (providerId: string, modelId: string) => `${providerId}/${modelId}`

  createEffect(() => {
    if (seeded()) return
    const list = rows()
    if (list.length === 0) return
    setPicked(list.map((item) => token(item.providerID, item.id)))
    setSeeded(true)
  })

  const unsub = vscode.onMessage((message: ExtensionMessage) => {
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

  const toggle = (id: string) => {
    setPicked((curr) => {
      if (curr.includes(id) && curr.length === 1) return curr
      if (curr.includes(id)) return curr.filter((row) => row !== id)
      return [...curr, id]
    })
  }

  const kind = (id: (typeof EVAL_KINDS)[number]["id"]) => {
    const hit = EVAL_KINDS.find((row) => row.id === id)
    if (!hit) return id
    return language.t(hit.key)
  }

  const save = () => {
    const list = rows().filter((item) => picked().includes(token(item.providerID, item.id)))
    if (list.length === 0) {
      showToast({ variant: "error", title: language.t("eval.schedule.needModels") })
      return
    }
    setBusy(true)
    vscode.postMessage({
      type: "saveEvalJob",
      suite: bench() ? "skillsbench" : "builtin",
      datasetIds: bench() ? AGENT_DOMAINS.map((item) => item.id) : EVAL_DATASETS.map((item) => item.id),
      modelIds: list.map((item) => token(item.providerID, item.id)),
      modelNames: list.map((item) => item.name || item.id),
      mode: "later",
      cron: EVAL_CRON,
    })
  }

  return (
    <div class="eval-builtin">
      <div class="eval-toolbar">
        <div>
          <button type="button" class="eval-action eval-back" onClick={props.onBack}>
            {language.t("common.goBack")}
          </button>
          <div class="eval-toolbar-title">
            {language.t(bench() ? "eval.schedule.suite.skillsbench" : "eval.schedule.suite.evalscope")}
          </div>
          <div class="eval-muted">
            {language.t(bench() ? "eval.schedule.skillsbench.hint" : "eval.schedule.builtin.hint")}
          </div>
        </div>
        <Button size="small" disabled={busy() || rows().length === 0} onClick={save}>
          {language.t("eval.schedule.builtin.submit")}
        </Button>
      </div>

      <div class="eval-builtin-grid">
        <section class="eval-builtin-pane">
          <div class="eval-toolbar-title">
            {language.t(bench() ? "eval.schedule.domain" : "eval.schedule.datasets")}
          </div>
          <div class="eval-table-wrap">
            <table class="eval-table">
              <thead>
                <tr>
                  <th>{language.t(bench() ? "eval.schedule.domain" : "eval.datasets.type")}</th>
                  <th>{language.t(bench() ? "eval.schedule.domain.id" : "eval.datasets.name")}</th>
                </tr>
              </thead>
              <tbody>
                <Show when={!bench()}>
                  <For each={EVAL_DATASETS}>
                    {(item) => (
                      <tr>
                        <td class="eval-muted">{kind(item.kind)}</td>
                        <td>
                          <div class="eval-task">{item.name}</div>
                        </td>
                      </tr>
                    )}
                  </For>
                </Show>
                <Show when={bench()}>
                  <For each={AGENT_DOMAINS}>
                    {(item) => (
                      <tr>
                        <td>
                          <div class="eval-task">{language.t(item.key)}</div>
                        </td>
                        <td class="eval-muted">{item.id}</td>
                      </tr>
                    )}
                  </For>
                </Show>
              </tbody>
            </table>
          </div>
        </section>

        <section class="eval-builtin-pane">
          <div class="eval-toolbar-title">{language.t("eval.schedule.model")}</div>
          <div class="eval-muted eval-builtin-cron">{language.t("eval.schedule.builtin.cron")}</div>
          <Show when={rows().length === 0}>
            <div class="eval-view-empty">{language.t("eval.schedule.models.empty")}</div>
          </Show>
          <Show when={rows().length > 0}>
            <div class="eval-pick-list eval-pick-list--tall">
              <For each={rows()}>
                {(item) => {
                  const id = token(item.providerID, item.id)
                  return (
                    <label class="eval-pick-row">
                      <input type="checkbox" checked={picked().includes(id)} onChange={() => toggle(id)} />
                      <span class="eval-pick-name">{item.name || item.id}</span>
                      <span class="eval-muted">{item.providerName || item.providerID}</span>
                    </label>
                  )
                }}
              </For>
            </div>
          </Show>
        </section>
      </div>
    </div>
  )
}

export default BuiltinTab
