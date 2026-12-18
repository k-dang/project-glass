import { SwarmMessage, ThreadError, type Swarm } from "@glass/contracts"
import { Context, Effect, Layer, PubSub, Schema, Stream } from "effect"
import { SqlClient } from "effect/sql"
import { storedOr } from "./storedOr"
import { WriteLock } from "./writeLock"
import { memberOf } from "./SwarmStore"

const lock = WriteLock.keyed("SwarmConversation")

const stored = storedOr(() => new ThreadError({ message: "Couldn't open the Swarm conversation." }))

const message = Schema.fromJsonString(SwarmMessage)

const encode = Schema.encodeSync(message)

const decode = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ message })))

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const changed = yield* PubSub.unbounded<string>()

  const read = (id: string, member?: string, limit = -1) => {
    const addressed =
      member === undefined
        ? sql``
        : sql`AND (
      json_extract(message, '$.recipient') IS NULL OR
      json_extract(message, '$.recipient') = ${member} OR
      json_extract(message, '$.author') = ${member}
    )`

    return sql`SELECT message FROM swarm_message WHERE swarm_id = ${id} ${addressed} ORDER BY rowid DESC LIMIT ${limit}`.pipe(
      Effect.flatMap(decode),
      Effect.map((rows) => rows.map((row) => row.message).toReversed()),
      stored("read Swarm messages"),
    )
  }

  const watch = (id: string) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const updates = yield* PubSub.subscribe(changed)

        return Stream.concat(Stream.make(id), Stream.fromSubscription(updates)).pipe(
          Stream.filter((swarmId) => swarmId === id),
          Stream.mapEffect(() => read(id)),
        )
      }),
    )

  const post = (id: string, entry: SwarmMessage) =>
    lock.step(id, {
      check: Effect.void,
      save: () =>
        sql`INSERT INTO swarm_message (id, swarm_id, message)
      VALUES (${entry.id}, ${id}, ${encode(entry)}) ON CONFLICT(id) DO NOTHING RETURNING id`.pipe(
          stored("save a Swarm message"),
        ),
      apply: (_, saved) =>
        saved.length === 0 ? Effect.void : PubSub.publish(changed, id).pipe(Effect.asVoid),
    })

  const brief = (swarm: Swarm, self: string) => {
    const member = memberOf(swarm, self)

    if (!swarm.on || !member || (member.state !== "invited" && member.state !== "joined"))
      return Effect.succeed(JSON.stringify({ self, on: swarm.on, state: member?.state }))

    return read(swarm.id, self, 20).pipe(
      Effect.map((messages) =>
        JSON.stringify({
          self,
          on: swarm.on,
          objective: swarm.objective,
          firstProposer: swarm.members[0].threadId,
          plan: swarm.plan,
          planVersion: swarm.planVersion,
          members: swarm.members.map(({ threadId, name, state, doing, purpose, invitedBy }) => ({
            threadId,
            name,
            state,
            doing,
            purpose,
            invitedBy,
          })),
          messages: messages.map(({ author, audience, recipient, text }) => ({
            author,
            audience,
            recipient,
            text,
          })),
        }),
      ),
    )
  }

  return { post, watch, read, brief }
})

export class SwarmConversation extends Context.Service<
  SwarmConversation,
  Effect.Success<typeof make>
>()("@glass/server/SwarmConversation") {
  static readonly layer = Layer.effect(SwarmConversation, make)
}
