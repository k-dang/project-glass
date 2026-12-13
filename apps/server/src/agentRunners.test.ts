import * as NodeServices from "@effect/platform-node/NodeServices"
import { assert, it } from "@effect/vitest"
import { defaultHarnessSettings } from "@glass/contracts"
import { Effect, Fiber, Layer } from "effect"
import { TestClock } from "effect/testing"
import { mkdirSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { vi } from "vite-plus/test"
import { fixedSettings } from "../test/fixedSettings"
import { isolatedHome } from "../test/harness"
import {
  type Recording,
  readRecording,
  replaySpawner,
  type RunnerScenario,
  runnerScenarios,
  runnersLayer,
  scenarioTask,
  seedCheckout,
} from "../test/runnerReplay"
import { AgentRunners } from "./agentRunners"
import { SettingsStore } from "./SettingsStore"

const scenarioNamed = (name: string) => runnerScenarios.find((scenario) => scenario.name === name)!

const fixture = Effect.fnUntraced(function* (
  scenario: RunnerScenario,
  options: { hold?: boolean; recording?: Recording } = {},
) {
  const home = yield* isolatedHome
  const temporary = join(home, "tmp")
  const checkout = join(home, "checkout")
  mkdirSync(temporary)
  seedCheckout(checkout)

  for (const name of ["TMPDIR", "TEMP", "TMP"]) vi.stubEnv(name, temporary)

  const recording = options.recording ?? readRecording(scenario.name)
  const replay = replaySpawner(recording, { "<checkout>": checkout }, options)

  const run = Effect.gen(function* () {
    const runner = yield* (yield* AgentRunners).select(recording.engine)

    return yield* runner.run(scenarioTask(scenario, checkout))
  }).pipe(
    Effect.scoped,
    Effect.provide(
      runnersLayer({ "claude-code": join(home, "claude"), pi: join(home, "pi") }, replay.layer),
    ),
  )

  return {
    recording,
    replay,
    run,
    leftovers: () => readdirSync(temporary).filter((name) => name.startsWith("glass-agent-")),
  }
})

for (const scenario of runnerScenarios)
  it.live(`replays ${scenario.name} to the outcome the real CLI gave`, () =>
    Effect.gen(function* () {
      const f = yield* fixture(scenario)

      const outcome = yield* f.run.pipe(
        Effect.match({
          onSuccess: (answer) => ({ answer }),
          onFailure: (failure) => {
            for (const spawn of f.recording.spawns)
              if (spawn.stdout.trim().length > 20) assert.notInclude(failure.message, spawn.stdout)

            return { failure: failure.reason }
          },
        }),
      )

      assert.deepStrictEqual(outcome, f.recording.outcome)
      assert.deepStrictEqual(f.replay.unexpected, [])
      assert.strictEqual(f.replay.unused(), 0)
      assert.isEmpty(f.leftovers())
    }),
  )

for (const name of ["claude-answer", "pi-answer"])
  it.live(`stopping ${name} part-way stops the CLI and removes its directory`, () =>
    Effect.gen(function* () {
      const f = yield* fixture(scenarioNamed(name), { hold: true })

      const running = yield* Effect.forkChild(f.run)
      yield* f.replay.served(f.recording.spawns.length)
      yield* Fiber.interrupt(running)

      yield* f.replay.stopped(1)
      assert.isEmpty(f.leftovers())
    }),
  )

for (const name of ["claude-answer", "pi-answer"])
  it.effect(`times out ${name}'s readiness check, stops the CLI, and removes its directory`, () =>
    Effect.gen(function* () {
      const recording = readRecording(name)

      const readiness = {
        ...recording,
        spawns: recording.spawns.filter((spawn) => !spawn.args.includes("-p")),
      }

      const f = yield* fixture(scenarioNamed(name), { hold: true, recording: readiness })
      const running = yield* Effect.forkChild(f.run)
      yield* f.replay.served(readiness.spawns.length)
      yield* TestClock.adjust("30 seconds")

      const failure = yield* Fiber.join(running).pipe(Effect.flip)
      assert.strictEqual(failure.reason, "not-ready")
      assert.include(failure.message, "took too long")
      yield* f.replay.stopped(1)
      assert.isEmpty(f.leftovers())

      const retry = yield* fixture(scenarioNamed(name))
      assert.deepStrictEqual(yield* retry.run, { summary: "Fine." })
    }),
  )

const edited = (
  base: string,
  printed: (spawn: Recording["spawns"][number]) => boolean,
  from: string,
  to: string,
): Recording => {
  const recorded = readRecording(base)
  const target = recorded.spawns.find(printed)!
  assert.include(target.stdout, from)

  return {
    ...recorded,
    spawns: recorded.spawns.map((spawn) =>
      spawn === target ? { ...spawn, stdout: spawn.stdout.replaceAll(from, to) } : spawn,
    ),
  }
}

const piText = '{"type":"text","text":"{\\"summary\\":\\"Fine.\\"}"}'

for (const [name, base, from, to] of [
  ["a truncated pi answer", "pi-answer", '"stopReason":"stop"', '"stopReason":"length"'],
  ["a pi text block without text", "pi-answer", piText, `${piText},{"type":"text"}`],
  [
    "a pi answer that isn't JSON",
    "pi-answer",
    piText,
    '{"type":"text","text":"not JSON secret-should-not-leak"}',
  ],
  [
    "a Claude Code answer that isn't JSON",
    "claude-long-schema",
    '"result":"{\\"summary\\":\\"Fine.\\"}"',
    '"result":"not JSON secret-should-not-leak"',
  ],
  [
    "a Claude Code structured answer that doesn't match the schema",
    "claude-answer",
    '"structured_output":{"summary":"Fine."}',
    '"structured_output":{"secret-should-not-leak":true}',
  ],
] as const)
  it.live(`fails as unusable output for ${name}`, () =>
    Effect.gen(function* () {
      const f = yield* fixture(scenarioNamed(base), {
        recording: edited(base, (spawn) => spawn.args.includes("-p"), from, to),
      })

      const failure = yield* Effect.flip(f.run)
      assert.strictEqual(failure.reason, "unusable-output")
      assert.notInclude(failure.message, "secret-should-not-leak")
    }),
  )

it.live("refuses a Claude Code that can't restrict its tools", () =>
  Effect.gen(function* () {
    const f = yield* fixture(scenarioNamed("claude-read-only"), {
      recording: edited(
        "claude-read-only",
        (spawn) => spawn.args[0] === "--help",
        "--restricted",
        "--unrelated",
      ),
    })

    const failure = yield* Effect.flip(f.run)
    assert.strictEqual(failure.reason, "not-ready")
  }),
)

it.live("reports a runner whose executable is missing as not installed", () =>
  Effect.gen(function* () {
    const failures = yield* Effect.forEach(["claude-code", "pi"] as const, (harness) =>
      Effect.gen(function* () {
        const runner = yield* (yield* AgentRunners).select({ harness, model: null, effort: null })

        return runner
      }).pipe(
        Effect.scoped,
        Effect.flip,
        Effect.provide(
          runnersLayer({ "claude-code": "glass-missing-claude", pi: "glass-missing-pi" }),
        ),
      ),
    )

    assert.deepStrictEqual(
      failures.map((failure) => failure.reason),
      ["not-installed", "not-installed"],
    )
  }),
)

it.live("refuses to run on an Agent harness turned off after it was selected", () =>
  Effect.gen(function* () {
    const scenario = scenarioNamed("claude-answer")
    const home = yield* isolatedHome
    const checkout = join(home, "checkout")
    seedCheckout(checkout)
    const replay = replaySpawner(readRecording(scenario.name), { "<checkout>": checkout })
    let enabled = true

    const failure = yield* Effect.gen(function* () {
      const runner = yield* (yield* AgentRunners).select(readRecording(scenario.name).engine)
      enabled = false

      return yield* runner.run(scenarioTask(scenario, checkout))
    }).pipe(
      Effect.scoped,
      Effect.flip,
      Effect.provide(
        AgentRunners.layer.pipe(
          Layer.provide(replay.layer),
          Layer.provide(
            Layer.effect(
              SettingsStore,
              Effect.map(SettingsStore, (saved) =>
                SettingsStore.of({
                  ...saved,
                  read: () =>
                    Effect.map(saved.read(), (settings) => ({
                      ...settings,
                      harnesses: {
                        ...settings.harnesses,
                        "claude-code": { enabled, command: join(home, "claude") },
                      },
                    })),
                }),
              ),
            ),
          ),
          Layer.provide(fixedSettings(defaultHarnessSettings)),
          Layer.provide(NodeServices.layer),
          Layer.orDie,
        ),
      ),
    )

    assert.deepStrictEqual(
      [failure.reason, failure.message],
      ["not-ready", "Claude Code is turned off in Settings."],
    )
  }),
)

it.live("refuses an Agent harness turned off in Settings without starting it", () =>
  Effect.gen(function* () {
    const failure = yield* (yield* AgentRunners)
      .select({ harness: "pi", model: null, effort: null })
      .pipe(Effect.scoped, Effect.flip)

    assert.deepStrictEqual(
      [failure.reason, failure.message],
      ["not-ready", "pi is turned off in Settings."],
    )
  }).pipe(
    Effect.provide(
      AgentRunners.layer.pipe(
        Layer.provide(
          fixedSettings({
            ...defaultHarnessSettings,
            pi: { enabled: false, command: "glass-missing-pi" },
          }),
        ),
        Layer.provide(NodeServices.layer),
      ),
    ),
  ),
)
