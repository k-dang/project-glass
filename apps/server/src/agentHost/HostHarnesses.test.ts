import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import { assert, it } from "@effect/vitest"
import {
  AgentModels,
  defaultHarnessSettings,
  type HarnessSettings,
  type HarnessStatuses,
} from "@glass/contracts"
import { Context, Effect, Layer, Option, Predicate, Stream } from "effect"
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
})

const hostHarnesses = (make: MakeHarnesses) =>
  Layer.build(HostHarnesses.make(make, defaultHarnessSettings)).pipe(
    Effect.map((context) => Context.get(context, HostHarnesses)),
  )

const settled = (harnesses: HostHarnesses["Service"]) =>
  harnesses.statuses.pipe(
    Stream.filter((statuses) =>
      statuses.every((status) => !Predicate.isTagged(status, "Checking")),
    ),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  )

const shown = (statuses: HarnessStatuses) =>
  statuses.map((status) =>
    Predicate.isTagged(status, "Unusable")
      ? `${status.harness}: ${status.problem}`
      : `${status.harness}: ${status._tag}`,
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
      }),
    )

    yield* harnesses.configure(piOnly("my-pi"))

    assert.deepStrictEqual(shown(yield* settled(harnesses)), ["claude-code: Off", "pi: Usable"])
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

      return Effect.succeed({ "claude-code": pi, pi })
    })

    yield* harnesses.configure(piOnly("missing"))
    assert.deepStrictEqual(shown(yield* settled(harnesses)), [
      "claude-code: Off",
      "pi: missing isn't installed.",
    ])

    yield* harnesses.configure(piOnly("pi"))
    assert.deepStrictEqual(shown(yield* settled(harnesses)), ["claude-code: Off", "pi: Usable"])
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
            () => Effect.succeed({ "claude-code": pi, pi }),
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

    yield* harnesses.configure(piOnly("pi"))
    assert.deepStrictEqual(shown(yield* settled(harnesses)), ["claude-code: Off", "pi: Usable"])

    installed = false

    const started = yield* threads
      .start({
        threadId: "thread",
        harness: "pi",
        folder: "thread",
        review: null,
        skills: [],
        lead: false,
      })
      .pipe(Effect.flip)

    assert.strictEqual(started.message, "pi isn't installed.")

    const rechecked = yield* harnesses.statuses.pipe(
      Stream.filter((statuses) =>
        statuses.some((status) => Predicate.isTagged(status, "Unusable")),
      ),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
    )

    assert.deepStrictEqual(shown(rechecked), ["claude-code: Off", "pi: pi isn't installed."])
  }).pipe(Effect.scoped),
)
