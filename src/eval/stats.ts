/** Summary numbers of the evaluation report. Values are per dataset item. */

export type Summary = { n: number; mean: number; std: number; low: number; high: number }

export const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length

export function std(values: number[]): number {
  if (values.length < 2) return 0
  const m = mean(values)
  return Math.sqrt(values.reduce((sum, v) => sum + (v - m) ** 2, 0) / (values.length - 1))
}

/** A small seeded generator, so the same results always give the same intervals. */
function random(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const RESAMPLES = 2000

/** Mean, spread and a 95% bootstrap interval of the mean over the items; null without values. */
export function summarize(values: number[]): Summary | null {
  if (!values.length) return null
  const next = random(1)
  const means = Array.from({ length: RESAMPLES }, () => mean(values.map(() => values[Math.floor(next() * values.length)]))).sort((a, b) => a - b)
  return { n: values.length, mean: mean(values), std: std(values), low: means[Math.floor(RESAMPLES * 0.025)], high: means[Math.floor(RESAMPLES * 0.975)] }
}
