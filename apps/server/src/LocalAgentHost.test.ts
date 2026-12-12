import { assert, it } from "@effect/vitest"
import { type HarnessStatuses, localPlace } from "@glass/contracts"
import { Effect, Option, Predicate, Stream } from "effect"
import { shown } from "../test/hostHarnesses"
import { threadsFixture } from "../test/threadsFixture"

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

    assert.strictEqual(shown(changed).at(-1), "pi: Off")
  }).pipe(Effect.scoped),
)
