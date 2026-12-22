import { describe, expect, test } from "bun:test"
import { EVAL_DATASETS } from "../../src/shared/eval-suite"
import { color, ticks } from "../../webview-ui/src/components/eval/trend"

describe("model score trend display", () => {
  test("assigns a different stable color to every built-in dataset", () => {
    const colors = EVAL_DATASETS.map((_, index) => color(index))
    expect(new Set(colors).size).toBe(EVAL_DATASETS.length)
    expect(color(9)).toBe(colors[9])
  })

  test("keeps clustered timestamps apart while preserving the first and last labels", () => {
    const positions = [60, 61, 62, 260, 280, 460, 462, 800, 978]
    const selected = ticks(positions)
    expect(selected[0]).toBe(0)
    expect(selected.at(-1)).toBe(positions.length - 1)
    for (let i = 1; i < selected.length; i++) {
      expect(positions[selected[i]] - positions[selected[i - 1]]).toBeGreaterThanOrEqual(180)
    }
  })

  test("renders just one label for identical timestamps", () => {
    expect(ticks([500, 500, 500])).toEqual([0])
    expect(ticks([])).toEqual([])
  })
})
