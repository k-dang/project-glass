import { SqliteClient } from "@effect/sql-sqlite-node"
import { assert, it } from "@effect/vitest"
import { Context, Deferred, Effect, Fiber, Layer } from "effect"
import { SqlClient } from "effect/sql"
import { signalingSqlClient } from "./signalingSqlClient"

const databaseWith = (reached: Deferred.Deferred<void>) =>
  signalingSqlClient("INSERT INTO marks", reached).pipe(
    Layer.provide(SqliteClient.layer({ filename: ":memory:" })),
  )

it.effect("completes the signal right after the named statement runs, not before", () =>
  Effect.gen(function* () {
    const reached = yield* Deferred.make<void>()
    const database = yield* Layer.build(databaseWith(reached))
    const sql = Context.get(database, SqlClient.SqlClient)

    yield* sql`CREATE TABLE marks (id INTEGER)`
    assert.isFalse(yield* Deferred.isDone(reached))

    yield* sql`INSERT INTO marks (id) VALUES (1)`
    assert.isTrue(yield* Deferred.isDone(reached))
  }),
)

it.effect("lets a test interrupt a fiber that is waiting at the named statement", () =>
  Effect.gen(function* () {
    const reached = yield* Deferred.make<void>()
    const database = yield* Layer.build(databaseWith(reached))
    const sql = Context.get(database, SqlClient.SqlClient)

    yield* sql`CREATE TABLE marks (id INTEGER)`

    const writer = yield* Effect.forkChild(
      sql`INSERT INTO marks (id) VALUES (1)`.pipe(Effect.andThen(Effect.never)),
    )

    yield* Deferred.await(reached)
    yield* Fiber.interrupt(writer)

    const rows = yield* sql<{ readonly id: number }>`SELECT id FROM marks`

    assert.deepStrictEqual(rows, [{ id: 1 }])
  }),
)
