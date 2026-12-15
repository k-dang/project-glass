export const THRESHOLDS = { minChange: 0.1, noisySpread: 0.15, minSamples: 3 } as const

export type Verdict = "improved" | "regressed" | "neutral" | "noisy" | "few"

type Samples = ReadonlyArray<number>

const quantile = (values: Samples, fraction: number) => {
  const sorted = values.toSorted((a, b) => a - b)
  const position = (sorted.length - 1) * fraction
  const below = sorted[Math.floor(position)] ?? NaN
  const above = sorted[Math.ceil(position)] ?? NaN

  return below + (above - below) * (position - Math.floor(position))
}

export const median = (values: Samples) => quantile(values, 0.5)

export const spread = (values: Samples) => {
  const middle = median(values)

  return middle === 0 ? 0 : (quantile(values, 0.75) - quantile(values, 0.25)) / middle
}

export const judge = (before: Samples, after: Samples): Verdict => {
  if (Math.min(before.length, after.length) < THRESHOLDS.minSamples) return "few"

  if (Math.max(spread(before), spread(after)) > THRESHOLDS.noisySpread) return "noisy"

  const from = median(before)
  const to = median(after)

  const apart =
    quantile(before, 0.75) < quantile(after, 0.25) || quantile(after, 0.75) < quantile(before, 0.25)

  if (!apart || Math.abs(to - from) < THRESHOLDS.minChange * Math.abs(from)) return "neutral"

  return to < from ? "improved" : "regressed"
}
