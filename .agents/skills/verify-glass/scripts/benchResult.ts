import type { Summary } from "./baseline.ts"
import { percent, shown } from "./table.ts"
import { judge, median, spread, THRESHOLDS, type Verdict } from "./verdict.ts"

export type SideName = "base" | "head"

export interface SideSummaries {
  readonly built: Summary | undefined
  readonly dev: Summary | undefined
}

interface Scenario {
  readonly name: string
  readonly from: keyof SideSummaries
  readonly metric: string
  readonly judged: boolean
}

const SCENARIOS: ReadonlyArray<Scenario> = [
  { name: "startup.contentMs", from: "built", metric: "startup.contentMs", judged: true },
  { name: "threads-list.readyMs", from: "built", metric: "threads-list.readyMs", judged: true },
  { name: "open-thread.readyMs", from: "built", metric: "open-thread.readyMs", judged: true },
  // WARNING: This lasts one or two display frames, so a single frame moves it past any threshold.
  { name: "pr-changes.readyMs", from: "built", metric: "pr-changes.readyMs", judged: false },
  {
    name: "open-heavy-thread.readyMs",
    from: "built",
    metric: "open-heavy-thread.readyMs",
    judged: false,
  },
  { name: "switch-thread.readyMs", from: "built", metric: "switch-thread.readyMs", judged: false },
  { name: "dev warm.readyMs", from: "dev", metric: "warm.readyMs", judged: true },
]

interface BenchSide {
  readonly n: number
  readonly median: number | null
  readonly spread: number | null
  readonly samples: ReadonlyArray<number>
}

interface BenchMetric {
  readonly name: string
  readonly unit: "ms"
  readonly judged: boolean
  readonly base: BenchSide
  readonly head: BenchSide
  readonly changePct: number | null
  readonly verdict: Verdict
}

type Overall = "improve" | "regress" | "neutral" | "inconclusive"

interface BenchRun {
  readonly baseSha: string
  readonly headSha: string
  readonly mergeBaseSha: string
  readonly harnessSha: string
  readonly harnessFrom: SideName
  readonly runner: { readonly os: string; readonly label: string }
  readonly scale: string
  readonly samples: {
    readonly launches: number
    readonly rounds: number
    readonly devLaunches: number
    readonly interleaved: true
  }
  readonly durationMs: number
}

const benchSide = (samples: ReadonlyArray<number>): BenchSide => ({
  n: samples.length,
  median: samples.length === 0 ? null : median(samples),
  spread: samples.length === 0 ? null : spread(samples),
  samples,
})

const overall = (verdicts: ReadonlySet<Verdict>, failure: string | undefined): Overall => {
  if (failure !== undefined) return "inconclusive"

  if (verdicts.has("regressed")) return "regress"

  if (verdicts.has("noisy") || verdicts.has("few")) return "inconclusive"

  return verdicts.has("improved") ? "improve" : "neutral"
}

const signed = (changePct: number | null) =>
  changePct === null ? "-" : `${changePct >= 0 ? "+" : ""}${changePct.toFixed(1)}%`

const milliseconds = ({ median: middle }: BenchSide) =>
  middle === null ? "-" : `${shown(middle)} ms`

const spreadOf = (side: BenchSide) => (side.spread === null ? "-" : percent(side.spread))

const reasons = ({ name, base, head, changePct, verdict }: BenchMetric) => {
  if (verdict === "neutral") return []

  if (verdict === "few")
    return [`${name} has too few samples: ${base.n} on base, ${head.n} on head`]

  if (verdict === "noisy")
    return [`${name} noisy: spread ${spreadOf(base)} on base, ${spreadOf(head)} on head`]

  return [`${name} ${verdict} ${signed(changePct)}`]
}

export const benchResult = (
  run: BenchRun,
  sides: Readonly<Record<SideName, SideSummaries>>,
  failure?: string,
) => {
  const metrics = SCENARIOS.map(({ name, from, metric, judged }): BenchMetric => {
    const base = benchSide(sides.base[from]?.metrics[metric] ?? [])
    const head = benchSide(sides.head[from]?.metrics[metric] ?? [])

    return {
      name,
      unit: "ms",
      judged,
      base,
      head,
      changePct: base.median && head.median ? (head.median / base.median - 1) * 100 : null,
      verdict: judge(base.samples, head.samples),
    }
  })

  const judged = metrics.filter((metric) => metric.judged)

  return {
    schemaVersion: 1,
    ...run,
    thresholds: THRESHOLDS,
    metrics,
    result: overall(new Set(judged.map(({ verdict }) => verdict)), failure),
    reasons: [
      ...(failure === undefined ? [] : [`The run failed: ${failure}`]),
      ...judged.flatMap(reasons),
    ],
  }
}

export type BenchResult = ReturnType<typeof benchResult>

export const benchMarkdown = (result: BenchResult) =>
  [
    `### bench: ${result.result}`,
    "",
    ...result.reasons.map((line) => `- ${line}`),
    "",
    "| Metric | Base | Head | Change | Spread base | Spread head | Samples | Verdict |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
    ...result.metrics.map(
      (metric) =>
        `| ${[
          metric.name,
          milliseconds(metric.base),
          milliseconds(metric.head),
          signed(metric.changePct),
          spreadOf(metric.base),
          spreadOf(metric.head),
          `${metric.base.n} / ${metric.head.n}`,
          metric.judged ? metric.verdict : `${metric.verdict} (not judged)`,
        ].join(" | ")} |`,
    ),
    "",
    `Medians. Spread is the middle half of a side's samples as a share of its median. A change counts at ${percent(THRESHOLDS.minChange)} or more when the two middle halves don't overlap; a spread over ${percent(THRESHOLDS.noisySpread)} is noisy. Inconclusive means not proven.`,
    "",
    `Merge base \`${result.mergeBaseSha.slice(0, 10)}\`, head \`${result.headSha.slice(0, 10)}\`, harness from ${result.harnessFrom} (\`${result.harnessSha.slice(0, 10)}\`), ${result.runner.label}, measured in ${(result.durationMs / 60_000).toFixed(1)} minutes.`,
    "",
  ].join("\n")

const CONCLUSIONS = {
  improve: "success",
  neutral: "success",
  regress: "failure",
  inconclusive: "neutral",
} as const satisfies Record<Overall, string>

const TITLE_LIMIT = 200

export const benchCheck = (result: BenchResult) => ({
  name: "bench",
  head_sha: result.headSha,
  status: "completed",
  conclusion: CONCLUSIONS[result.result],
  output: {
    title: [
      result.result === "inconclusive" ? "inconclusive (not proven)" : result.result,
      ...result.reasons,
    ]
      .join("; ")
      .slice(0, TITLE_LIMIT),
    summary: benchMarkdown(result),
  },
})
