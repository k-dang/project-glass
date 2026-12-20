import { assert, it } from "@effect/vitest"
import { SqliteClient, SqliteMigrator } from "@effect/sql-sqlite-node"
import { FollowedRepository, type NewSwarm } from "@glass/contracts"
import { Effect, Layer } from "effect"
import { randomUUID } from "node:crypto"
import { migrationLoader } from "./Migrations"
import { SwarmStore } from "./SwarmStore"

const database = SqliteMigrator.layer({ loader: migrationLoader }).pipe(
  Layer.provideMerge(SqliteClient.layer({ filename: ":memory:" })),
)

it.effect("reserves independent member ids once even across a concurrent retry and restart", () =>
  Effect.gen(function* () {
    const peer = { harness: "pi", model: null, effort: null } as const

    const input: NewSwarm = {
      id: randomUUID(),
      repository: new FollowedRepository({ owner: "glass", repo: "demo" }),
      baseBranch: "main",
      permissionMode: "default",
      recruitment: "ask",
      objective: "Trace a missing Turn",
      peers: [peer, peer],
    }

    const launched = yield* Effect.gen(function* () {
      const store = yield* SwarmStore

      const [first, again] = yield* Effect.all([store.reserve(input), store.reserve(input)], {
        concurrency: 2,
      })

      assert.deepStrictEqual(first, again)
      assert.equal(new Set(first.members.map((m) => m.threadId)).size, 2)

      return yield* store.update(input.id, (swarm) => Effect.succeed({ ...swarm, prepared: true }))
    }).pipe(Effect.provide(SwarmStore.layer))

    yield* Effect.gen(function* () {
      const store = yield* SwarmStore
      assert.deepStrictEqual(yield* store.reserve(input), launched)
      assert.deepStrictEqual(yield* store.ofThread(launched.members[0].threadId), launched)
      assert.isTrue(
        yield* Effect.isFailure(store.reserve({ ...input, objective: "Different work" })),
      )
    }).pipe(Effect.provide(SwarmStore.layer))
  }).pipe(Effect.provide(database)),
)
