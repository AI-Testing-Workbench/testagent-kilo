/**
 * Dataset lists for the evaluation scheduler.
 * 测试领域 keeps collected traces; SkillsBench / EvalScope are public sets.
 */

import Table from "./Table"
import { Component, For, Show, createEffect, createSignal, onCleanup } from "solid-js"
import { Button } from "@kilocode/kilo-ui/button"
import { Dialog } from "@kilocode/kilo-ui/dialog"
import { useDialog } from "@kilocode/kilo-ui/context/dialog"
import { showToast } from "@kilocode/kilo-ui/toast"
import { useLanguage } from "../../context/language"
import { useVSCode } from "../../context/vscode"
import { formatDate } from "../../utils/date"
import type { EvalSet, ExtensionMessage } from "../../types/messages"
import ScheduleForm from "./ScheduleForm"

type Source = "trace" | "skillsbench" | "evalscope"
type Pane = "view" | "review"
type Kind = "view" | "review" | "skillsbench" | "evalscope"

const SOURCES: { id: Source; key: string }[] = [
  { id: "trace", key: "eval.datasets.source.trace" },
  { id: "skillsbench", key: "eval.datasets.source.skillsbench" },
  { id: "evalscope", key: "eval.datasets.source.evalscope" },
]

const PANES: { id: Pane; key: string }[] = [
  { id: "view", key: "eval.datasets.view" },
  { id: "review", key: "eval.datasets.review" },
]

interface Props {
  onOpenSchedule?: () => void
}

const DatasetTab: Component<Props> = (props) => {
  const language = useLanguage()
  const vscode = useVSCode()
  const dialog = useDialog()
  const [source, setSource] = createSignal<Source>("trace")
  const [pane, setPane] = createSignal<Pane>("view")
  const [category, setCategory] = createSignal<"replay" | "business">("replay")
  const [rows, setRows] = createSignal<EvalSet[]>([])
  const [busy, setBusy] = createSignal(true)
  const [picked, setPicked] = createSignal<string[]>([])

  const kind = (): Kind => {
    const current = source()
    if (current !== "trace") return current
    if (category() === "replay") return "view"
    return pane()
  }

  const unsub = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type === "evalDatasetsLoaded") {
      if (message.kind !== kind()) return
      setRows(source() === "trace" ? message.items.filter((item) => item.id.startsWith("business-") === (category() === "business")) : message.items)
      setBusy(false)
      if (message.message) {
        showToast({ variant: "error", title: language.t("eval.datasets.loadFailed"), description: message.message })
      }
      return
    }
    if (message.type !== "evalDatasetDeleted" && message.type !== "evalDatasetReviewed") return
    if (!message.ok) {
      showToast({
        variant: "error",
        title: language.t(message.type === "evalDatasetReviewed" ? "eval.datasets.approveFailed" : "eval.datasets.deleteFailed"),
        description: message.message,
      })
      return
    }
    setRows((curr) => curr.filter((row) => row.id !== message.id))
    setPicked((curr) => curr.filter((id) => id !== message.id))
  })

  onCleanup(unsub)

  createEffect(() => {
    const next = kind()
    category()
    setBusy(true)
    setRows([])
    setPicked([])
    vscode.postMessage({ type: "requestEvalDatasets", kind: next })
  })

  const name = (item: EvalSet) => item.title || item.skillName || language.t("eval.datasets.untitled")

  const when = (item: EvalSet) => {
    if (!item.createdAt) return "—"
    return formatDate(item.createdAt)
  }

  const observe = (item: EvalSet) => {
    if (!item.sessionId) {
      showToast({ variant: "error", title: language.t("eval.datasets.observe.missing") })
      return
    }
    vscode.postMessage({
      type: "openBeeEyes",
      userId: item.userId ?? "",
      sessionId: item.sessionId,
    })
  }

  const showSkill = (item: EvalSet) => {
    const body = item.skillContent?.trim() ?? ""
    dialog.show(() => (
      <Dialog title={item.skillName || language.t("eval.datasets.skill.title")} class="eval-dialog" size="large" fit>
        <div class="eval-skill-dialog">
          <Show when={body} fallback={<div class="eval-skill-empty">{language.t("eval.datasets.skill.empty")}</div>}>
            <pre class="eval-skill-body">{body}</pre>
          </Show>
          <div class="dialog-confirm-actions">
            <Button variant="primary" size="large" onClick={() => dialog.close()}>
              {language.t("common.close")}
            </Button>
          </div>
        </div>
      </Dialog>
    ))
  }

  const showDetail = (item: EvalSet) => {
    const body = item.detail?.trim() || item.skillContent?.trim() || ""
    dialog.show(() => (
      <Dialog title={name(item)} class="eval-dialog" size="large" fit>
        <div class="eval-skill-dialog">
          <Show when={body} fallback={<div class="eval-skill-empty">{language.t("eval.datasets.detail.empty")}</div>}>
            <pre class="eval-skill-body">{body}</pre>
          </Show>
          <div class="dialog-confirm-actions">
            <Button variant="primary" size="large" onClick={() => dialog.close()}>
              {language.t("common.close")}
            </Button>
          </div>
        </div>
      </Dialog>
    ))
  }

  const drop = (item: EvalSet) => {
    dialog.show(() => (
      <Dialog title={language.t("eval.datasets.delete.title")} fit>
        <div class="dialog-confirm-body">
          <span>{language.t("eval.datasets.delete.confirm", { name: name(item) })}</span>
          <div class="dialog-confirm-actions">
            <Button variant="ghost" size="large" onClick={() => dialog.close()}>
              {language.t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              size="large"
              onClick={() => {
                vscode.postMessage({ type: "deleteEvalDataset", id: item.id })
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

  const pass = (item: EvalSet) => {
    dialog.show(() => (
      <Dialog title={language.t("eval.datasets.approve.title")} fit>
        <div class="dialog-confirm-body">
          <span>{language.t("eval.datasets.approve.confirm", { name: name(item) })}</span>
          <div class="dialog-confirm-actions">
            <Button variant="ghost" size="large" onClick={() => dialog.close()}>
              {language.t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              size="large"
              onClick={() => {
                vscode.postMessage({ type: "reviewEvalDataset", id: item.id, action: "approve" })
                dialog.close()
              }}
            >
              {language.t("eval.datasets.approve")}
            </Button>
          </div>
        </div>
      </Dialog>
    ))
  }

  const runnable = (item: EvalSet) => !item.id.startsWith("business-")
  const eligible = () => rows().filter(runnable)

  const toggle = (id: string) => {
    setPicked((curr) => {
      if (curr.includes(id)) return curr.filter((row) => row !== id)
      return [...curr, id]
    })
  }

  const toggleAll = () => {
    if (eligible().length > 0 && eligible().every((row) => picked().includes(row.id))) {
      setPicked([])
      return
    }
    setPicked(eligible().map((row) => row.id))
  }

  const start = () => {
    const items = rows().filter((row) => picked().includes(row.id))
    if (items.length === 0) return
    dialog.show(() => (
      <ScheduleForm
        items={items}
        pick={false}
        onClose={() => dialog.close()}
        onSaved={() => {
          dialog.close()
          setPicked([])
          props.onOpenSchedule?.()
        }}
      />
    ))
  }

  return (
    <div class="eval-datasets">
      <div class="eval-subtabs">
        <For each={SOURCES}>
          {(item) => (
            <button
              type="button"
              class="eval-subtab"
              classList={{ "eval-subtab--active": source() === item.id }}
              onClick={() => setSource(item.id)}
            >
              {language.t(item.key)}
            </button>
          )}
        </For>
      </div>
      <Show when={source() === "trace"}>
        <div class="eval-subtabs eval-subtabs--nested">
          <button type="button" class="eval-subtab" classList={{ "eval-subtab--active": category() === "replay" }} onClick={() => setCategory("replay")}>{language.t("eval.datasets.category.replay")}</button>
          <button type="button" class="eval-subtab" classList={{ "eval-subtab--active": category() === "business" }} onClick={() => setCategory("business")}>{language.t("eval.datasets.category.business")}</button>
        </div>
        <Show when={category() === "business"}>
          <div class="eval-subtabs eval-subtabs--nested">
            <For each={PANES}>
              {(item) => (
                <button
                  type="button"
                  class="eval-subtab"
                  classList={{ "eval-subtab--active": pane() === item.id }}
                  onClick={() => setPane(item.id)}
                >
                  {language.t(item.key)}
                </button>
              )}
            </For>
          </div>
        </Show>
      </Show>
      <Show when={!busy() && rows().length > 0 && kind() !== "review" && (source() !== "trace" || eligible().length > 0)}>
        <div class="eval-toolbar">
          <span>{language.t("eval.datasets.picked", { count: String(picked().length) })}</span>
          <Button size="small" disabled={picked().length === 0} onClick={start}>
            {language.t("eval.schedule.start")}
          </Button>
        </div>
      </Show>
      <div class="eval-table-wrap">
        <Show when={busy()}>
          <div class="eval-view-empty">{language.t("common.loading")}</div>
        </Show>
        <Show when={!busy() && rows().length === 0}>
          <div class="eval-view-empty">
            <div>{language.t("eval.datasets.empty")}</div>
          </div>
        </Show>
        <Show when={!busy() && rows().length > 0 && source() === "trace"}>
          <Table
            name={category() === "replay" ? "trace-replay" : "trace-business"}
            check={kind() !== "review" && eligible().length > 0 && (
              <input
                type="checkbox"
                checked={eligible().length > 0 && eligible().every((row) => picked().includes(row.id))}
                onChange={toggleAll}
              />
            )}
            columns={[
              { label: language.t("eval.datasets.task"), width: 270 },
              { label: language.t(category() === "replay" ? "eval.datasets.replayType" : "eval.datasets.skill"), width: 150 },
              ...(category() === "replay" ? [
                { label: language.t("eval.datasets.nodes"), width: 90 },
                { label: language.t("eval.datasets.tools"), width: 92 },
              ] : []),
              { label: language.t("eval.datasets.user"), width: 155 },
              ...(category() === "business" ? [{ label: language.t("eval.datasets.providers"), width: 140 }] : []),
              { label: language.t("eval.datasets.time"), width: 186 },
              { label: language.t("eval.datasets.actions"), width: 175 },
            ]}
          >
            <tbody>
              <For each={rows()}>
                {(item) => (
                  <tr>
                    {kind() !== "review" && eligible().length > 0 ? (
                      <td class="eval-check">
                        <input
                          type="checkbox"
                          checked={picked().includes(item.id)}
                          disabled={!runnable(item)}
                          onChange={() => toggle(item.id)}
                        />
                      </td>
                    ) : null}
                    <td>
                      <div class="eval-task">{name(item)}</div>
                    </td>
                    <td>
                      <Show when={item.skillName} fallback={<span class="eval-muted">—</span>}>
                        {item.skillName}
                      </Show>
                    </td>
                    <Show when={category() === "replay"}>
                      <td>{item.nodeCount ?? "—"}</td>
                      <td>{item.toolCount ?? "—"}</td>
                    </Show>
                    <td>
                      <Show when={item.userId} fallback={<span class="eval-muted">—</span>}>
                        {item.userId}
                      </Show>
                    </td>
                    <Show when={category() === "business"}>
                      <td>
                        <Show
                          when={item.hasProviders}
                          fallback={<span class="eval-muted">{language.t("eval.datasets.providers.missing")}</span>}
                        >
                          {language.t("eval.datasets.providers.ready")}
                        </Show>
                      </td>
                    </Show>
                    <td>{when(item)}</td>
                    <td>
                      <div class="eval-row-actions">
                        <Show when={category() === "business" && (item.skillName || item.skillContent)}>
                          <button type="button" class="eval-action" onClick={() => showSkill(item)}>
                            {language.t("eval.datasets.skill.view")}
                          </button>
                        </Show>
                        <button type="button" class="eval-action" onClick={() => observe(item)}>
                          {language.t("eval.datasets.observe")}
                        </button>
                        <Show when={kind() === "review"}>
                          <button type="button" class="eval-action" onClick={() => pass(item)}>
                            {language.t("eval.datasets.approve")}
                          </button>
                        </Show>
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
        <Show when={!busy() && rows().length > 0 && source() === "skillsbench"}>
          <Table
            name="skillsbench"
            check={(
              <input
                type="checkbox"
                checked={rows().length > 0 && rows().every((row) => picked().includes(row.id))}
                onChange={toggleAll}
              />
            )}
            columns={[
              { label: language.t("eval.datasets.task"), width: 270 },
              { label: language.t("eval.datasets.domain"), width: 160 },
              { label: language.t("eval.datasets.skill"), width: 200 },
              { label: language.t("eval.datasets.actions"), width: 150 },
            ]}
          >
            <tbody>
              <For each={rows()}>
                {(item) => (
                  <tr>
                    <td class="eval-check">
                      <input
                        type="checkbox"
                        checked={picked().includes(item.id)}
                        onChange={() => toggle(item.id)}
                      />
                    </td>
                    <td>
                      <div class="eval-task">{name(item)}</div>
                    </td>
                    <td>{item.domain || "—"}</td>
                    <td>
                      <Show when={item.skillName} fallback={<span class="eval-muted">—</span>}>
                        {item.skillName}
                      </Show>
                    </td>
                    <td>
                      <div class="eval-row-actions">
                        <button type="button" class="eval-action" onClick={() => showDetail(item)}>
                          {language.t("eval.datasets.detail")}
                        </button>
                        <Show when={item.skillName || item.skillContent}>
                          <button type="button" class="eval-action" onClick={() => showSkill(item)}>
                            {language.t("eval.datasets.skill.view")}
                          </button>
                        </Show>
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
        <Show when={!busy() && rows().length > 0 && source() === "evalscope"}>
          <Table
            name="evalscope"
            check={(
              <input
                type="checkbox"
                checked={rows().length > 0 && rows().every((row) => picked().includes(row.id))}
                onChange={toggleAll}
              />
            )}
            columns={[
              { label: language.t("eval.datasets.task"), width: 260 },
              { label: language.t("eval.datasets.subset"), width: 210 },
              { label: language.t("eval.datasets.scale"), width: 120 },
              { label: language.t("eval.datasets.actions"), width: 150 },
            ]}
          >
            <tbody>
              <For each={rows()}>
                {(item) => (
                  <tr>
                    <td class="eval-check">
                      <input
                        type="checkbox"
                        checked={picked().includes(item.id)}
                        onChange={() => toggle(item.id)}
                      />
                    </td>
                    <td>
                      <div class="eval-task">{name(item)}</div>
                    </td>
                    <td>{item.domain || "—"}</td>
                    <td>{item.scale || "—"}</td>
                    <td>
                      <div class="eval-row-actions">
                        <button type="button" class="eval-action" onClick={() => showDetail(item)}>
                          {language.t("eval.datasets.detail")}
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

export default DatasetTab
