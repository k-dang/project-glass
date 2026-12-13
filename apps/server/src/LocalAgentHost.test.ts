import { assert, it } from "@effect/vitest"
import { type HarnessStatuses, localPlace } from "@glass/contracts"
import { Effect, Option, Predicate, Stream } from "effect"
import { join } from "node:path"
import { isolatedHome } from "../test/harness"
import { shown } from "../test/hostHarnesses"
import { threadsFixture, threadsFixtureWith } from "../test/threadsFixture"

it.live("turns a harness off on the running agent host when Settings change", () =>
  Effect.gen(function* () {
    const { client } = yield* threadsFixture

    const statuses = (until: (statuses: HarnessStatuses) => boolean) =>
      client
        .WatchHarnesses({ place: localPlace })
        .pipe(Stream.filter(until), Stream.runHead, Effect.map(Option.getOrThrow))

    yield* statuses((all) => Predicate.isTagged(all.pi, "Usable"))

    const saved = yield* client.GetHarnessSettings()

    yield* client.SetHarnessSettings({
      harnesses: { ...saved, pi: { ...saved.pi, enabled: false } },
    })

    const changed = yield* statuses((all) => Predicate.isTagged(all.pi, "Off"))

    assert.deepStrictEqual(shown(changed), ["claude-code: Usable", "pi: Off", "codex: Usable"])
  }).pipe(Effect.scoped),
)

it.live("says why no harness can run when the agent host can't start, except one turned off", () =>
  Effect.gen(function* () {
    const bundle = join(yield* isolatedHome, "agentHost.mjs")
    const { client } = yield* threadsFixtureWith({ agentHostBundle: bundle })
    const saved = yield* client.GetHarnessSettings()

    yield* client.SetHarnessSettings({
      harnesses: { ...saved, pi: { ...saved.pi, enabled: false } },
    })

    const hostless = yield* client.WatchHarnesses({ place: localPlace }).pipe(
      Stream.filter(
        (all) =>
          Predicate.isTagged(all.pi, "Off") && Predicate.isTagged(all["claude-code"], "Unusable"),
      ),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
    )

    assert.deepStrictEqual(shown(hostless), [
      "claude-code: Glass couldn't start the process that runs Threads. Try again; Glass's backend log has the details.",
      "pi: Off",
      "codex: Glass couldn't start the process that runs Threads. Try again; Glass's backend log has the details.",
    ])
  }).pipe(Effect.scoped),
)
