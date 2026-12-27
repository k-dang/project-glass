import { SqliteClient, SqliteMigrator } from "@effect/sql-sqlite-node"
import { Context, Deferred, Effect, Fiber, Layer } from "effect"
import * as Reactivity from "effect/reactivity/Reactivity"
import { SqlClient, type SqlConnection, Statement } from "effect/sql"
import { migrationLoader } from "../src/Migrations"

export type SqlWrite =
  `${"INSERT INTO" | "INSERT OR IGNORE INTO" | "UPDATE" | "DELETE FROM"} ${string}`

const watchWrites = (
  connection: SqlConnection.Connection,
  target: SqlWrite,
  reached: Deferred.Deferred<void>,
): SqlConnection.Connection => {
  const signal = Deferred.succeed(reached, undefined)
  const transactions: Array<boolean> = []

  const completed = (sql: string) => {
    if (sql === "BEGIN IMMEDIATE" || sql.startsWith("SAVEPOINT ")) {
      transactions.push(false)

      return Effect.void
    }

    if (sql === "ROLLBACK") {
      transactions.length = 0

      return Effect.void
    }

    if (sql.startsWith("ROLLBACK TO SAVEPOINT ")) {
      transactions[transactions.length - 1] = false

      return Effect.void
    }

    const statement = sql.trimStart()

    const wrote =
      sql === "COMMIT" || sql.startsWith("RELEASE SAVEPOINT ")
        ? transactions.pop()
        : statement.startsWith(target) && !/\w/.test(statement.charAt(target.length))

    if (!wrote) return Effect.void

    if (transactions.length === 0) return signal

    transactions[transactions.length - 1] = true

    return Effect.void
  }

  const around = <A, E, R>(sql: string, effect: Effect.Effect<A, E, R>) =>
    Effect.tap(effect, () => completed(sql))

  return {
    ...connection,
    execute: (sql, params, transformRows) =>
      around(sql, connection.execute(sql, params, transformRows)),
    executeRaw: (sql, params) => around(sql, connection.executeRaw(sql, params)),
    executeValues: (sql, params) => around(sql, connection.executeValues(sql, params)),
    executeUnprepared: (sql, params, transformRows) =>
      around(sql, connection.executeUnprepared(sql, params, transformRows)),
  }
}

export const signaled = Effect.fnUntraced(function* (
  target: SqlWrite,
  reached: Deferred.Deferred<void>,
) {
  const migrated = yield* Layer.build(
    SqliteMigrator.layer({ loader: migrationLoader }).pipe(
      Layer.provideMerge(SqliteClient.layer({ filename: ":memory:" })),
    ),
  )

  const inner = Context.get(migrated, SqlClient.SqlClient)

  return Layer.effect(
    SqlClient.SqlClient,
    SqlClient.make({
      driver: inner.driver,
      acquirer: Effect.map(inner.reserve, (connection) => watchWrites(connection, target, reached)),
      spanAttributes: [],
      compiler: Statement.makeCompilerSqlite(),
      beginTransaction: "BEGIN IMMEDIATE",
      releaseSavepoint: (name) => `RELEASE SAVEPOINT ${name}`,
    }).pipe(Effect.provide(Reactivity.layer)),
  )
})

export const interruptedAt = Effect.fnUntraced(function* <A, E>(
  effect: Effect.Effect<A, E>,
  reached: Deferred.Deferred<void>,
) {
  const fiber = yield* Effect.forkChild(effect)
  yield* Deferred.await(reached)
  yield* Fiber.interrupt(fiber)

  return yield* Fiber.await(fiber)
})
