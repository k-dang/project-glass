import { SqliteClient } from "@effect/sql-sqlite-node"
import { assert, it } from "@effect/vitest"
import { Context, Deferred, Effect, Fiber, Layer } from "effect"
import { SqlClient } from "effect/sql"
import { signalingSqlClient } from "./signalingSqlClient"

const wrapped = (statement: RegExp) =>
  Effect.gen(function* () {
    const reached = yield* Deferred.make<void>()
    const inner = yield* Layer.build(SqliteClient.layer({ filename: ":memory:" }))
    const innerSql = Context.get(inner, SqlClient.SqlClient)

    const outer = yield* Layer.build(
      signalingSqlClient(statement, reached).pipe(
        Layer.provide(Layer.succeed(SqlClient.SqlClient, innerSql)),
      ),
    )

    return { reached, innerSql, sql: Context.get(outer, SqlClient.SqlClient) }
  })

it.effect("completes the signal right after the named statement runs, not before", () =>
  Effect.gen(function* () {
    const { reached, sql } = yield* wrapped(/^INSERT INTO marks\b/)

    yield* sql`CREATE TABLE marks (id INTEGER)`
    assert.isFalse(yield* Deferred.isDone(reached))

    yield* sql`INSERT INTO marks (id) VALUES (1)`
    assert.isTrue(yield* Deferred.isDone(reached))
  }),
)

it.effect("does not match a table whose name only starts with the named one", () =>
  Effect.gen(function* () {
    const { reached, sql } = yield* wrapped(/^UPDATE thread_turn\b/)

    yield* sql`CREATE TABLE thread_turn (id INTEGER)`
    yield* sql`CREATE TABLE thread_turn_part (id INTEGER)`
    yield* sql`UPDATE thread_turn_part SET id = 2`
    assert.isFalse(yield* Deferred.isDone(reached))

    yield* sql`UPDATE thread_turn SET id = 2`
    assert.isTrue(yield* Deferred.isDone(reached))
  }),
)

it.effect("does not signal for statements run on the inner client, as a migrator does", () =>
  Effect.gen(function* () {
    const { reached, innerSql, sql } = yield* wrapped(/^UPDATE thread_turn\b/)

    yield* innerSql`CREATE TABLE thread_turn (id INTEGER)`
    yield* innerSql`UPDATE thread_turn SET id = 2`
    assert.isFalse(yield* Deferred.isDone(reached))

    yield* sql`UPDATE thread_turn SET id = 3`
    assert.isTrue(yield* Deferred.isDone(reached))
  }),
)

it.effect("lets a test interrupt a fiber that is waiting at the named statement", () =>
  Effect.gen(function* () {
    const { reached, sql } = yield* wrapped(/^INSERT INTO marks\b/)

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
