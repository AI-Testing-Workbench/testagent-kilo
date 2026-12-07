/**
 * EvalView
 * Evaluation page. Dataset, schedule, model scores, and agent scores.
 */

import { Component, For, Show, createSignal } from "solid-js"
import { useLanguage } from "../../context/language"
import DatasetTab from "./DatasetTab"
import ScheduleTab from "./ScheduleTab"
import ModelTab from "./ModelTab"
import AgentTab from "./AgentTab"
import CollectTab from "./CollectTab"
import "./eval.css"

type Tab = "collect" | "datasets" | "schedule" | "results" | "agent"

const TABS: { id: Tab; key: string }[] = [
  { id: "collect", key: "eval.tab.collect" },
  { id: "datasets", key: "eval.tab.datasets" },
  { id: "schedule", key: "eval.tab.schedule" },
  { id: "results", key: "eval.tab.results" },
  { id: "agent", key: "eval.tab.agent" },
]

const EvalView: Component = () => {
  const language = useLanguage()
  const [tab, setTab] = createSignal<Tab>("datasets")

  return (
    <div class="eval-view">
      <div class="eval-view-header">
        <h2 class="eval-view-title">{language.t("eval.title")}</h2>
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
        <Show when={tab() === "schedule"}>
          <ScheduleTab />
        </Show>
        <Show when={tab() === "results"}>
          <ModelTab />
        </Show>
        <Show when={tab() === "agent"}>
          <AgentTab />
        </Show>
        <Show when={tab() === "collect"}>
          <CollectTab />
        </Show>
      </div>
    </div>
  )
}

export default EvalView
