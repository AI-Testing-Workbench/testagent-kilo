// testagent_change - new file (ported from upstream kilocode transcript-cache.ts;
// resetTranscriptCaches dropped: unused there and here, knip would flag it)
import type { CacheSnapshot } from "virtua"

const MEASUREMENT_LIMIT = 16
const SCROLL_LIMIT = 50

export interface LayoutMetrics {
  width: number
  ratio: number
  font: string
  size: string
  line: string
}

export type ScrollState =
  | { type: "bottom" }
  | {
      type: "anchor"
      key: string
      offset: number
    }

interface MeasurementState {
  keys: string
  layout: string
  cache: CacheSnapshot
}

const measurements = new Map<string, MeasurementState>()
const scrolls = new Map<string, ScrollState>()

function touch<T>(cache: Map<string, T>, key: string, value: T, limit: number) {
  cache.delete(key)
  cache.set(key, value)
  if (cache.size <= limit) return
  const oldest = cache.keys().next().value
  if (oldest !== undefined) cache.delete(oldest)
}

export function rowFingerprint(keys: readonly string[]) {
  return keys.map((key) => `${key.length}:${key}`).join("|")
}

export function layoutFingerprint(metrics: LayoutMetrics) {
  return [metrics.width, metrics.ratio, metrics.font, metrics.size, metrics.line]
    .map((value) => `${String(value).length}:${value}`)
    .join("|")
}

export function setMeasurement(id: string, keys: string, layout: string, cache: CacheSnapshot) {
  touch(measurements, id, { keys, layout, cache }, MEASUREMENT_LIMIT)
}

export function getMeasurement(id: string, keys: string, layout: string) {
  const value = measurements.get(id)
  if (!value) return undefined
  if (value.keys !== keys || value.layout !== layout) {
    measurements.delete(id)
    return undefined
  }
  touch(measurements, id, value, MEASUREMENT_LIMIT)
  return value.cache
}

export function setScroll(id: string, state: ScrollState) {
  touch(scrolls, id, state, SCROLL_LIMIT)
}

export function getScroll(id: string) {
  const value = scrolls.get(id)
  if (!value) return undefined
  touch(scrolls, id, value, SCROLL_LIMIT)
  return value
}

export function resolveAnchor(state: ScrollState | undefined, keys: readonly string[]) {
  if (!state || state.type === "bottom") return undefined
  const index = keys.indexOf(state.key)
  if (index < 0) return undefined
  return { index, offset: state.offset }
}

// testagent_change start - per-row measured heights, keyed by row key (not index,
// so they survive insertions). virtua hides any item whose size is still the -1
// sentinel until a ResizeObserver pass fills it in; on a long transcript the
// mount burst delays that pass, so freshly scrolled-to rows stay blank for ~1s.
// Feeding a cache where every index already has a size makes rows visible on the
// first frame; ResizeObserver still corrects the estimate afterwards.
const heights = new Map<string, number>()
const HEIGHT_LIMIT = 5000
const FALLBACK_HEIGHT = 96

export function rememberSizes(keys: readonly string[], cache: CacheSnapshot) {
  const [sizes] = cache as unknown as [number[], number]
  for (let i = 0; i < keys.length && i < sizes.length; i += 1) {
    const size = sizes[i]
    if (size !== undefined && size > 0) heights.set(keys[i]!, size)
  }
  while (heights.size > HEIGHT_LIMIT) {
    const oldest = heights.keys().next().value
    if (oldest === undefined) break
    heights.delete(oldest)
  }
}

export function estimatedCache(keys: readonly string[]): CacheSnapshot | undefined {
  if (keys.length === 0) return undefined
  let total = 0
  let seen = 0
  for (const key of keys) {
    const size = heights.get(key)
    if (size === undefined) continue
    total += size
    seen += 1
  }
  const fallback = seen > 0 ? Math.round(total / seen) : FALLBACK_HEIGHT
  const sizes = keys.map((key) => heights.get(key) ?? fallback)
  return [sizes, fallback] as unknown as CacheSnapshot
}
// testagent_change end
