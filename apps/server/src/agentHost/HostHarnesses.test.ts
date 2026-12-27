import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import { assert, it } from "@effect/vitest"
import { AgentModels, defaultHarnessSettings, type HarnessSettings } from "@glass/contracts"
import { Context, Effect, Layer, Predicate } from "effect"
import { settled, shown } from "../../test/hostHarnesses"
import { until } from "../../test/until"
import type { PiHarnessAdapter } from "./adapter"
import { HostGlassTools } from "./HostGlassTools"
import { HostHarnesses, type MakeHarnesses } from "./HostHarnesses"
import { HostThreads } from "./HostThreads"
import { Journal } from "./Journal"
import { HostThreadError } from "./protocol"

const notInstalled = (command: string) =>
  new HostThreadError({ message: `${command} isn't installed.` })

const listed = new AgentModels({
  defaultModel: null,
  models: [{ id: "model", name: "Model", efforts: [] }],
})

const adapter = (models: PiHarnessAdapter["models"]): PiHarnessAdapter => ({
  models,
  commands: () => Effect.die("This test does not list commands"),
  start: () => Effect.die("This test does not start Threads"),
  startReview: () => Effect.die("This test does not start reviews"),
  startGlobalChat: () => Effect.die("This test does not start the global chat"),
})

const piOnly = (command: string): HarnessSettings => ({
  "claude-code": { enabled: false, command: "claude" },
  pi: { enabled: true, command },
  codex: { enabled: false, command: "codex" },
})

const hostHarnesses = (make: MakeHarnesses) =>
  Layer.build(HostHarnesses.make(make, defaultHarnessSettings)).pipe(
    Effect.map((context) => Context.get(context, HostHarnesses)),
  )

it.live("probes each enabled harness when configured, and never one turned off", () =>
  Effect.gen(function* () {
    const probed: Array<string> = []

    const listing = (command: string) =>
      adapter(
        Effect.sync(() => {
          probed.push(command)

          return listed
        }),
      )

    const harnesses = yield* hostHarnesses((settings) =>
      Effect.succeed({
        "claude-code": listing(settings["claude-code"].command),
        pi: listing(settings.pi.command),
        codex: listing(settings.codex.command),
      }),
    )

    yield* harnesses.configure(piOnly("my-pi"), "all")

    assert.deepStrictEqual(shown(yield* settled(harnesses.statuses)), [
      "claude-code: Off",
      "pi: Usable",
      "codex: Off",
    ])
    assert.deepStrictEqual(probed, ["my-pi"])
  }).pipe(Effect.scoped),
)

it.live("pushes a harness's problem, then its models once its command is fixed", () =>
  Effect.gen(function* () {
    const harnesses = yield* hostHarnesses((settings) => {
      const { command } = settings.pi

      const pi = adapter(
        command === "missing" ? Effect.fail(notInstalled(command)) : Effect.succeed(listed),
      )

      return Effect.succeed({ "claude-code": pi, pi, codex: pi })
    })

    yield* harnesses.configure(piOnly("missing"), "all")
    assert.deepStrictEqual(shown(yield* settled(harnesses.statuses)), [
      "claude-code: Off",
      "pi: missing isn't installed.",
      "codex: Off",
    ])

    yield* harnesses.configure(piOnly("pi"), "changed")
    assert.deepStrictEqual(shown(yield* settled(harnesses.statuses)), [
      "claude-code: Off",
      "pi: Usable",
      "codex: Off",
    ])
  }).pipe(Effect.scoped),
)

it.live("checks a harness again when a Thread fails to start on it", () =>
  Effect.gen(function* () {
    let installed = true

    const pi: PiHarnessAdapter = {
      ...adapter(
        Effect.suspend(() =>
          installed ? Effect.succeed(listed) : Effect.fail(notInstalled("pi")),
        ),
      ),
      start: () => Effect.fail(notInstalled("pi")),
    }

    const context = yield* Layer.build(
      HostThreads.layer.pipe(
        Layer.provideMerge(
          HostHarnesses.make(
            () => Effect.succeed({ "claude-code": pi, pi, codex: pi }),
            defaultHarnessSettings,
          ),
        ),
        Layer.provideMerge(HostGlassTools.layer),
        Layer.provideMerge(Journal.layer),
        Layer.provide(NodeFileSystem.layer),
      ),
    )

    const harnesses = Context.get(context, HostHarnesses)
    const threads = Context.get(context, HostThreads)
    yield* Context.get(context, HostGlassTools).listening(0)

    yield* harnesses.configure(piOnly("pi"), "all")
    assert.deepStrictEqual(shown(yield* settled(harnesses.statuses)), [
      "claude-code: Off",
      "pi: Usable",
      "codex: Off",
    ])

    installed = false

    const started = yield* threads
      .start({
        threadId: "thread",
        harness: "pi",
        folder: "thread",
        review: null,
        skills: [],
        lead: false,
        hasCheckout: true,
        sideChatOf: null,
      })
      .pipe(Effect.flip)

    assert.strictEqual(started.message, "pi isn't installed.")

    const rechecked = yield* until(harnesses.statuses, (statuses) =>
      Predicate.isTagged(statuses.pi, "Unusable"),
    )

    assert.deepStrictEqual(shown(rechecked), [
      "claude-code: Off",
      "pi: pi isn't installed.",
      "codex: Off",
    ])
  }).pipe(Effect.scoped),
)
