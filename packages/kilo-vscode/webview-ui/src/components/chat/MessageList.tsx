/**
 * MessageList component
 * Scrollable turn-based message list with virtualization.
 * Each user message is rendered as a VscodeSessionTurn — a custom component that
 * renders all assistant parts as a flat, verbose list with no context grouping,
 * and fully expands sub-agent (task tool) parts inline.
 * Shows recent sessions in the empty state for quick resumption.
 */

import { Component, For, Show, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import { Icon } from "@kilocode/kilo-ui/icon"
import { Spinner } from "@kilocode/kilo-ui/spinner"
import { useDialog } from "@kilocode/kilo-ui/context/dialog"
import { createAutoScroll } from "@kilocode/kilo-ui/hooks"
import { useSession } from "../../context/session"
import { useServer } from "../../context/server"
import { useLanguage } from "../../context/language"
import { formatRelativeDate } from "../../utils/date"
import { FeedbackDialog } from "./FeedbackDialog"
import { VscodeSessionTurn } from "./VscodeSessionTurn"
import { RevertBanner } from "./RevertBanner"
import { AccountSwitcher } from "../shared/AccountSwitcher"
import { KiloNotifications } from "./KiloNotifications"
import { WorkingIndicator } from "../shared/WorkingIndicator"
import { QuestionDock } from "./QuestionDock"
import { CloudLogo } from "../shared/CloudLogo"
import { SandboxBrowserBanner } from "./SandboxBrowserBanner" // testagent_change
import { Virtualizer, type VirtualizerHandle } from "virtua/solid"
import { SuggestBar } from "./SuggestBar"
import {
  activeUserMessageID as getActiveUserMessageID,
  messageTurns,
  queuedUserMessageIDs,
  type MessageTurn,
} from "../../context/session-queue"
import type { QuestionRequest, SuggestionRequest } from "../../types/messages"
import { PromptRail } from "./PromptRail"
import {
  capacity,
  historyAction,
  promptItems,
  railEntries,
  type PromptRailEntry,
  type PromptRailItem,
} from "./prompt-rail"

// testagent_change start - detect synthetic user message turns (compaction/recovery)
// Skip a turn when it has a text part with synthetic:true.
// For such turns the like button should be tied to the nearest real user message.
type SyntheticPart = { type: string; synthetic?: boolean }

function isSynthetic(parts: SyntheticPart[]): boolean {
  return parts.some((p) => p.type === "text" && p.synthetic)
}

function realUserMessageIDs(turns: MessageTurn[], getParts: (id: string) => SyntheticPart[]): Map<string, string> {
  const map = new Map<string, string>()
  let last: string | undefined
  for (const turn of turns) {
    const parts = getParts(turn.user.id)
    const text = parts.some((p) => p.type === "text")
    if (text && !isSynthetic(parts)) last = turn.user.id
    if (last) map.set(turn.id, last)
  }
  return map
}
// testagent_change end

interface MessageListProps {
  onSelectSession?: (id: string) => void
  onShowHistory?: () => void
  onForkMessage?: (sessionId: string, messageId: string) => void
  /** Non-tool question requests to render inline at the bottom of the message list */
  questions?: () => QuestionRequest[]
  /** Non-tool suggestion requests to render inline at the bottom of the message list */
  suggestions?: () => SuggestionRequest[]
  /** When true (subagent viewer), replace the welcome screen with an initializing indicator */
  readonly?: boolean
}

export const MessageList: Component<MessageListProps> = (props) => {
  const session = useSession()
  const server = useServer()
  const language = useLanguage()
  const dialog = useDialog()

  const autoScroll = createAutoScroll({
    working: () => session.status() !== "idle",
  })

  // Resume auto-scroll when a bottom-dock permission/question is dismissed
  const onResumeAutoScroll = () => autoScroll.resume()
  window.addEventListener("resumeAutoScroll", onResumeAutoScroll)
  onCleanup(() => window.removeEventListener("resumeAutoScroll", onResumeAutoScroll))

  let loaded = false
  createEffect(() => {
    if (!loaded && server.isConnected() && session.sessions().length === 0) {
      loaded = true
      session.loadSessions()
    }
  })

  const [scrollEl, setScrollEl] = createSignal<HTMLElement>()
  const [virtualizer, setVirtualizer] = createSignal<VirtualizerHandle>()
  const [height, setHeight] = createSignal(0)
  const positions = new Map<string, { top: number; userScrolled: boolean }>()

  const boundary = () => session.revert()?.messageID
  const turns = createMemo(() => messageTurns(session.messages(), boundary()))
  const isEmpty = () => turns().length === 0 && !session.loading() && !boundary()

  const recent = createMemo(() =>
    [...session.sessions()]
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
      .slice(0, 3),
  )

  const activeUserID = createMemo(() => getActiveUserMessageID(session.messages(), session.statusInfo()))
  const queuedIDs = createMemo(() => new Set(queuedUserMessageIDs(session.messages(), session.statusInfo())))
  const visibleTurns = createMemo(() => turns().filter((turn) => !queuedIDs().has(turn.user.id)))
  const queuedTurns = createMemo(() => turns().filter((turn) => queuedIDs().has(turn.user.id)))
  const indexes = createMemo(() => new Map(visibleTurns().map((turn, index) => [turn.id, index])))

  // testagent_change start - map each turn to the nearest real user message ID
  const realIDs = createMemo(() => realUserMessageIDs(turns(), session.getParts as (id: string) => SyntheticPart[]))
  // testagent_change end

  const activeUserIndex = createMemo(() => {
    const active = activeUserID()
    if (!active) return -1
    return visibleTurns().findIndex((turn) => turn.user.id === active)
  })

  const save = (id: string | undefined) => {
    const el = scrollEl()
    if (!id || !el) return
    positions.set(id, { top: el.scrollTop, userScrolled: autoScroll.userScrolled() })
  }

  const maybeLoadOlder = () => {
    const el = scrollEl()
    if (!el || el.scrollTop > 600) return
    session.loadOlderMessages()
  }

  const handleScroll = () => {
    autoScroll.handleScroll()
    maybeLoadOlder()
    scheduleActive()
  }

  let resize: ResizeObserver | undefined
  const setScrollRef = (el: HTMLElement | undefined) => {
    resize?.disconnect()
    setScrollEl(el)
    autoScroll.scrollRef(el)
    if (!el) {
      setHeight(0)
      return
    }
    setHeight(el.clientHeight)
    resize = new ResizeObserver(() => setHeight(el.clientHeight))
    resize.observe(el)
  }

  onCleanup(() => resize?.disconnect())

  const [pending, setPending] = createSignal<{ sid: string; key: string }>()

  const jump = (key: string) => {
    autoScroll.pause()
    const index = indexes().get(key)
    if (index !== undefined) {
      const handle = virtualizer()
      if (handle) {
        setPending(undefined)
        handle.scrollToIndex(index, { align: "start" })
        return
      }
    }
    const el = scrollEl()
    const target = el?.querySelector<HTMLElement>(`[data-message="${CSS.escape(key)}"]`)
    if (target) {
      setPending(undefined)
      target.scrollIntoView({ block: "start" })
      return
    }
    const sid = session.currentSessionID()
    if (sid) setPending({ sid, key })
  }

  createEffect(() => {
    const target = pending()
    if (!target) return
    if (target.sid !== session.currentSessionID()) {
      setPending(undefined)
      return
    }
    const index = indexes().get(target.key)
    const handle = virtualizer()
    if (index !== undefined && handle) {
      setPending(undefined)
      autoScroll.pause()
      handle.scrollToIndex(index, { align: "start" })
      return
    }
    const row = scrollEl()?.querySelector<HTMLElement>(`[data-message="${CSS.escape(target.key)}"]`)
    if (!row) return
    setPending(undefined)
    autoScroll.pause()
    row.scrollIntoView({ block: "start" })
  })

  const items = createMemo((previous: PromptRailItem[] | undefined) =>
    promptItems(turns(), session.getParts, queuedIDs(), previous),
  )
  const entries = createMemo((previous: PromptRailEntry[] | undefined) =>
    railEntries(items(), capacity(height()), session.hasOlderMessages(), previous),
  )
  const [active, setActive] = createSignal<string>()
  const [seek, setSeek] = createSignal<{ sid: string; count: number }>()
  let paging = false

  const first = () => {
    const item = items()[0]
    if (!session.hasOlderMessages()) {
      if (item) jump(item.key)
      return
    }
    const sid = session.currentSessionID()
    if (!sid || session.loadingOlderMessages()) return
    setSeek({ sid, count: session.messages().length })
    if (!session.loadOlderMessages()) setSeek(undefined)
  }

  createEffect(() => {
    const loading = session.loadingOlderMessages()
    const target = seek()
    if (!target) {
      paging = loading
      return
    }
    if (target.sid !== session.currentSessionID()) {
      paging = false
      setSeek(undefined)
      return
    }
    if (loading) {
      paging = true
      return
    }
    if (!paging) return
    paging = false
    const count = session.messages().length
    const action = historyAction(target.count, count, session.hasOlderMessages())
    if (action === "load") {
      setSeek({ sid: target.sid, count })
      if (!session.loadOlderMessages()) setSeek(undefined)
      return
    }
    const item = items()[0]
    setSeek(undefined)
    if (item) jump(item.key)
  })

  const trackActive = () => {
    const values = items()
    if (values.length === 0) {
      setActive(undefined)
      return
    }
    const el = scrollEl()
    if (!el || el.scrollHeight <= el.clientHeight + 1) {
      setActive(values.at(-1)?.key)
      return
    }
    const top = el.getBoundingClientRect().top + 1
    const rows = el.querySelectorAll<HTMLElement>("[data-message]")
    let next: { key: string; top: number } | undefined
    for (const row of rows) {
      const rect = row.getBoundingClientRect()
      const key = row.dataset.message
      if (!key || rect.bottom <= top) continue
      if (rect.top <= top) {
        setActive(key)
        return
      }
      if (!next || rect.top < next.top) next = { key, top: rect.top }
    }
    setActive(next?.key ?? values.at(-1)?.key)
  }

  let activeFrame: number | undefined
  const scheduleActive = () => {
    if (activeFrame !== undefined) return
    activeFrame = requestAnimationFrame(() => {
      activeFrame = undefined
      trackActive()
    })
  }

  onCleanup(() => {
    if (activeFrame !== undefined) cancelAnimationFrame(activeFrame)
  })

  createEffect(() => {
    items()
    visibleTurns()
    scheduleActive()
  })

  const [pendingRestore, setPendingRestore] = createSignal<string>()

  createEffect(
    on(session.currentSessionID, (id, prev) => {
      save(prev)
      setPendingRestore(id)
    }),
  )

  createEffect(() => {
    const id = pendingRestore()
    if (!id || session.loading()) return
    turns().length
    // Double-rAF: the first frame lets the browser paint the new DOM from
    // the messagesLoaded batch. The second frame restores scroll position
    // without forcing a synchronous layout reflow mid-paint.
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (pendingRestore() !== id) return
        const el = scrollEl()
        if (!el) return
        const pos = positions.get(id)
        if (pos?.userScrolled) {
          el.scrollTop = pos.top
          autoScroll.pause()
        } else {
          autoScroll.forceScrollToBottom()
        }
        setPendingRestore(undefined)
        maybeLoadOlder()
      })
    })
  })

  onCleanup(() => save(session.currentSessionID()))

  return (
    <div class="message-list-container">
      <Show when={isEmpty()}>
        {/* testagent_change - 沙箱下在首页顶部显示"打开沙箱浏览器"横幅 */}
        <SandboxBrowserBanner />
        <div class="welcome-header">
          <AccountSwitcher class="account-switcher-welcome" />
          <KiloNotifications />
        </div>
      </Show>
      <div ref={setScrollRef} onScroll={handleScroll} class="message-list" role="log" aria-live="polite">
        <div ref={autoScroll.contentRef} class={isEmpty() ? "message-list-content-empty" : "message-list-content"}>
          <Show when={session.loading()}>
            <div class="message-list-loading" role="status">
              <Spinner />
              <span>{language.t("session.messages.loading")}</span>
            </div>
          </Show>
          <Show when={isEmpty() && props.readonly}>
            <div class="message-list-empty">
              <p class="kilo-about-text">{language.t("session.messages.initializing")}</p>
            </div>
          </Show>
          <Show when={isEmpty() && !props.readonly}>
            <div class="message-list-empty">
              <CloudLogo cloudId="home-cm" class="testagent-avatar-home" blink="home-blink" />
              <p class="kilo-about-text">{language.t("session.messages.welcome")}</p>
              <Show when={recent().length > 0 && props.onSelectSession}>
                <div class="recent-sessions">
                  <span class="recent-sessions-label">{language.t("session.recent")}</span>
                  <For each={recent()}>
                    {(s) => (
                      <button class="recent-session-item" onClick={() => props.onSelectSession?.(s.id)}>
                        <span class="recent-session-title">{s.title || language.t("session.untitled")}</span>
                        <span class="recent-session-date">{formatRelativeDate(s.updatedAt)}</span>
                      </button>
                    )}
                  </For>
                  <Show when={props.onShowHistory}>
                    <button class="show-history-btn" onClick={() => props.onShowHistory?.()}>
                      <Icon name="history" size="small" />
                      {language.t("session.showHistory")}
                    </button>
                  </Show>
                </div>
              </Show>
              {/* testagent_change */}
              {/* <button class="feedback-button" onClick={() => dialog.show(() => <FeedbackDialog />)}>
                <Icon name="bubble-5" size="small" />
                {language.t("feedback.button")}
              </button> */}
            </div>
          </Show>
          <Show when={!session.loading() && !isEmpty()}>
            <Show when={session.loadingOlderMessages()}>
              <div class="message-list-page-loader" role="status">
                <Spinner />
                <span>{language.t("session.messages.loadingEarlier")}</span>
              </div>
            </Show>
            <Show when={session.hasOlderMessages() && !session.loadingOlderMessages()}>
              <button class="message-list-load-older" onClick={() => session.loadOlderMessages()}>
                {language.t("session.messages.loadEarlier")}
              </button>
            </Show>
            <Show when={scrollEl()}>
              <Virtualizer
                ref={setVirtualizer}
                data={visibleTurns()}
                scrollRef={scrollEl()}
                shift={session.messageMutation() === "prepend"}
                overscan={6}
                itemSize={260}
              >
                {(turn, index) => {
                  const queued = createMemo(() => {
                    const active = activeUserIndex()
                    if (active === -1) return false
                    return index() > active
                  })

                  /* testagent_change start - prior renderer had no archive read-only guard
                  return <VscodeSessionTurn turn={turn} queued={queued()} onForkMessage={props.onForkMessage} />
                  testagent_change end */
                  // testagent_change start - share the Local renderer while suppressing archive mutations
                  return (
                    <VscodeSessionTurn
                      turn={turn}
                      queued={queued()}
                      readonly={props.readonly}
                      onForkMessage={props.readonly ? undefined : props.onForkMessage}
                      realUserMessageID={realIDs().get(turn.id)}
                    />
                  )
                  // testagent_change end
                }}
              </Virtualizer>
            </Show>
            <Show when={boundary()}>
              <RevertBanner />
            </Show>
            {/* testagent_change start - queued turns use the same archive action guard
            <For each={queuedTurns()}>{(turn) => <VscodeSessionTurn turn={turn} queued />}</For>
            testagent_change end */}
            {/* testagent_change start - keep queued archive messages read-only */}
            <For each={queuedTurns()}>
              {(turn) => <VscodeSessionTurn turn={turn} queued readonly={props.readonly} realUserMessageID={realIDs().get(turn.id)} />}
            </For>
            {/* testagent_change end */}
            <WorkingIndicator />
            {/* testagent_change start - archive questions/suggestions are historical, not live requests
            <For each={props.questions?.()}>{(req) => <QuestionDock request={req} />}</For>
            <For each={props.suggestions?.()}>{(req) => <SuggestBar request={req} />}</For>
            testagent_change end */}
            {/* testagent_change start - live request controls stay disabled in archive previews */}
            <Show when={!props.readonly}>
              <For each={props.questions?.()}>{(req) => <QuestionDock request={req} />}</For>
              <For each={props.suggestions?.()}>{(req) => <SuggestBar request={req} />}</For>
            </Show>
            {/* testagent_change end */}
          </Show>
        </div>
      </div>

      <PromptRail
        entries={entries}
        items={items}
        active={active}
        onSelect={(item: PromptRailItem) => jump(item.key)}
        onFirst={first}
        onLatest={() => {
          const item = items().at(-1)
          if (item) jump(item.key)
        }}
        onLoadOlder={() => session.loadOlderMessages()}
        onWheel={(deltaY: number) => {
          const el = scrollEl()
          if (el) el.scrollTop += deltaY
        }}
        height={height}
        hasOlder={session.hasOlderMessages}
        loadingOlder={session.loadingOlderMessages}
        prepending={() => session.messageMutation() === "prepend"}
        seeking={() => Boolean(seek())}
        scope={session.currentSessionID}
      />

      <Show when={autoScroll.userScrolled()}>
        <button
          class="scroll-to-bottom-button"
          onClick={() => autoScroll.resume()}
          aria-label={language.t("session.messages.scrollToBottom")}
        >
          <Icon name="arrow-down-to-line" />
        </button>
      </Show>
    </div>
  )
}
