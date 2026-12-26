import { assert, it } from "@effect/vitest"
import { PartSet, TextPart } from "@glass/contracts"
import { Effect, Stream } from "effect"
import { join } from "node:path"
import { isolatedHome } from "../../test/harness"
import { openOutbox } from "./outbox"
import { Journal, LocalOutbox } from "./Journal"
import { HostReplaced } from "./protocol"

it.effect("refuses to replay another host's cursor, and ignores its acknowledgements", () =>
  Effect.gen(function* () {
    const journal = yield* Journal
    yield* journal.append(
      "agent",
      PartSet.make({ turnId: "turn", index: 0, part: TextPart.make({ text: "hi" }) }),
    )
    yield* journal.acknowledge("another host", 1)

    const refused = yield* journal.watch("another host", 0).pipe(Stream.runCollect, Effect.flip)
    assert.instanceOf(refused, HostReplaced)

    const [kept] = yield* journal.watch(journal.host, 0).pipe(Stream.take(1), Stream.runCollect)
    assert.equal(kept?.sequence, 1)
  }).pipe(Effect.provide(Journal.layer)),
)

it.live("keeps only the unacknowledged suffix across a local host exit", () =>
  Effect.gen(function* () {
    const path = join(yield* isolatedHome, "host")
    const event = PartSet.make({ turnId: "turn", index: 0, part: TextPart.make({ text: "hi" }) })

    const host = yield* Effect.gen(function* () {
      const outbox = yield* openOutbox(path)

      const journal = yield* Journal.pipe(
        Effect.provide(Journal.layer),
        Effect.provideService(LocalOutbox, outbox),
      )

      yield* journal.append("a", event)
      yield* journal.acknowledge(journal.host, 1)
      yield* journal.append("b", event)
      yield* journal.acknowledge("obsolete", 2)
      yield* openOutbox(path).pipe(Effect.scoped, Effect.flip)

      return journal.host
    }).pipe(Effect.scoped)

    const recovered = yield* openOutbox(path)
    assert.deepStrictEqual(yield* recovered.pending, [
      { host, entry: { sequence: 2, threadId: "b", event } },
    ])
  }).pipe(Effect.scoped),
)
