import { assert, it } from "@effect/vitest"
import { type HarnessStatuses, localPlace } from "@glass/contracts"
import { Effect, Option, Predicate, Stream } from "effect"
import { threadsFixture } from "../test/threadsFixture"

const shown = (statuses: HarnessStatuses) =>
  statuses.map((status) => `${status.harness}: ${status._tag}`)

it.live("turns a harness off on the running agent host when Settings change", () =>
  Effect.gen(function* () {
    const { client } = yield* threadsFixture

    const statuses = (until: (statuses: HarnessStatuses) => boolean) =>
      client
        .WatchHarnesses({ place: localPlace })
        .pipe(Stream.filter(until), Stream.runHead, Effect.map(Option.getOrThrow))

    yield* statuses((all) => all.every((status) => Predicate.isTagged(status, "Usable")))

    const saved = yield* client.GetHarnessSettings()

    yield* client.SetHarnessSettings({
      harnesses: { ...saved, pi: { ...saved.pi, enabled: false } },
    })

    const changed = yield* statuses((all) =>
      all.some((status) => status.harness === "pi" && Predicate.isTagged(status, "Off")),
    )

    assert.deepStrictEqual(shown(changed), ["claude-code: Usable", "pi: Off"])
  }).pipe(Effect.scoped),
)
