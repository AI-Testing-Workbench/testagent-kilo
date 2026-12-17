import { For, Show, createMemo, createSignal, type Component } from "solid-js"
import { useLanguage } from "../../context/language"
import { formatDate } from "../../utils/date"
import { EVAL_DATASETS } from "../../../../src/shared/eval-suite"
import { color, ticks } from "./trend"
import type { EvalDataset, EvalModelReport } from "../../../../src/shared/eval-suite"

const width = 1000
const left = 60
const right = 978
const top = 24
const bottom = 286

const TrendChart: Component<{ points: EvalModelReport[]; datasets: EvalDataset[] }> = (props) => {
  const language = useLanguage()
  const [index, setIndex] = createSignal<number>()
  const [hidden, setHidden] = createSignal(new Set<string>())
  const series = createMemo(() => props.datasets.map((item, index) => {
    const position = EVAL_DATASETS.findIndex((row) => row.id === item.id)
    return { ...item, color: color(position < 0 ? EVAL_DATASETS.length + index : position) }
  }))
  const visible = createMemo(() => series().filter((item) => !hidden().has(item.id)))
  const score = (point: EvalModelReport, id: string) => {
    const value = point.datasets.find((item) => item.id === id)?.score
    return typeof value === "number" && Number.isFinite(value) ? value : null
  }
  const times = createMemo(() => props.points.map((point) => Date.parse(point.createdAt || "")))
  const x = (index: number) => {
    const values = times()
    const first = values[0]
    const last = values[values.length - 1]
    if (last === first) return (left + right) / 2
    return left + (values[index] - first) / (last - first) * (right - left)
  }
  const range = createMemo(() => {
    const values = props.points.flatMap((point) => visible().flatMap((item) => {
      const value = score(point, item.id)
      return value === null ? [] : [value]
    }))
    return values.reduce((range, value) => ({
      min: Math.min(range.min, value), max: Math.max(range.max, value),
    }), { min: 0, max: 100 })
  })
  const y = (value: number) => bottom - (value - range().min) / (range().max - range().min) * (bottom - top)
  const path = (id: string) => props.points.map((point, index) => {
    const value = score(point, id)
    if (value === null) return ""
    const previous = index ? score(props.points[index - 1], id) : null
    return (previous === null ? "M" : "L") + x(index) + "," + y(value)
  }).join(" ")
  const active = createMemo(() => Math.min(index() ?? props.points.length - 1, props.points.length - 1))
  const labels = createMemo(() => ticks(props.points.map((_, index) => x(index))))
  const move = (event: PointerEvent & { currentTarget: SVGSVGElement }) => {
    const bounds = event.currentTarget.getBoundingClientRect()
    const pos = (event.clientX - bounds.left) / bounds.width * width
    const next = props.points.reduce((best, _, index) =>
      Math.abs(x(index) - pos) < Math.abs(x(best) - pos) ? index : best, 0)
    setIndex(next)
  }
  const toggle = (id: string) => setHidden((prev) => {
    const next = new Set(prev)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })
  return (
    <div class="eval-trend">
      <div class="eval-trend-legend">
        <For each={series()}>{(item) => (
          <button type="button" class="eval-trend-key" aria-pressed={!hidden().has(item.id)} onClick={() => toggle(item.id)}>
            <span class="eval-trend-dot" style={{ background: item.color }} />
            {item.name}
            <Show when={props.points[active()]}>{" · "}{score(props.points[active()], item.id)?.toFixed(2) ?? "—"}</Show>
          </button>
        )}</For>
      </div>
      <Show when={props.points.some((point) => visible().some((item) => score(point, item.id) !== null))}
        fallback={<div class="eval-view-empty">{language.t("eval.trend.noScores")}</div>}>
        <svg class="eval-trend-svg" viewBox="0 0 1000 360" role="img" tabIndex={0}
          aria-label={language.t("eval.trend.chart")}
          onPointerMove={move}
          onKeyDown={(event) => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return
            event.preventDefault()
            setIndex(Math.max(0, Math.min(props.points.length - 1, active() + (event.key === "ArrowLeft" ? -1 : 1))))
          }}>
          <title>{language.t("eval.trend.chart")}</title>
          <For each={[0, 1, 2, 3, 4, 5]}>{(step) => {
            const value = () => range().min + step / 5 * (range().max - range().min)
            return (
              <g>
                <line x1={left} x2={right} y1={y(value())} y2={y(value())} class="eval-trend-grid" />
                <text x={left - 10} y={y(value()) + 4} text-anchor="end">{value().toFixed(0)}</text>
              </g>
            )
          }}</For>
          <For each={labels()}>{(index) => (
            <g>
              <text x={x(index)} y={bottom + 24} text-anchor={index === 0 ? "start" : index === props.points.length - 1 ? "end" : "middle"}>
                {formatDate(props.points[index].createdAt || "").split(" ")[0]}
              </text>
              <text x={x(index)} y={bottom + 43} text-anchor={index === 0 ? "start" : index === props.points.length - 1 ? "end" : "middle"}>
                {formatDate(props.points[index].createdAt || "").split(" ")[1]}
              </text>
            </g>
          )}</For>
          <Show when={active() >= 0}>
            <line x1={x(active())} x2={x(active())} y1={top} y2={bottom} class="eval-trend-cursor" />
          </Show>
          <For each={visible()}>{(item) => (
            <g>
              <path d={path(item.id)} fill="none" stroke={item.color} stroke-width="2" />
              <For each={props.points}>{(point, index) => (
                <Show when={score(point, item.id) !== null}>
                  <circle cx={x(index())} cy={y(score(point, item.id)!)} r={active() === index() ? 5 : 3}
                    fill={item.color} onClick={() => setIndex(index())}>
                    <title>{item.name + " · " + formatDate(point.createdAt || "") + " · " + score(point, item.id)?.toFixed(2) + " · " + point.executionId}</title>
                  </circle>
                </Show>
              )}</For>
            </g>
          )}</For>
        </svg>
      </Show>
      <Show when={props.points[active()]}>{(point) => (
        <div class="eval-trend-detail" aria-live="polite">
          <div>
            {formatDate(point().createdAt || "")} · {language.t("eval.trend.execution")} {point().executionId}
            <Show when={point().jobId}><span> · {point().jobId}</span></Show>
          </div>
        </div>
      )}</Show>
    </div>
  )
}

export default TrendChart
