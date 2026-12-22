/**
 * Overlay radar. Axes are passed in so five model dimensions and eight agent domains share it.
 */

import { Component, For, Show, createMemo } from "solid-js"

const TINT = [
  "var(--vscode-charts-green, #3fb950)",
  "var(--vscode-charts-orange, #d18616)",
  "var(--vscode-charts-blue, #3b8eea)",
  "var(--vscode-charts-purple, #a371f7)",
]

const LEVELS = [0.2, 0.4, 0.6, 0.8, 1]

interface Axis {
  id: string
  label: string
}

interface Series {
  id: string
  name: string
  score: (id: string) => number | null
  overall?: number | null
}

interface Props {
  axes: Axis[]
  series: Series[]
}

function clip(n: number | null) {
  if (n === null) return 0
  if (n < 0) return 0
  if (n > 100) return 1
  return n / 100
}

function anchor(a: number): "start" | "middle" | "end" {
  const c = Math.cos(a)
  if (c > 0.35) return "start"
  if (c < -0.35) return "end"
  return "middle"
}

function shift(a: number, n: number) {
  const s = Math.sin(a)
  const extra = (n - 1) * 14
  if (s < -0.35) return -4 - extra
  if (s > 0.35) return 12
  return 4 - extra / 2
}

function geom(roomy: boolean) {
  if (roomy) return { w: 760, h: 560, cx: 380, cy: 280, r: 150, gap: 1.2 }
  return { w: 440, h: 440, cx: 220, cy: 220, r: 138, gap: 1.24 }
}

const Radar: Component<Props> = (props) => {
  const box = createMemo(() => geom(props.axes.some((row) => row.label.includes("\n"))))

  const spot = (i: number, t: number) => {
    const g = box()
    const n = Math.max(props.axes.length, 1)
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / n
    return { x: g.cx + g.r * t * Math.cos(a), y: g.cy + g.r * t * Math.sin(a), a }
  }

  const ring = (t: number) =>
    props.axes
      .map((_, i) => {
        const p = spot(i, t)
        return `${p.x.toFixed(1)},${p.y.toFixed(1)}`
      })
      .join(" ")

  const ticks = createMemo(() =>
    LEVELS.map((t) => {
      const p = spot(0, t)
      return { n: Math.round(t * 100), y: p.y }
    }),
  )

  const traces = createMemo(() =>
    props.series.map((row, i) => ({
      id: row.id,
      name: row.name,
      overall: row.overall,
      color: TINT[i % TINT.length],
      points: props.axes
        .map((axis, idx) => {
          const p = spot(idx, clip(row.score(axis.id)))
          return `${p.x.toFixed(1)},${p.y.toFixed(1)}`
        })
        .join(" "),
    })),
  )

  const axes = createMemo(() =>
    props.axes.map((row, i) => {
      const tag = spot(i, box().gap)
      const lines = row.label.split("\n")
      return {
        id: row.id,
        end: spot(i, 1),
        tag,
        lines,
        dy: shift(tag.a, lines.length),
        anchor: anchor(tag.a),
      }
    }),
  )

  return (
    <div class="eval-radar" classList={{ "eval-radar--wide": box().w > 500 }}>
      <svg class="eval-radar-svg" viewBox={`0 0 ${box().w} ${box().h}`} role="img">
        <For each={LEVELS}>{(t) => <polygon class="eval-radar-grid" points={ring(t)} />}</For>
        <For each={axes()}>
          {(row) => <line class="eval-radar-axis" x1={box().cx} y1={box().cy} x2={row.end.x} y2={row.end.y} />}
        </For>
        <For each={ticks()}>
          {(row) => (
            <text class="eval-radar-tick" x={box().cx + 6} y={row.y + 3}>
              {row.n}
            </text>
          )}
        </For>
        <For each={traces()}>
          {(row) => <polygon class="eval-radar-fill" points={row.points} fill={row.color} stroke={row.color} />}
        </For>
        <For each={axes()}>
          {(row) => (
            <text class="eval-radar-label" x={row.tag.x} y={row.tag.y + row.dy} text-anchor={row.anchor}>
              <For each={row.lines}>
                {(line, i) => (
                  <tspan x={row.tag.x} dy={i() === 0 ? 0 : 14}>
                    {line}
                  </tspan>
                )}
              </For>
            </text>
          )}
        </For>
      </svg>
      <div class="eval-radar-legend">
        <For each={traces()}>
          {(row) => (
            <span class="eval-radar-key">
              <span class="eval-radar-dot" style={{ background: row.color }} />
              {row.name}
              <Show when={typeof row.overall === "number"}>
                <span class="eval-radar-score">{row.overall?.toFixed(1)}</span>
              </Show>
            </span>
          )}
        </For>
      </div>
    </div>
  )
}

export default Radar
