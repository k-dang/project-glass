import { Deferred, Effect, Layer } from "effect"
import * as Reactivity from "effect/reactivity/Reactivity"
import { SqlClient, type SqlConnection, Statement } from "effect/sql"

const afterMatching = (
  connection: SqlConnection.Connection,
  matches: (sql: string) => boolean,
  reached: Deferred.Deferred<void>,
): SqlConnection.Connection => {
  const signal = Deferred.succeed(reached, undefined)

  const around = <A, E, R>(sql: string, effect: Effect.Effect<A, E, R>) =>
    matches(sql) ? Effect.tap(effect, () => signal) : effect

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

export const signalingSqlClient = (statement: string, reached: Deferred.Deferred<void>) =>
  Layer.effect(
    SqlClient.SqlClient,
    Effect.gen(function* () {
      const inner = yield* SqlClient.SqlClient

      return yield* SqlClient.make({
        acquirer: Effect.map(inner.reserve, (connection) =>
          afterMatching(connection, (sql) => sql.includes(statement), reached),
        ),
        spanAttributes: [],
        compiler: Statement.makeCompilerSqlite(),
        beginTransaction: "BEGIN IMMEDIATE",
        releaseSavepoint: (name) => `RELEASE SAVEPOINT ${name}`,
      })
    }).pipe(Effect.provide(Reactivity.layer)),
  )
