import { Index, Show, createMemo, createSignal, onCleanup, onMount, type JSX, type ParentComponent } from "solid-js"
import { createStore } from "solid-js/store"

type Column = { label: string; width: number; score?: boolean; action?: () => void }
type Props = { name: string; columns: Column[]; check?: JSX.Element; sticky?: boolean }

// Keep widths across refreshes and pagination, scoped to the current webview.
const [saved, save] = createStore<Record<string, number[]>>({})
const minimum = 76
const checkbox = 54

const Table: ParentComponent<Props> = (props) => {
  const [extent, setExtent] = createSignal(0)
  const refs: { scroll?: HTMLDivElement; table?: HTMLTableElement; bar?: HTMLDivElement } = {}
  const check = createMemo(() => props.check)
  const columns = createMemo(() => props.columns)
  const widths = () => saved[props.name]
  const size = (index: number) => widths()?.[index] ?? columns()[index].width
  const width = createMemo(() => {
    const total = columns().reduce((sum, _, index) => sum + size(index), check() ? checkbox : 0)
    return widths()?.length ? `${total}px` : `max(100%, ${total}px)`
  })

  onMount(() => {
    const update = () => {
      if (!refs.scroll) return
      setExtent(refs.scroll.scrollWidth > refs.scroll.clientWidth ? refs.scroll.scrollWidth : 0)
    }
    const observer = new ResizeObserver(update)
    if (refs.scroll) observer.observe(refs.scroll)
    if (refs.table) observer.observe(refs.table)
    update()
    onCleanup(() => observer.disconnect())
  })

  const measure = (grip: HTMLElement, index: number) => {
    const row = grip.closest("tr")
    if (row && !widths()?.length) {
      const cells = Array.from(row.cells).slice(check() ? 1 : 0)
      save(props.name, cells.map((cell) => cell.offsetWidth))
    }
    return size(index)
  }

  const resize = (index: number, value: number) => {
    save(props.name, index, Math.max(minimum, Math.round(value)))
  }

  return (
    <div class="eval-table-shell">
      <div ref={(el) => { refs.scroll = el }} class="eval-table-scroll" tabIndex={0}
        onScroll={(event) => { if (refs.bar) refs.bar.scrollLeft = event.currentTarget.scrollLeft }}>
      <table ref={(el) => { refs.table = el }} class="eval-table" classList={{ "eval-table--agent": props.sticky }} style={{ width: width() }}>
        <colgroup>
          <Show when={check()}><col style={{ width: checkbox + "px" }} /></Show>
          <Index each={columns()}>{(_, index) => <col style={{ width: size(index) + "px" }} />}</Index>
        </colgroup>
        <thead>
          <tr>
            <Show when={check()}><th scope="col" class="eval-check">{check()}</th></Show>
            <Index each={columns()}>
              {(column, index) => (
                <th scope="col" classList={{ "eval-score": column().score }}>
                  <Show when={column().action} fallback={column().label}>
                    <button type="button" class="eval-action" onClick={() => column().action?.()}>{column().label}</button>
                  </Show>
                  <span
                    class="eval-grip"
                    role="separator"
                    tabIndex={0}
                    aria-orientation="vertical"
                    aria-label={column().label}
                    aria-valuemin={minimum}
                    aria-valuenow={size(index)}
                    onPointerDown={(event) => {
                      if (event.button !== 0 || !event.isPrimary) return
                      const grip = event.currentTarget
                      const start = event.clientX
                      const initial = measure(grip, index)
                      grip.setPointerCapture(event.pointerId)
                      grip.onpointermove = (move) => {
                        if (move.pointerId === event.pointerId) resize(index, initial + move.clientX - start)
                      }
                      grip.onlostpointercapture = () => {
                        grip.onpointermove = null
                      }
                    }}
                    onKeyDown={(event) => {
                      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return
                      event.preventDefault()
                      resize(index, measure(event.currentTarget, index) + (event.key === "ArrowLeft" ? -10 : 10))
                    }}
                    onDblClick={() => save(props.name, [])}
                  />
                </th>
              )}
            </Index>
          </tr>
        </thead>
        {props.children}
      </table>
      </div>
      <Show when={extent() > 0}>
        <div ref={(el) => { refs.bar = el; el.scrollLeft = refs.scroll?.scrollLeft ?? 0 }}
          class="eval-table-bar kilo-scrollbar" tabIndex={0}
          aria-label={props.name}
          onScroll={(event) => { if (refs.scroll) refs.scroll.scrollLeft = event.currentTarget.scrollLeft }}>
          <div style={{ width: extent() + "px", height: "1px" }} />
        </div>
      </Show>
    </div>
  )
}

export default Table
