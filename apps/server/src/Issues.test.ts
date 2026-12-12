import { SqliteClient, SqliteMigrator } from "@effect/sql-sqlite-node"
import { assert, it } from "@effect/vitest"
import { type Issue } from "@glass/contracts"
import { Context, Deferred, Effect, Exit, Fiber, Layer, Queue, Stream } from "effect"
import { SqlClient } from "effect/sql"
import { signalingSqlClient } from "../test/signalingSqlClient"
import { Issues } from "./Issues"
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

it.effect("lands an Issue in the database and the mirror when interrupted after the insert", () =>
  Effect.gen(function* () {
    const reached = yield* Deferred.make<void>()
    const database = yield* signaled(/^\s*INSERT INTO issue\b/, reached)
    const seen = yield* Queue.unbounded<ReadonlyArray<Issue>>()

    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const issues = yield* Issues

      yield* issues.watch().pipe(
        Stream.runForEach((all) => Queue.offer(seen, all)),
        Effect.forkChild,
      )

      assert.deepStrictEqual(yield* Queue.take(seen), [])

      const exit = yield* interruptedAt(
        issues.file("lead-1", { title: "Greet", description: "Say hello." }),
        reached,
      )

      assert.isTrue(Exit.hasInterrupts(exit))

      const mirrored = yield* Queue.take(seen)

      assert.deepStrictEqual(
        mirrored.map(({ leadId, number, title }) => ({ leadId, number, title })),
        [{ leadId: "lead-1", number: 1, title: "Greet" }],
      )

      const again = yield* issues.file("lead-1", { title: "Again", description: "More." })

      assert.equal(again.number, 2)
      assert.deepStrictEqual(
        yield* sql<{ readonly number: number; readonly title: string }>`
          SELECT number, title FROM issue WHERE lead_id = 'lead-1' ORDER BY number
        `,
        [
          { number: 1, title: "Greet" },
          { number: 2, title: "Again" },
        ],
      )
    }).pipe(Effect.provide(Issues.layer.pipe(Layer.provideMerge(database))))
  }),
)
