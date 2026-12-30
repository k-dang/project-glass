import { assert, it } from "@effect/vitest"
import type { LeadThread } from "@glass/contracts"
import { Deferred, Effect, Exit, Layer, Queue, Stream } from "effect"
import { SqlClient } from "effect/sql"
import { interruptedAt, signaled } from "../test/signalingSqlClient"
import { LeadThreads } from "./LeadThreads"

const later = (name: string) => ({ id: null, name, task: `${name}.`, waitsFor: null })

it.effect("saves a Thread in the database and the mirror when interrupted after the insert", () =>
  Effect.gen(function* () {
    const reached = yield* Deferred.make<void>()
    const database = yield* signaled("INSERT INTO lead_thread", reached)
    const seen = yield* Queue.unbounded<ReadonlyArray<LeadThread>>()

    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const leadThreads = yield* LeadThreads

      yield* leadThreads.watch().pipe(
        Stream.runForEach((all) => Queue.offer(seen, all)),
        Effect.forkChild,
      )

      assert.deepStrictEqual(yield* Queue.take(seen), [])

      const exit = yield* interruptedAt(leadThreads.save("lead-1", later("Greet")), reached)

      assert.isTrue(Exit.hasInterrupts(exit))

      const [mirrored] = yield* Queue.take(seen)

      assert.deepStrictEqual([mirrored?.leadId, mirrored?.unstarted?.name], ["lead-1", "Greet"])
      assert.deepStrictEqual(yield* sql`SELECT id, lead_id AS leadId FROM lead_thread`, [
        { id: mirrored?.id, leadId: "lead-1" },
      ])
    }).pipe(Effect.provide(LeadThreads.layer.pipe(Layer.provideMerge(database))))
  }),
)
