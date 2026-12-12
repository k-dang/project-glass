import { SqliteClient, SqliteMigrator } from "@effect/sql-sqlite-node"
import { assert, it } from "@effect/vitest"
import { Note } from "@glass/contracts"
import { Context, Deferred, Effect, Exit, Fiber, Layer, Queue, Stream } from "effect"
import { SqlClient } from "effect/sql"
import { signalingSqlClient } from "../test/signalingSqlClient"
import { LeadNotes } from "./LeadNotes"
import { migrationLoader } from "./Migrations"

const signaled = (statement: RegExp, reached: Deferred.Deferred<void>) =>
  Effect.gen(function* () {
    const innerContext = yield* Layer.build(SqliteClient.layer({ filename: ":memory:" }))
    const inner = Layer.succeed(SqlClient.SqlClient, Context.get(innerContext, SqlClient.SqlClient))

    yield* Layer.build(SqliteMigrator.layer({ loader: migrationLoader }).pipe(Layer.provide(inner)))

    return signalingSqlClient(statement, reached).pipe(Layer.provide(inner))
  })

const interruptedAt = <A, E>(effect: Effect.Effect<A, E>, reached: Deferred.Deferred<void>) =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(effect)

    yield* Deferred.await(reached)
    yield* Fiber.interrupt(fiber)

    return yield* Fiber.await(fiber)
  })

it.effect("lands a Note and tells its watchers when interrupted after the insert", () =>
  Effect.gen(function* () {
    const reached = yield* Deferred.make<void>()
    const database = yield* signaled(/^\s*INSERT INTO lead_note\b/, reached)
    const seen = yield* Queue.unbounded<ReadonlyArray<Note>>()

    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const leadNotes = yield* LeadNotes

      yield* sql`INSERT INTO lead (thread_id, mark) VALUES ('lead-1', 'compass')`
      yield* leadNotes.watch("lead-1").pipe(
        Stream.runForEach((notes) => Queue.offer(seen, notes)),
        Effect.forkChild,
      )

      assert.deepStrictEqual(yield* Queue.take(seen), [])

      const exit = yield* interruptedAt(
        leadNotes.write("lead-1", {
          name: "Plan",
          text: "Ship it.",
          version: null,
          writer: null,
        }),
        reached,
      )

      assert.isTrue(Exit.hasInterrupts(exit))

      const notes = yield* Queue.take(seen)

      assert.deepStrictEqual(
        notes.map(({ name, text, version, changedBy }) => ({ name, text, version, changedBy })),
        [{ name: "Plan", text: "Ship it.", version: 1, changedBy: null }],
      )

      const again = yield* leadNotes.write("lead-1", {
        name: "Plan",
        text: "Ship it again.",
        version: 1,
        writer: null,
      })

      assert.equal(again.version, 2)
      assert.deepStrictEqual(
        yield* sql<{ readonly text: string; readonly version: number }>`
          SELECT text, version FROM lead_note WHERE lead_id = 'lead-1' AND name = 'Plan'
        `,
        [{ text: "Ship it again.", version: 2 }],
      )
    }).pipe(Effect.provide(LeadNotes.layer.pipe(Layer.provideMerge(database))))
  }),
)
