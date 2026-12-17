// Distinct colors for the built-in datasets, kept stable when a single dataset is selected.
const colors = [
  "#e6194b", "#3cb44b", "#4363d8", "#f58231", "#911eb4", "#42d4f4",
  "#f032e6", "#9a6324", "#469990", "#e6beff", "#808000", "#ffd8b1",
  "#000075", "#aaffc3", "#800000", "#ffe119", "#808080", "#a9a9ff",
  "#ff7777", "#5fbe00", "#d77c00", "#c2a100",
]

export function color(index: number) {
  if (index < colors.length) return colors[index]
  return `hsl(${(index * 137.508) % 360} 70% 58%)`
}

// Keep full date/time labels apart on the fixed-width chart, including clustered timestamps.
export function ticks(positions: number[], gap = 180) {
  if (!positions.length) return []
  const first = positions.findIndex(Number.isFinite)
  if (first < 0) return []
  const last = positions.reduce((found, value, index) => Number.isFinite(value) ? index : found, first)
  const result = [first]
  for (let index = first + 1; index < last; index++) {
    if (positions[index] - positions[result[result.length - 1]] < gap) continue
    if (positions[last] - positions[index] < gap) continue
    result.push(index)
  }
  if (last !== first && positions[last] - positions[result[result.length - 1]] >= gap) result.push(last)
  return result
}
