/**
 * QuestionDock component
 * Displays question requests from the AI assistant inline above the prompt input.
 * Uses kilo-ui's DockPrompt component for proper surface styling.
 */

import { For, Show, createMemo, createEffect } from "solid-js"
import type { Component } from "solid-js"
import { createStore } from "solid-js/store"
import { Button } from "@kilocode/kilo-ui/button"
import { Icon } from "@kilocode/kilo-ui/icon"
import { Markdown } from "@kilocode/kilo-ui/markdown" // testagent_change
import { useData } from "@kilocode/kilo-ui/context/data" // testagent_change
import { extractFilePathFromHref } from "@kilocode/kilo-ui/file-path" // testagent_change
import { useSession } from "../../context/session"
import { useLanguage } from "../../context/language"
import { useVSCode } from "../../context/vscode" // testagent_change
import type { QuestionRequest } from "../../types/messages"
import {
  pickOutcome,
  resolveOptimisticQuestionAgent,
  resolveSelectedQuestionMode,
  toggleIndex,
  tr,
} from "./question-dock-utils"

export const QuestionDock: Component<{ request: QuestionRequest }> = (props) => {
  const session = useSession()
  const language = useLanguage()
  const data = useData() // testagent_change
  const vscode = useVSCode() // testagent_change

  const questions = createMemo(() => props.request.questions)
  const single = createMemo(() => questions().length === 1 && questions()[0]?.multiple !== true)

  const [store, setStore] = createStore({
    tab: 0,
    sel: [] as number[][],
    customs: [] as string[][],
    custom: [] as string[],
    editing: false,
    sending: false,
    collapsed: false,
  })

  let root!: HTMLDivElement
  let prevAgent: string | undefined

  // Reset sending state and roll back the optimistic agent change on error
  createEffect(() => {
    if (session.questionErrors().has(props.request.id)) {
      setStore("sending", false)
      if (prevAgent !== undefined) {
        session.selectAgent(prevAgent)
        prevAgent = undefined
      }
    }
  })

  const question = createMemo(() => questions()[store.tab])
  const confirm = createMemo(() => !single() && store.tab === questions().length)
  const options = createMemo(() => question()?.options ?? [])
  const input = createMemo(() => store.custom[store.tab] ?? "")
  const multi = createMemo(() => question()?.multiple === true)
  const customPicked = createMemo(() => {
    if (!multi() && store.editing) return true
    const value = input()
    if (!value) return false
    return (store.customs[store.tab] ?? []).includes(value)
  })

  // testagent_change start
  const clickMarkdown = (e: MouseEvent) => {
    const target = e.target
    if (!(target instanceof HTMLElement)) return
    const anchor = target.closest("a.external-link") as HTMLAnchorElement | null
    if (!anchor) return
    
    const href = anchor.getAttribute("href")
    if (!href) return
    
    // Always prevent default to avoid navigation in webview
    e.preventDefault()
    
    // Check if it's a file path
    const file = extractFilePathFromHref(href)
    if (file && data.openFile) {
      data.openFile(file)
      return
    }
    
    // For URLs, open in external browser
    if (href.includes("://")) {
      vscode.postMessage({
        type: "openExternal",
        url: href,
      })
    }
  }
  // testagent_change end

  const total = createMemo(() => questions().length)
  const last = createMemo(() => store.tab >= total() - 1)

  // Wire-format labels for a question: selected option indices mapped back to labels,
  // followed by submitted custom answers. Selection is tracked by index so duplicate
  // labels stay independent; the reply wire keeps the canonical label strings.
  const labels = (i: number): string[] => {
    const opts = questions()[i]?.options ?? []
    return [...(store.sel[i] ?? []).map((index) => opts[index]?.label ?? ""), ...(store.customs[i] ?? [])]
  }

  const answered = (i: number) => labels(i).length > 0

  const summary = createMemo(() => {
    const n = Math.min(store.tab + 1, total())
    return language.t("question.summary", { n, total: total() })
  })

  // Localized view of the current question. The wire-format `label` is preserved for reply
  // matching; only the display text goes through `tr()`.
  //
  // translateOption returns accessor functions, not plain strings. SolidJS runs the <For>
  // child callback in an untracked scope (via mapArray), so reading `language.t(...)` once
  // at construction would freeze translations at the first render. Accessors force every
  // JSX read to happen inside the binding's tracking scope, so switching the sidebar
  // language while a question dock is visible re-renders the option labels.
  const questionText = createMemo(() => tr(language.t, question()?.questionKey, question()?.question ?? ""))
  const translateOption = (opt: {
    label: string
    description?: string
    labelKey?: string
    descriptionKey?: string
  }) => ({
    label: () => tr(language.t, opt.labelKey, opt.label),
    description: () => (opt.description ? tr(language.t, opt.descriptionKey, opt.description) : ""),
  })

  const focusPrompt = () => requestAnimationFrame(() => window.dispatchEvent(new Event("focusPrompt")))

  const reply = (answers: string[][]) => {
    if (store.sending) return
    setStore("sending", true)
    session.replyToQuestion(props.request.id, answers)
    focusPrompt()
    // prevAgent is intentionally left set until either questionError (rollback)
    // or the question is dismissed (success — the question unmounts, so no cleanup needed)
  }

  const reject = () => {
    if (store.sending) return
    setStore("sending", true)
    session.rejectQuestion(props.request.id)
    focusPrompt()
  }

  const submit = () => {
    reply(questions().map((_, i) => labels(i)))
  }

  const back = () => {
    if (store.sending || store.tab <= 0) return
    setStore("tab", store.tab - 1)
    setStore("editing", false)
  }

  const syncAgent = () => {
    const mode = resolveSelectedQuestionMode(questions(), store.sel)
    const next = resolveOptimisticQuestionAgent(prevAgent, session.selectedAgent(), mode)

    prevAgent = next.base
    if (!next.agent) return
    if (next.agent === session.selectedAgent()) return
    session.selectAgent(next.agent)
  }

  const pick = (index: number) => {
    const sel = [...store.sel]
    sel[store.tab] = [index]
    setStore("sel", sel)

    const customs = [...store.customs]
    customs[store.tab] = []
    setStore("customs", customs)

    syncAgent()

    const outcome = pickOutcome({ single: single(), multi: multi(), custom: false })
    if (outcome.kind === "submit") {
      // Mirror TUI behaviour: a single-question single-select option pick submits immediately.
      // handleCustomSubmit covers the custom-input path via its own submit() call.
      //
      // NOTE: This auto-submit applies to every single-question single-select prompt, not only
      // the plan follow-up. If a future caller needs the user to review before submitting, set
      // `multiple: true` on the question (that path stays on the current tab and waits for the
      // footer Submit button).
      reply([[options()[index]?.label ?? ""]])
      return
    }
    if (outcome.kind === "advance") {
      setStore("tab", store.tab + 1)
    }
  }

  const toggle = (index: number) => {
    const next = toggleIndex(store.sel[store.tab] ?? [], index)
    const sel = [...store.sel]
    sel[store.tab] = next
    setStore("sel", sel)
    syncAgent()
  }

  const selectTab = (index: number) => {
    setStore("tab", index)
    setStore("editing", false)
  }

  const selectCustom = () => {
    if (store.sending) return
    if (!multi() && (store.sel[store.tab]?.length ?? 0) > 0) {
      const sel = [...store.sel]
      sel[store.tab] = []
      setStore("sel", sel)
      syncAgent()
    }
    setStore("editing", true)
  }

  const selectOption = (optIndex: number) => {
    if (store.sending) return

    if (optIndex === options().length) {
      selectCustom()
      return
    }
    if (multi()) {
      toggle(optIndex)
      return
    }
    setStore("editing", false)
    pick(optIndex)
  }

  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return
    if ((e.target as HTMLElement).tagName === "INPUT") return
    e.preventDefault()
    const el = e.currentTarget as HTMLElement
    const items = Array.from(
      el.querySelectorAll<HTMLButtonElement>("button[data-slot='question-option']:not(:disabled)"),
    )
    if (!items.length) return
    const idx = items.findIndex((b) => b === document.activeElement)
    const next =
      e.key === "ArrowDown"
        ? idx === -1
          ? 0
          : (idx + 1) % items.length
        : idx === -1
          ? items.length - 1
          : (idx - 1 + items.length) % items.length
    items[next]?.focus()
  }

  const handleCustomSubmit = (e: Event) => {
    e.preventDefault()
    if (store.sending) return

    const value = input().trim()
    if (!value) {
      setStore("editing", false)
      return
    }

    if (multi()) {
      const existing = store.customs[store.tab] ?? []
      if (!existing.includes(value)) {
        const customs = [...store.customs]
        customs[store.tab] = [...existing, value]
        setStore("customs", customs)
      }
      setStore("editing", false)
      return
    }

    const sel = [...store.sel]
    sel[store.tab] = []
    setStore("sel", sel)

    const customs = [...store.customs]
    customs[store.tab] = [value]
    setStore("customs", customs)

    syncAgent()
    setStore("editing", false)
    if (single()) submit()
  }

  const toggleCollapse = () => {
    const collapsing = !store.collapsed
    setStore("collapsed", collapsing)
    // When collapsing inline, the content shrinks and can leave an empty gap
    // below the viewport. Scroll the dock into view so the gap is eliminated.
    if (collapsing) {
      requestAnimationFrame(() => root?.scrollIntoView({ block: "nearest", behavior: "smooth" }))
    }
  }

  const onRoot = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault()
      e.stopPropagation()
      if (store.editing) {
        setStore("editing", false)
        return
      }
      reject()
      return
    }
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      e.stopPropagation()
      if (store.sending) return
      if (!confirm() && !answered(store.tab)) return
      submit()
      return
    }
  }

  // Keep keyboard navigation when the webview already has focus, but do not
  // steal focus from the editor, terminal, or other VS Code surfaces.
  // preventScroll avoids the browser's focus-into-view behavior fighting
  // createAutoScroll (and yanking the viewport back to the dock while the
  // user has scrolled up to read earlier context).
  createEffect(() => {
    void store.tab
    if (store.collapsed || store.editing || confirm()) return
    requestAnimationFrame(() => {
      if (!document.hasFocus()) return
      const btn = root?.querySelector<HTMLButtonElement>("button[data-slot='question-option']:not(:disabled)")
      btn?.focus({ preventScroll: true })
    })
  })

  return (
    <div
      ref={root}
      data-component="question-dock"
      data-collapsed={store.collapsed ? "true" : "false"}
      onClick={(e: MouseEvent) => e.stopPropagation()}
      onKeyDown={onRoot}
    >
      {/* Single unified header row — always visible */}
      <div data-slot="question-dock-header" onClick={toggleCollapse}>
        <div data-slot="question-dock-header-content">
          <div data-slot="question-header-title">{summary()}</div>
          <Show when={store.collapsed}>
            <div data-slot="question-collapsed-preview">{questionText()}</div>
          </Show>
        </div>
        <div data-slot="question-header-actions" onClick={(e: MouseEvent) => e.stopPropagation()}>
          <Show when={!store.collapsed && !single()}>
            <div data-slot="question-progress">
              <button
                type="button"
                data-slot="question-progress-nav"
                disabled={store.sending || store.tab <= 0}
                onClick={back}
              >
                <Icon name="chevron-left" size="small" />
              </button>
              <button
                type="button"
                data-slot="question-progress-nav"
                disabled={
                  store.sending ||
                  store.tab >= questions().length ||
                  (!confirm() && !answered(store.tab))
                }
                onClick={() => selectTab(store.tab + 1)}
              >
                <Icon name="chevron-right" size="small" />
              </button>
            </div>
          </Show>
          <button
            type="button"
            data-slot="question-collapse-toggle"
            onClick={toggleCollapse}
            aria-label={store.collapsed ? "Expand" : "Collapse"}
          >
            <Icon name="chevron-down" size="small" />
          </button>
        </div>
      </div>

      {/* Animated body — hidden when collapsed */}
      <div data-slot="question-dock-body" inert={store.collapsed || undefined}>
        <div data-slot="question-dock-body-inner">
          <Show when={!confirm()}>
            {/* testagent_change start */}
            <div data-slot="question-text">
              <Markdown
                text={question()?.question ?? ""}
                style={{ "max-height": "200px", "overflow-y": "scroll" }}
                onClick={clickMarkdown}
              />
            </div>
            {/* testagent_change end */}
            <Show when={multi()} fallback={<div data-slot="question-hint">{language.t("ui.question.singleHint")}</div>}>
              <div data-slot="question-hint">{language.t("ui.question.multiHint")}</div>
            </Show>
            <div data-slot="question-options" onKeyDown={onKey}>
              <For each={options()}>
                {(opt, i) => {
                  const picked = () => store.sel[store.tab]?.includes(i()) ?? false
                  const localized = translateOption(opt)
                  return (
                    <button
                      data-slot="question-option"
                      data-picked={picked()}
                      disabled={store.sending}
                      onClick={() => selectOption(i())}
                    >
                      <span data-slot="question-option-check" aria-hidden="true">
                        <span
                          data-slot="question-option-box"
                          data-type={multi() ? "checkbox" : "radio"}
                          data-picked={picked()}
                        >
                          <Show when={multi()} fallback={<span data-slot="question-option-radio-dot" />}>
                            <Icon name="check-small" size="small" />
                          </Show>
                        </span>
                      </span>
                      <span data-slot="question-option-main">
                        <span data-slot="option-label">{localized.label()}</span>
                        <Show when={localized.description()}>
                          <span data-slot="option-description">{localized.description()}</span>
                        </Show>
                      </span>
                    </button>
                  )
                }}
              </For>
              <Show when={question()?.custom !== false}>
                <button
                  data-slot="question-option"
                  data-custom="true"
                  data-picked={customPicked()}
                  disabled={store.sending}
                  onClick={() => selectOption(options().length)}
                >
                  <span data-slot="question-option-check" aria-hidden="true">
                    <span
                      data-slot="question-option-box"
                      data-type={multi() ? "checkbox" : "radio"}
                      data-picked={customPicked()}
                    >
                      <Show when={multi()} fallback={<span data-slot="question-option-radio-dot" />}>
                        <Icon name="check-small" size="small" />
                      </Show>
                    </span>
                  </span>
                  <span data-slot="question-option-main">
                    <span data-slot="option-label">{language.t("ui.messagePart.option.typeOwnAnswer")}</span>
                    <Show when={!store.editing}>
                      <span data-slot="option-description" data-placeholder={!input()}>
                        {input() || language.t("ui.question.custom.placeholder")}
                      </span>
                    </Show>
                  </span>
                </button>
                <Show when={store.editing}>
                  <form data-slot="custom-input-form" onSubmit={handleCustomSubmit}>
                    <input
                      ref={(el) => {
                        setTimeout(() => {
                          if (!document.hasFocus()) return
                          el.focus()
                        }, 0)
                      }}
                      type="text"
                      data-slot="custom-input"
                      placeholder={language.t("ui.question.custom.placeholder")}
                      value={input()}
                      disabled={store.sending}
                      onFocus={selectCustom}
                      onInput={(e) => {
                        const inputs = [...store.custom]
                        inputs[store.tab] = e.currentTarget.value
                        setStore("custom", inputs)
                      }}
                    />
                    <Button type="submit" variant="primary" size="small" disabled={store.sending}>
                      {multi() ? language.t("ui.common.add") : language.t("ui.common.submit")}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="small"
                      disabled={store.sending}
                      onClick={() => setStore("editing", false)}
                    >
                      {language.t("ui.common.cancel")}
                    </Button>
                  </form>
                </Show>
              </Show>
            </div>
          </Show>

          <Show when={confirm()}>
            <div data-slot="question-review">
              <div data-slot="review-title">{language.t("ui.messagePart.review.title")}</div>
              <For each={questions()}>
                {(q, index) => {
                  const value = () => labels(index()).join(", ")
                  const answered = () => Boolean(value())
                  return (
                    <div data-slot="review-item">
                      <span data-slot="review-label">{tr(language.t, q.questionKey, q.question)}</span>
                      <span data-slot="review-value" data-answered={answered()}>
                        {answered() ? value() : language.t("ui.question.review.notAnswered")}
                      </span>
                    </div>
                  )
                }}
              </For>
            </div>
          </Show>

          {/* Footer row — inside the same box */}
          <div data-slot="question-dock-footer">
            {/* testagent_change 注释掉忽略 */}
            {/* <Button variant="ghost" size="small" onClick={reject} disabled={store.sending}>
              {language.t("ui.common.dismiss")}
            </Button> */}
            <div data-slot="question-footer-actions">
              <Show when={store.tab > 0}>
                <Button variant="secondary" size="small" onClick={back} disabled={store.sending}>
                  {language.t("ui.common.back")}
                </Button>
              </Show>
              <Show
                when={confirm()}
                fallback={
                  <Button
                    variant={last() && single() ? "primary" : "secondary"}
                    size="small"
                    onClick={last() && single() ? submit : () => selectTab(store.tab + 1)}
                    disabled={store.sending || (!confirm() && !answered(store.tab))}
                  >
                    {last() && single()
                      ? language.t("ui.common.submit")
                      : last()
                        ? language.t("common.review")
                        : language.t("ui.common.next")}
                  </Button>
                }
              >
                <Button variant="primary" size="small" onClick={submit} disabled={store.sending}>
                  {language.t("ui.common.submit")}
                </Button>
              </Show>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
