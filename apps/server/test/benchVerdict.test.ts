import { assert, describe, it } from "@effect/vitest"
import { comparison, type Summary } from "../../../.agents/skills/profile-glass/scripts/baseline"
import { benchCheck, benchResult } from "../../../.agents/skills/profile-glass/scripts/benchResult"

const STEADY = [100, 101, 102, 103]

const summary = (metrics: Summary["metrics"]): Summary => ({
  commit: "0".repeat(40),
  dirty: false,
  at: "2026-12-14T00:00:00.000Z",
  scale: "threads=500",
  launches: 2,
  repeats: 2,
  metrics,
})

const STEADY_BUILT = {
  "startup.contentMs": STEADY,
  "threads-list.readyMs": STEADY,
  "open-thread.readyMs": STEADY,
  "pr-changes.readyMs": STEADY,
}

const side = (built: Summary["metrics"]) => ({
  built: summary({ ...STEADY_BUILT, ...built }),
  dev: summary({ "warm.readyMs": STEADY }),
})

const RUN = {
  baseSha: "a",
  headSha: "b",
  mergeBaseSha: "a",
  harnessSha: "a",
  harnessFrom: "base",
  runner: { os: "linux", label: "ubuntu-latest" },
  scale: "threads=500",
  samples: { launches: 2, rounds: 2, devLaunches: 2, interleaved: true },
  durationMs: 1,
} as const

const benched = (
  base: ReturnType<typeof side>,
  head: ReturnType<typeof side>,
  failure?: string,
) => {
  const result = benchResult(RUN, { base, head }, failure)

  return { result, conclusion: benchCheck(result).conclusion }
}

describe("compare and bench judge the same two summaries alike", () => {
  const cases = [
    ["slower by 10%", STEADY, [112, 112, 113, 114], "*", "regressed", "regress", "failure"],
    ["faster by 10%", STEADY, [89, 90, 90, 91], "*", "improved", "improve", "success"],
    ["slower by under 10%", STEADY, [109, 110, 110, 111], "", "neutral", "neutral", "success"],
    [
      "slower by 10% with overlapping halves",
      [94, 95, 105, 107],
      [104, 105, 115, 116],
      "",
      "neutral",
      "neutral",
      "success",
    ],
    [
      "a spread over 15%",
      STEADY,
      [200, 201, 299, 300],
      "noisy",
      "noisy",
      "inconclusive",
      "neutral",
    ],
    ["under 3 samples", STEADY, [200, 200], "few", "few", "inconclusive", "neutral"],
    ["no samples on one side", STEADY, [], "few", "few", "inconclusive", "neutral"],
  ] as const

  for (const [name, before, after, mark, verdict, overall, conclusion] of cases)
    it(`agrees on ${name}`, () => {
      const base = side({ "startup.contentMs": before })
      const head = side({ "startup.contentMs": after })

      const row = comparison(base.built, head.built).find((line) =>
        line.endsWith("startup.contentMs"),
      )

      const bench = benched(base, head)
      assert.isDefined(row)
      assert.strictEqual(/(noisy|few|\*)? *startup\.contentMs$/.exec(row ?? "")?.[1] ?? "", mark)
      assert.strictEqual(bench.result.metrics[0]?.verdict, verdict)
      assert.strictEqual(bench.result.result, overall)
      assert.strictEqual(bench.conclusion, conclusion)
    })
})

describe("bench's overall result", () => {
  const slower = STEADY.map((value) => value * 1.5)
  const faster = STEADY.map((value) => value / 1.5)
  const noisy = [100, 101, 199, 200]

  it("is regress when anything judged regressed, whatever else improved or was noisy", () => {
    const head = side({
      "startup.contentMs": slower,
      "threads-list.readyMs": faster,
      "open-thread.readyMs": noisy,
    })

    assert.strictEqual(benched(side({}), head).result.result, "regress")
  })

  it("never claims an improvement beside a noisy metric", () => {
    const head = side({ "startup.contentMs": faster, "open-thread.readyMs": noisy })
    assert.strictEqual(benched(side({}), head).result.result, "inconclusive")
  })

  it("leaves out pr-changes, which is reported but too short to judge", () => {
    const { result } = benched(side({}), side({ "pr-changes.readyMs": slower }))
    assert.strictEqual(result.metrics.find(({ judged }) => !judged)?.verdict, "regressed")
    assert.strictEqual(result.result, "neutral")
  })

  it("proves nothing when the run failed, even with enough samples", () => {
    const failed = benched(side({}), side({ "startup.contentMs": faster }), "head: no marker")
    assert.strictEqual(failed.result.result, "inconclusive")
    assert.strictEqual(failed.conclusion, "neutral")
    assert.include(failed.result.reasons[0], "head: no marker")
  })
})
