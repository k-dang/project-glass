import { Deferred, Effect, Layer } from "effect"
import * as Reactivity from "effect/reactivity/Reactivity"
import { SqlClient, type SqlConnection, Statement } from "effect/sql"

const afterMatching = (
  connection: SqlConnection.Connection,
  statement: RegExp,
  reached: Deferred.Deferred<void>,
): SqlConnection.Connection => {
  const signal = Deferred.succeed(reached, undefined)

  const around = <A, E, R>(sql: string, effect: Effect.Effect<A, E, R>) =>
    statement.test(sql) ? Effect.tap(effect, () => signal) : effect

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

// WARNING: Match a whole table name with \b, as in /^UPDATE thread_turn\b/, which skips thread_turn_part; a bare substring does not. No g or y flag.
// WARNING: Run the migrator on the inner client; only statements sent through this wrapper signal, so migrations that UPDATE thread_turn never fire it.
// WARNING: A statement inside sql.withTransaction signals before COMMIT; an interrupt-between-writes test must wait for the commit after the signal.
export const signalingSqlClient = (statement: RegExp, reached: Deferred.Deferred<void>) =>
  Layer.effect(
    SqlClient.SqlClient,
    Effect.gen(function* () {
      const inner = yield* SqlClient.SqlClient

      return yield* SqlClient.make({
        acquirer: Effect.map(inner.reserve, (connection) =>
          afterMatching(connection, statement, reached),
        ),
        spanAttributes: [],
        compiler: Statement.makeCompilerSqlite(),
        beginTransaction: "BEGIN IMMEDIATE",
        releaseSavepoint: (name) => `RELEASE SAVEPOINT ${name}`,
      })
    }).pipe(Effect.provide(Reactivity.layer)),
  )
