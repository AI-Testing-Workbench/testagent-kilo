/**
 * EvalView
 * Evaluation page. Dataset, schedule, model scores, and agent scores.
 */

import { Component, For, Show, createSignal } from "solid-js"
import { Button } from "@kilocode/kilo-ui/button"
import { useLanguage } from "../../context/language"
import DatasetTab from "./DatasetTab"
import ScheduleTab from "./ScheduleTab"
import ModelTab from "./ModelTab"
import AgentTab from "./AgentTab"
import CollectTab from "./CollectTab"
import ModelConfigTab from "./ModelConfigTab"
import "./eval.css"

type Tab = "collect" | "datasets" | "models" | "schedule" | "results" | "agent"

const TABS: { id: Tab; key: string }[] = [
  { id: "collect", key: "eval.tab.collect" },
  { id: "datasets", key: "eval.tab.datasets" },
  { id: "models", key: "eval.tab.models" },
  { id: "schedule", key: "eval.tab.schedule" },
  { id: "results", key: "eval.tab.results" },
  { id: "agent", key: "eval.tab.agent" },
]

const EvalView: Component<{ analyze: (data: unknown) => void; assistant: () => void; preparing: boolean }> = (props) => {
  const language = useLanguage()
  const [source, setSource] = createSignal<"real" | "mock">("real")
  const [tab, setTab] = createSignal<Tab>("datasets")

  return (
    <div class="eval-view">
      <div class="eval-view-header">
        <div class="eval-toolbar">
          <h2 class="eval-view-title">{language.t("eval.title")}</h2>
          <Button size="small" disabled={props.preparing} onClick={props.assistant}>{language.t("eval.assistant.open")}</Button>
          <Show when={tab() === "results" || tab() === "agent"}>
            <Button size="small" onClick={() => setSource(source() === "real" ? "mock" : "real")}>
              {language.t(source() === "real" ? "eval.source.real" : "eval.source.mock")}
            </Button>
          </Show>
        </div>
        <div class="eval-view-tabs">
          <For each={TABS}>
            {(item) => (
              <button
                type="button"
                class="eval-tab-btn"
                classList={{ "eval-tab-btn--active": tab() === item.id }}
                onClick={() => setTab(item.id)}
              >
                {language.t(item.key)}
              </button>
            )}
          </For>
        </div>
      </div>
      <div class="eval-view-content">
        <Show when={tab() === "datasets"}>
          <DatasetTab onOpenSchedule={() => setTab("schedule")} />
        </Show>
        <Show when={tab() === "models"}>
          <ModelConfigTab />
        </Show>
        <Show when={tab() === "schedule"}>
          <ScheduleTab />
        </Show>
        <Show when={tab() === "results"}>
          <Show when={source()} keyed>{(value) => <ModelTab source={value} analyze={props.analyze} />}</Show>
        </Show>
        <Show when={tab() === "agent"}>
          <AgentTab source={source()} analyze={props.analyze} />
        </Show>
        <Show when={tab() === "collect"}>
          <CollectTab />
        </Show>
      </div>
    </div>
  )
}

export default EvalView
