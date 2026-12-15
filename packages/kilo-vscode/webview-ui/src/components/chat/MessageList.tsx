/**
 * MessageList component
 * Scrollable transcript with row-level virtualization.
 * Turns are split into small rows (user / assistant part chunks / timing /
 * error / diff) by transcriptRows(); completed history and stable live chunks
 * are virtualized, while the growing tail of the active turn renders directly
 * outside the virtualizer so measurement corrections cannot fight the
 * bottom-pinned auto-scroll.
 * Shows recent sessions in the empty state for quick resumption.
 */

import {
  type Component,
  type JSX,
  ErrorBoundary,
  For,
  Show,
  createComputed,
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
} from "solid-js"
import { Icon } from "@kilocode/kilo-ui/icon"
import { Spinner } from "@kilocode/kilo-ui/spinner"
import { useDialog } from "@kilocode/kilo-ui/context/dialog"
import { createAutoScroll } from "@kilocode/kilo-ui/hooks"
import { useSession } from "../../context/session"
import { useServer } from "../../context/server"
import { useLanguage } from "../../context/language"
import { getVSCodeAPI } from "../../context/vscode"
import { formatRelativeDate } from "../../utils/date"
import { FeedbackDialog } from "./FeedbackDialog"
import { TranscriptRowView } from "./TranscriptRow"
import { createRowHandoff } from "./transcript-row-handoff"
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
  stableTurns,
  type MessageTurn,
} from "../../context/session-queue"
import {
  closedTurns,
  partitionRows,
  retainTurn,
  transcriptRows,
  type TranscriptHold,
  type TranscriptRow,
} from "../../context/transcript-rows"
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
import {
  estimatedCache,
  getMeasurement,
  getScroll,
  layoutFingerprint,
  rememberSizes,
  resolveAnchor,
  rowFingerprint,
  setMeasurement,
  setScroll,
} from "./transcript-cache"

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

/**
 * Container for Virtua rows. Virtua sizes it from estimated row heights and
 * places rows inside it. A row that mounts taller than its estimate overflows
 * the container and grows the scroller; the bottom pin then scrolls the row
 * out of range before it is measured, and this repeats every frame. Clipping
 * vertically (chat-layout.css) makes only measured sizes set the scroll height.
 */
const VirtualBox: Component<{
  ref?: HTMLDivElement | ((el: HTMLDivElement) => void)
  style?: JSX.CSSProperties
  children?: JSX.Element
}> = (box) => (
  <div ref={box.ref} style={box.style} data-slot="message-list-virtual">
    {box.children}
  </div>
)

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
  const [layout, setLayout] = createSignal<string>()
  // testagent_change start - virtua maps scroll offsets to item offsets inside
  // the virtualizer only; the "load earlier" loader/button rendered above it
  // change height mid-scroll, so their size must be reported as startMargin or
  // the whole range shifts (rows jump out of place = flash).
  const [head, setHead] = createSignal<HTMLDivElement>()
  const [headH, setHeadH] = createSignal(0)
  let headResize: ResizeObserver | undefined
  createEffect(() => {
    const el = head()
    if (headResize) headResize.disconnect()
    if (!el) {
      setHeadH(0)
      return
    }
    setHeadH(el.offsetHeight)
    headResize = new ResizeObserver(() => setHeadH(el.offsetHeight))
    headResize.observe(el)
  })
  onCleanup(() => headResize?.disconnect())
  // testagent_change end

  const boundary = () => session.revert()?.messageID
  const turns = createMemo((prev: MessageTurn[] | undefined) =>
    stableTurns(prev, messageTurns(session.messages(), boundary())),
  )
  const isEmpty = () => turns().length === 0 && !session.loading() && !boundary()

  const recent = createMemo(() =>
    [...session.sessions()]
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
      .slice(0, 3),
  )

  const activeUserID = createMemo(() => getActiveUserMessageID(session.messages(), session.statusInfo()))
  const queuedIDs = createMemo(() => new Set(queuedUserMessageIDs(session.messages(), session.statusInfo())))
  const closedIDs = createMemo(() => closedTurns(session.messages()))

  const rows = createMemo((prev: TranscriptRow[] | undefined) => {
    const id = activeUserID()
    return transcriptRows(
      turns(),
      session.getParts,
      {
        queued: queuedIDs(),
        live: id ? new Set([id]) : new Set<string>(),
        closed: closedIDs(),
        idle: session.status() === "idle",
      },
      prev,
    )
  })

  // The active turn keeps rendering directly after it stops being active
  // (next turn starts) so its rows hand off to the virtualizer once, not per step.
  const [held, setHeld] = createSignal<TranscriptHold>()
  createEffect(() => {
    const id = activeUserID()
    const sid = session.currentSessionID()
    const paused = autoScroll.userScrolled()
    setHeld((prev) => retainTurn(prev, sid, id, paused))
  })
  const direct = createMemo(() => {
    const item = held()
    const ids = new Set<string>()
    if (item && item.sid === session.currentSessionID()) ids.add(item.turn)
    const active = activeUserID()
    if (active) ids.add(active)
    return ids
  })
  const partition = createMemo(() => partitionRows(rows(), direct()))
  const tail = createMemo(() => partition().direct.map((row) => row.key))
  const lookup = createMemo(() => new Map(rows().map((row) => [row.key, row])))
  const keys = createMemo(() => partition().virtual.map((row) => row.key))
  const indexes = createMemo(() => new Map(keys().map((key, index) => [key, index])))
  const fingerprint = createMemo(() => rowFingerprint(keys()))

  // virtua 0.42 has no findItemIndex; binary-search getItemOffset for the
  // first virtual row starting at or above the given offset.
  const topIndex = (handle: VirtualizerHandle, count: number, offset: number) => {
    let lo = 0
    let hi = count - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (handle.getItemOffset(mid) <= offset + 1) lo = mid
      else hi = mid - 1
    }
    return lo
  }

  let tracked = { id: session.currentSessionID(), keys: [] as string[], fingerprint: rowFingerprint([]) }
  createEffect(() => {
    const id = session.currentSessionID()
    const current = keys()
    const value = fingerprint()
    if (!id || session.loading() || tracked.id !== id) return
    tracked = { id, keys: current, fingerprint: value }
  })

  // testagent_change start - the transcript opens pinned to the bottom, so the
  // tail rows must be in the reactive store before virtua first mounts them;
  // otherwise their parts would swap stash→store after paint and remount every
  // cell (flash). createComputed (not createEffect) runs before virtua's For
  // render effect because it is created earlier in this body. Idempotent:
  // hydrateParts skips ids already in the store, so the write→recompute loop
  // settles in one pass.
  createComputed(() => {
    if (session.loading()) return
    const tailRows = rows().slice(-60)
    if (tailRows.length === 0) return
    session.hydrateParts(tailRows.map((row) => row.message.id))
  })
  // testagent_change end

  const measurement = createMemo(() => {
    const id = session.currentSessionID()
    const token = layout()
    if (!id || !token || session.loading() || keys().length === 0) return undefined
    // testagent_change - exact snapshot when the row set is unchanged, otherwise
    // a per-key estimate so every index already has a size (no hidden rows).
    const exact = getMeasurement(id, fingerprint(), token)
    return exact ?? estimatedCache(keys())
  })

  // Persist measured row sizes and a row-anchored scroll position per session
  // so re-entering a long transcript restores exactly where the user left off,
  // without re-measuring every row (scrollbar bounce, position drift).
  const save = (id: string | undefined, handle?: VirtualizerHandle, saved = tracked) => {
    const el = scrollEl()
    if (!id || !el || saved.id !== id) return
    const token = layout()
    if (handle && token && saved.keys.length > 0) {
      setMeasurement(id, saved.fingerprint, token, handle.cache)
      // testagent_change - remember per-row heights across key-set changes
      rememberSizes(saved.keys, handle.cache)
    }
    if (!autoScroll.userScrolled()) {
      setScroll(id, { type: "bottom" })
      return
    }
    if (!handle || saved.keys.length === 0) return
    const index = topIndex(handle, saved.keys.length, handle.scrollOffset)
    const key = saved.keys[index]
    if (!key) return
    setScroll(id, { type: "anchor", key, offset: handle.scrollOffset - handle.getItemOffset(index) })
  }

  const maybeLoadOlder = () => {
    const el = scrollEl()
    if (!el || el.scrollTop > 600) return
    session.loadOlderMessages()
  }

  // A synthetic scroll only exists to let virtua re-read the offset after a
  // remount. It must not page history for the session that just became active.
  let syncing = false
  // testagent_change start - hydrate the rows about to enter the viewport from a
  // plain scroll task, never from inside virtua's reconcile. findStart/End lag
  // one event, so pad the range; hydrateParts skips already-hydrated ids.
  const hydrateVisible = () => {
    const handle = virtualizer()
    const ks = keys()
    if (!handle || ks.length === 0) return
    const start = Math.max(0, handle.findStartIndex() - 20)
    const end = Math.min(ks.length - 1, handle.findEndIndex() + 20)
    const ids: string[] = []
    for (let i = start; i <= end; i += 1) {
      const row = lookup().get(ks[i])
      if (row) ids.push(row.message.id)
    }
    if (ids.length > 0) session.hydrateParts(ids)
  }
  // testagent_change end
  const handleScroll = () => {
    autoScroll.handleScroll()
    if (!syncing) maybeLoadOlder()
    hydrateVisible()
    // testagent_change - keep per-key heights warm so rows that were measured
    // once stay visible (no hidden-first-frame flash) when re-entered.
    const handle = virtualizer()
    if (handle) rememberSizes(keys(), handle.cache)
    scheduleActive()
  }

  let resize: ResizeObserver | undefined
  const refreshLayout = () => {
    const el = scrollEl()
    if (!el) return
    const style = getComputedStyle(el)
    setHeight(el.clientHeight)
    setLayout(
      layoutFingerprint({
        width: Math.round(el.clientWidth),
        ratio: window.devicePixelRatio,
        font: style.fontFamily,
        size: style.fontSize,
        line: style.lineHeight,
      }),
    )
  }
  const setScrollRef = (el: HTMLElement | undefined) => {
    resize?.disconnect()
    setScrollEl(el)
    autoScroll.scrollRef(el)
    if (!el) {
      setHeight(0)
      setLayout(undefined)
      return
    }
    refreshLayout()
    resize = new ResizeObserver(refreshLayout)
    resize.observe(el)
  }

  window.addEventListener("resize", refreshLayout)
  document.fonts?.addEventListener("loadingdone", refreshLayout)
  onCleanup(() => {
    resize?.disconnect()
    window.removeEventListener("resize", refreshLayout)
    document.fonts?.removeEventListener("loadingdone", refreshLayout)
  })

  const [pending, setPending] = createSignal<{ sid: string; key: string }>()

  // Rail/jump targets are turn ids; land on the turn's first row (user row).
  const jump = (turn: string) => {
    autoScroll.pause()
    const key = `${turn}:user`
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
    const target = el?.querySelector<HTMLElement>(`[data-row-key="${CSS.escape(key)}"]`)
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
    const row = scrollEl()?.querySelector<HTMLElement>(`[data-row-key="${CSS.escape(target.key)}"]`)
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

  // Active rail item = the turn owning the row at the top of the viewport.
  // Binary-search virtua offsets instead of scanning mounted rows: rect reads
  // force a synchronous layout while streaming mutates the DOM every frame.
  const trackActive = () => {
    const list = items()
    if (list.length === 0) {
      setActive(undefined)
      return
    }
    const last = list.at(-1)?.turn
    const el = scrollEl()
    if (!el || el.scrollHeight <= el.clientHeight + 1) {
      setActive(last)
      return
    }
    const handle = virtualizer()
    const virtual = partition().virtual
    if (!handle || virtual.length === 0) {
      setActive(last)
      return
    }
    const offset = handle.scrollOffset
    const end = handle.getItemOffset(virtual.length - 1) + handle.getItemSize(virtual.length - 1)
    if (offset >= end) {
      // Viewport top sits in the direct tail or queued rows → latest turn.
      setActive(last)
      return
    }
    setActive(virtual[topIndex(handle, virtual.length, offset)]?.turn ?? last)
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
    rows()
    scheduleActive()
  })

  const [pendingRestore, setPendingRestore] = createSignal<string>()

  createEffect(
    on(session.currentSessionID, (id, prev) => {
      save(prev)
      tracked = { id, keys: [], fingerprint: rowFingerprint([]) }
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
        const state = getScroll(id)
        const anchor = resolveAnchor(state, keys())
        const handle = virtualizer()
        if (state?.type === "anchor" && anchor && handle) {
          handle.scrollToIndex(anchor.index, { offset: anchor.offset })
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

  // testagent_change start - 转录渲染崩溃自愈:Solid 协调器在外部 DOM 改动与
  // 响应式更新竞态时会抛 NotFoundError(replaceChild),此前只有 webview 根级
  // ErrorBoundary 接住,整个界面被替换成崩溃卡片。局部边界:首次自动重挂载
  // 重试,3 秒内重复崩溃才转为手动重试;错误堆栈仍转发扩展日志便于定位。
  let fails = 0
  let lastFail = 0
  const Crashed: Component<{ error: Error; reset: () => void }> = (p) => {
    getVSCodeAPI().postMessage({
      type: "webviewCrash",
      source: "message-list",
      message: p.error.message,
      stack: p.error.stack,
    })
    const now = Date.now()
    fails = now - lastFail < 3000 ? fails + 1 : 1
    lastFail = now
    // Remounting rebuilds the scroll container; arm the anchor-restore path
    // AFTER reset so the effect's rAF sees the fresh virtualizer handle.
    const recover = () => {
      p.reset()
      setPendingRestore(session.currentSessionID())
    }
    if (fails === 1) setTimeout(recover, 250)
    return (
      <div style={{ padding: "16px", "font-size": "12px" }}>
        <p style={{ color: "var(--vscode-errorForeground, #f14c4c)", "font-weight": "600" }}>会话流渲染出错</p>
        <p style={{ opacity: 0.7 }}>{p.error.message}</p>
        <button
          style={{ padding: "4px 12px", cursor: "pointer" }}
          onClick={() => {
            fails = 0
            lastFail = 0
            recover()
          }}
        >
          重试
        </button>
      </div>
    )
  }
  // testagent_change end

  const handoff = createRowHandoff()
  // Virtua keeps measured sizes by index, not by key. Give each session its
  // own instance so rows never inherit another session's sizes.
  const instance = () => (scrollEl() && partition().virtual.length > 0 ? session.currentSessionID() : undefined)
  const Row: Component<{ id: string }> = (entry) => {
    const key = entry.id
    const peeked = lookup().get(key) ?? rows().find((row) => row.key === key)
    if (!peeked) return undefined
    // testagent_change start - hydration must NOT happen here: this children
    // callback runs inside virtua's <For> reconcileArrays, and a synchronous
    // setStore re-enters the update (nested flush in the crash stack), letting a
    // second reconcile move nodes the first one still references (replaceChild
    // NotFoundError). Deferring hydration also swapped stash arrays for store
    // proxies after first paint, remounting every part cell (scroll flash).
    // Instead parts are hydrated in plain tasks (scroll handler + initial tail
    // effect) BEFORE virtua mounts rows, so the first paint already reads the
    // reactive store and the row keeps object identity.
    const initial = lookup().get(key) ?? peeked
    // testagent_change end
    return handoff(`${session.currentSessionID()}:${key}`, () => {
      // A removed row can outlive its map entry until the handoff cleanup.
      const row = createMemo<TranscriptRow>((previous) => lookup().get(key) ?? previous, initial)
      return (
        <TranscriptRowView
          row={row()}
          readonly={props.readonly}
          onForkMessage={props.readonly ? undefined : props.onForkMessage}
        />
      ) as unknown as HTMLElement
    })
  }

  return (
    <div class="message-list-container">
      {/* testagent_change - 沙箱下在首页顶部显示"打开沙箱浏览器"横幅 */}
      <Show when={isEmpty()}>
        <SandboxBrowserBanner />
        <div class="welcome-header">
          <AccountSwitcher class="account-switcher-welcome" />
          <KiloNotifications />
        </div>
      </Show>
      <div class="message-list" ref={setScrollRef} onScroll={handleScroll} role="log" aria-live="polite">
        <div ref={autoScroll.contentRef} class={isEmpty() ? "message-list-content-empty" : "message-list-content"}>
          {/* testagent_change - 局部错误边界:转录子树崩溃时自动重挂载,不再拖垮整个 webview */}
          <ErrorBoundary fallback={(error, reset) => <Crashed error={error} reset={reset} />}>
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
                      <button class="show-history-btn" onClick={() => props.onShowHistory}>
                        <Icon name="history" size="small" />
                        {language.t("session.showHistory")}
                      </button>
                    </Show>
                    {/* testagent_change */}
                    {/* <button class="feedback-button" onClick={() => dialog.show(() => <FeedbackDialog />)}>
                <Icon name="bubble-5" size="small" />
                {language.t("feedback.button")}
              </button> */}
                  </div>
                </Show>
              </div>
            </Show>
            <Show when={!session.loading() && !isEmpty()}>
              {/* testagent_change - 虚拟器之前的动态高度元素统一包进 head 供 startMargin 测量;
                  无 older 内容时整个 head 不渲染,避免在 flex gap 中多占一个空位 */}
              <Show when={session.hasOlderMessages() || session.loadingOlderMessages()}>
                <div ref={setHead}>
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
                </div>
              </Show>
              <Show when={partition().virtual.length > 0 || partition().direct.length > 0}>
                <div
                  class="message-list-turns"
                  data-loaded-messages={session.messages().length}
                  data-row-count={partition().virtual.length}
                  data-direct-count={partition().direct.length}
                  data-queued-count={partition().queued.length}
                >
                  <Show when={instance()} keyed>
                    {(sid) => {
                      let handle: VirtualizerHandle | undefined
                      // The old instance is gone before the switch effect runs,
                      // so persist its sizes and position from its own disposal.
                      onCleanup(() => save(sid, handle))
                      const ref = (next?: VirtualizerHandle) => {
                        if (next) handle = next
                        setVirtualizer(next)
                        const el = scrollEl()
                        if (!next || !el) return
                        // A new instance starts at offset 0. If the scroller is
                        // already elsewhere and does not move again, no scroll
                        // event would sync it, so report the position once.
                        queueMicrotask(() => {
                          if (virtualizer() !== next || Math.abs(el.scrollTop - next.scrollOffset) < 1) return
                          syncing = true
                          el.dispatchEvent(new Event("scroll"))
                          syncing = false
                        })
                      }
                      return (
                        <Virtualizer
                          ref={ref}
                          as={VirtualBox}
                          data={keys()}
                          scrollRef={scrollEl()}
                          shift={session.messageMutation() === "prepend"}
                          cache={measurement()}
                          overscan={14}
                          startMargin={headH()}
                        >
                          {(key) => <Row id={key} />}
                        </Virtualizer>
                      )
                    }}
                  </Show>
                  <For each={tail()}>{(key) => <Row id={key} />}</For>
                </div>
              </Show>
              <Show when={boundary()}>
                <RevertBanner />
              </Show>
              <For each={partition().queued}>
                {(row) => (
                  <TranscriptRowView
                    row={row}
                    readonly={props.readonly}
                    onForkMessage={props.readonly ? undefined : props.onForkMessage}
                  />
                )}
              </For>
              <WorkingIndicator />
              {/* testagent_change start - live request controls stay disabled in archive previews */}
              <Show when={!props.readonly}>
                <For each={props.questions?.()}>{(req) => <QuestionDock request={req} />}</For>
                <For each={props.suggestions?.()}>{(req) => <SuggestBar request={req} />}</For>
              </Show>
              {/* testagent_change end */}
            </Show>
          </ErrorBoundary>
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
