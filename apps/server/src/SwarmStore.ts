import {
  harnessDefinitions,
  NewSwarm,
  Swarm,
  type SwarmMember,
  type SwarmPeer,
  ThreadError,
} from "@glass/contracts"
import {
  Array as Arr,
  Context,
  DateTime,
  Effect,
  Layer,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect"
import { SqlClient } from "effect/sql"
import { randomUUID } from "node:crypto"
import { storedOr } from "./storedOr"
import { WriteLock } from "./writeLock"

const lock = WriteLock.keyed("SwarmStore")

export const swarmWork = WriteLock.keyed("Swarm.work")

const stored = storedOr(() => new ThreadError({ message: "Couldn't save the Swarm. Try again." }))

const record = Schema.fromJsonString(Swarm)

const encode = Schema.encodeSync(record)

const decode = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ record })))

const sameRequest = Schema.toEquivalence(NewSwarm)

export const swarmBranch = (id: string) => `swarm/${id}`

export const newMember = (
  { harness, model, effort }: SwarmPeer,
  number: number,
  since: DateTime.Utc,
): SwarmMember => ({
  threadId: randomUUID(),
  since,
  name: `${harnessDefinitions[harness].name} ${number}`,
  harness,
  model,
  effort,
  invitedBy: null,
  purpose: null,
  state: "invited",
  problem: null,
  doing: null,
})

export const memberOf = (swarm: Swarm, threadId: string) =>
  swarm.members.find((member) => member.threadId === threadId)

export const withMember = (
  swarm: Swarm,
  threadId: string,
  change: Partial<Pick<SwarmMember, "state" | "problem" | "doing" | "resolvedModel" | "automatic">>,
): Swarm => ({
  ...swarm,
  members: Arr.map(swarm.members, (member) =>
    member.threadId === threadId ? { ...member, ...change } : member,
  ),
})

type SwarmState = Pick<Swarm, "prepared" | "on" | "members" | "plan" | "planVersion">

type Change = (swarm: Swarm) => Effect.Effect<SwarmState, ThreadError>

export class SwarmStore extends Context.Service<
  SwarmStore,
  {
    readonly list: Effect.Effect<ReadonlyArray<Swarm>>
    readonly watch: () => Stream.Stream<ReadonlyArray<Swarm>>
    readonly find: (id: string) => Effect.Effect<Swarm, ThreadError>
    readonly ofThread: (threadId: string) => Effect.Effect<Swarm | undefined>
    readonly reserve: (input: NewSwarm) => Effect.Effect<Swarm, ThreadError>
    readonly update: (id: string, change: Change) => Effect.Effect<Swarm, ThreadError>
    readonly forget: (id: string) => Effect.Effect<void, ThreadError>
  }
>()("@glass/server/SwarmStore") {
  static readonly layer = Layer.effect(
    SwarmStore,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient

      const saved = yield* sql`SELECT record FROM swarm ORDER BY rowid DESC`.pipe(
        Effect.flatMap(decode),
        Effect.orDie,
      )

      const all = yield* SubscriptionRef.make<ReadonlyArray<Swarm>>(saved.map((row) => row.record))

      const lookup = (id: string) =>
        SubscriptionRef.get(all).pipe(
          Effect.map((swarms) => swarms.find((swarm) => swarm.id === id)),
        )

      const find = Effect.fnUntraced(function* (id: string) {
        const swarm = yield* lookup(id)

        if (swarm === undefined)
          return yield* new ThreadError({ message: "This Swarm no longer exists." })

        return swarm
      })

      const write = (id: string, check: Effect.Effect<Swarm, ThreadError>) =>
        lock.step(id, {
          check,
          save: (swarm) =>
            sql`INSERT INTO swarm (id, record) VALUES (${id}, ${encode(swarm)})
            ON CONFLICT(id) DO UPDATE SET record = excluded.record`.pipe(stored("save a Swarm")),
          apply: (swarm) =>
            SubscriptionRef.update(all, (current) =>
              current.some((s) => s.id === id)
                ? current.map((s) => (s.id === id ? swarm : s))
                : [swarm, ...current],
            ).pipe(Effect.as(swarm)),
        })

      const store = SwarmStore.of({
        list: SubscriptionRef.get(all),
        watch: () => SubscriptionRef.changes(all),
        find,
        forget: (id) =>
          lock.step(id, {
            check: find(id),
            save: () => sql`DELETE FROM swarm WHERE id = ${id}`.pipe(stored("remove a Swarm")),
            apply: () =>
              SubscriptionRef.update(all, (current) => current.filter((s) => s.id !== id)),
          }),
        ofThread: (threadId) =>
          SubscriptionRef.get(all).pipe(
            Effect.map((swarms) => swarms.find((swarm) => memberOf(swarm, threadId) !== undefined)),
          ),
        update: (id, change) =>
          write(
            id,
            Effect.gen(function* () {
              const swarm = yield* find(id)
              const { prepared, on, members, plan, planVersion } = yield* change(swarm)

              return { ...swarm, prepared, on, members, plan, planVersion }
            }),
          ),
        reserve: (input) =>
          write(
            input.id,
            Effect.gen(function* () {
              const existing = yield* lookup(input.id)

              if (existing !== undefined) {
                const peers = existing.members.filter((member) => member.purpose === null)

                if (!Arr.isArrayNonEmpty(peers) || !sameRequest(input, { ...existing, peers }))
                  return yield* new ThreadError({
                    message: "This launch already belongs to a different request.",
                  })

                return existing
              }

              if (
                input.recruitment !== "ask" &&
                input.recruitment !== "fixed" &&
                input.recruitment.limit < input.peers.length
              )
                return yield* new ThreadError({
                  message: "The total launch limit must include the starting team.",
                })
              const { peers, ...request } = input
              const createdAt = yield* DateTime.now

              return {
                ...request,
                createdAt,
                prepared: false,
                on: true,
                plan: { summary: "", assignments: {} },
                planVersion: 0,
                members: Arr.map(peers, (peer, index) => newMember(peer, index + 1, createdAt)),
              }
            }),
          ),
      })

      for (const { record: swarm } of saved) {
        if (!swarm.members.some((m) => m.state === "invited")) continue

        const admitted = yield* sql<{
          id: string
        }>`SELECT id FROM thread WHERE swarm_id = ${swarm.id}`.pipe(Effect.orDie)

        const ids = new Set(admitted.map((row) => row.id))

        if (swarm.members.some((m) => m.state === "invited" && ids.has(m.threadId)))
          yield* store
            .update(swarm.id, (current) =>
              Effect.succeed({
                ...current,
                members: Arr.map(current.members, (m) =>
                  m.state === "invited" && ids.has(m.threadId)
                    ? { ...m, state: "joined" as const }
                    : m,
                ),
              }),
            )
            .pipe(Effect.orDie)
      }

      return store
    }),
  )
}
