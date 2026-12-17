import { assert, it } from "@effect/vitest"
import { Context, Deferred, Effect, Fiber, Layer } from "effect"
import { SqlClient } from "effect/sql"
import { signaled } from "./signalingSqlClient"

const wrapped = Effect.gen(function* () {
  const reached = yield* Deferred.make<void>()
  const database = yield* signaled("INSERT INTO marks", reached)
  const sql = Context.get(yield* Layer.build(database), SqlClient.SqlClient)
  yield* sql`CREATE TABLE marks (id INTEGER)`

  return { reached, sql }
})

it.effect(
  "signals the outer commit containing the write and ignores rollback and other tables",
  () =>
    Effect.gen(function* () {
      const { reached, sql } = yield* wrapped
      yield* sql`CREATE TABLE marks_detail (id INTEGER)`
      yield* sql.withTransaction(sql`INSERT INTO marks_detail VALUES (1)`)
      yield* sql
        .withTransaction(
          sql`INSERT INTO marks VALUES (1)`.pipe(Effect.andThen(Effect.fail("rollback"))),
        )
        .pipe(Effect.ignore)

      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql
            .withTransaction(
              sql`INSERT INTO marks VALUES (2)`.pipe(Effect.andThen(Effect.fail("rollback"))),
            )
            .pipe(Effect.ignore)
          yield* sql`INSERT INTO marks_detail VALUES (2)`
        }),
      )
      assert.isFalse(yield* Deferred.isDone(reached))

      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql.withTransaction(sql`INSERT INTO marks VALUES (3)`)
          assert.isFalse(yield* Deferred.isDone(reached))
        }),
      )
      assert.isTrue(yield* Deferred.isDone(reached))
    }),
)

it.effect("completes the signal right after the named statement runs, not before", () =>
  Effect.gen(function* () {
    const { reached, sql } = yield* wrapped

    assert.isFalse(yield* Deferred.isDone(reached))

    yield* sql`INSERT INTO marks (id) VALUES (1)`
    assert.isTrue(yield* Deferred.isDone(reached))
  }),
)

it.effect("lets a test interrupt a fiber that is waiting at the named statement", () =>
  Effect.gen(function* () {
    const { reached, sql } = yield* wrapped

    const writer = yield* Effect.forkChild(
      sql`INSERT INTO marks (id) VALUES (1)`.pipe(Effect.andThen(Effect.never)),
    )

    yield* Deferred.await(reached)
    yield* Fiber.interrupt(writer)

    const rows = yield* sql<{ readonly id: number }>`SELECT id FROM marks`

    assert.deepStrictEqual(rows, [{ id: 1 }])
  }),
)
