import { SwarmMessage, SwarmPost, SwarmReceipt, ThreadError, type Swarm } from "@glass/contracts"
import { Context, Effect, Layer, PubSub, Schema, Stream } from "effect"
import { SqlClient, type Statement } from "effect/sql"
import { randomUUID } from "node:crypto"
import { Transcripts } from "./Transcripts"
import { storedOr } from "./storedOr"
import { WriteLock } from "./writeLock"
import { memberOf } from "./SwarmStore"

const lock = WriteLock.keyed("SwarmConversation")

const stored = storedOr(() => new ThreadError({ message: "Couldn't open the Swarm conversation." }))

const storedPost = Schema.fromJsonString(SwarmPost)

const encode = Schema.encodeSync(storedPost)

const decode = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      message: storedPost,
      deliveries: Schema.fromJsonString(Schema.Array(SwarmReceipt)),
    }),
  ),
)

const sameMessages = Schema.toEquivalence(Schema.Array(SwarmMessage))

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const transcripts = yield* Transcripts
  const changed = yield* PubSub.unbounded<string>()
  const notify = (id: string) => PubSub.publish(changed, id).pipe(Effect.asVoid)

  const select = (id: string, where: Statement.Fragment, limit = -1) =>
    sql`SELECT message, (
      SELECT json_group_array(json_object('id', d.id, 'threadId', d.thread_id,
        'state', d.state, 'problem', d.problem) ORDER BY d.rowid)
      FROM swarm_delivery d WHERE d.message_id = m.id
    ) AS deliveries FROM swarm_message m
    WHERE swarm_id = ${id} ${where} ORDER BY m.rowid DESC LIMIT ${limit}`.pipe(
      Effect.flatMap(decode),
      Effect.map((rows) =>
        rows.map(({ message, deliveries }) => ({ ...message, deliveries })).toReversed(),
      ),
      stored("read Swarm messages"),
    )

  const sharedHistory = (member: string) => sql`
    json_extract(message, '$.recipient') IS NULL
    AND NOT EXISTS (SELECT 1 FROM swarm_delivery WHERE message_id = m.id AND thread_id = ${member})
    AND (json_extract(message, '$.author') IS NOT NULL OR
      EXISTS (SELECT 1 FROM swarm_delivery WHERE message_id = m.id AND state = 'started'))`

  const read = (id: string, member: string) =>
    select(
      id,
      sql`AND (
      json_extract(message, '$.author') = ${member} OR
      EXISTS (SELECT 1 FROM swarm_delivery WHERE message_id = m.id AND thread_id = ${member} AND state = 'started') OR
      (${sharedHistory(member)})
    )`,
    )

  const watch = (id: string) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const updates = yield* PubSub.subscribe(changed)
        const queues = yield* transcripts.subscribeMaybeIdle

        const posts = Stream.fromSubscription(updates).pipe(
          Stream.filter((swarmId) => swarmId === id),
        )

        const queued = new Set<string>()

        return Stream.concat(Stream.make(id), Stream.merge(posts, queues)).pipe(
          Stream.filter((key) => key === id || queued.has(key)),
          Stream.chunks,
          Stream.mapEffect(() => select(id, sql``)),
          Stream.changesWith(sameMessages),
          Stream.tap((messages) =>
            Effect.sync(() => {
              queued.clear()

              for (const entry of messages)
                for (const d of entry.deliveries) if (d.state === "queued") queued.add(d.threadId)
            }),
          ),
        )
      }),
    )

  const lookup = (id: string, messageId: string) =>
    select(id, sql`AND m.id = ${messageId}`).pipe(Effect.map(([found]) => found))

  const post = (id: string, entry: SwarmPost, recipients?: ReadonlyArray<string>) =>
    lock.step(id, {
      check: lookup(id, entry.id).pipe(
        Effect.flatMap((existing) =>
          existing &&
          (existing.author !== entry.author ||
            existing.audience !== entry.audience ||
            existing.text !== entry.text ||
            existing.recipient !== entry.recipient)
            ? Effect.fail(
                new ThreadError({ message: "This message ID belongs to a different message." }),
              )
            : Effect.succeed(existing),
        ),
      ),
      save: (existing) =>
        existing
          ? Effect.succeed(existing)
          : Effect.gen(function* () {
              if (recipients?.length === 0)
                return yield* new ThreadError({
                  message: "Choose a joined peer to receive the message.",
                })
              yield* sql`INSERT INTO swarm_message (id, swarm_id, message) VALUES (${entry.id}, ${id}, ${encode(entry)})`

              const deliveries = (recipients ?? []).map((threadId): SwarmReceipt => ({
                id: randomUUID(),
                threadId,
                state: "pending",
                problem: null,
              }))

              if (deliveries.length > 0)
                yield* sql`INSERT INTO swarm_delivery ${sql.insert(
                  deliveries.map((delivery) => ({
                    id: delivery.id,
                    message_id: entry.id,
                    thread_id: delivery.threadId,
                  })),
                )}`

              return { ...entry, deliveries }
            }).pipe(sql.withTransaction, stored("save a Swarm message")),
      apply: (existing, saved) =>
        existing ? Effect.succeed(existing) : notify(id).pipe(Effect.as(saved)),
    })

  const outstanding = (id: string) =>
    select(
      id,
      sql`AND EXISTS (SELECT 1 FROM swarm_delivery WHERE message_id = m.id AND state IN ('pending', 'queued'))`,
    )

  const refuse = (id: string, deliveryId: string, problem: string) =>
    lock.step(id, {
      check: Effect.void,
      save: () =>
        sql`UPDATE swarm_delivery SET state = 'undelivered', problem = ${problem}
        WHERE id = ${deliveryId} AND state = 'pending'`.pipe(
          stored("record a blocked Swarm delivery"),
        ),
      apply: () => notify(id),
    })

  const brief = (swarm: Swarm, self: string, turnId: string) => {
    const member = memberOf(swarm, self)

    if (!swarm.on || !member || (member.state !== "invited" && member.state !== "joined"))
      return Effect.succeed(JSON.stringify({ self, on: swarm.on, state: member?.state }))

    return Effect.all(
      [
        select(swarm.id, sql`AND ${sharedHistory(self)}`, 20),
        select(
          swarm.id,
          sql`AND EXISTS (SELECT 1 FROM swarm_delivery d
        WHERE d.message_id = m.id AND d.thread_id = ${self}
        AND (d.id = ${turnId} OR d.batch_head = ${turnId}))`,
        ),
      ],
      { concurrency: 2 },
    ).pipe(
      Effect.map(([messages, requests]) =>
        JSON.stringify({
          self,
          on: swarm.on,
          objective: swarm.objective,
          firstProposer: swarm.members[0].threadId,
          requests: requests.map(({ text, planVersion }) => ({
            text,
            planVersion,
            checkOwnership: planVersion !== swarm.planVersion,
          })),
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

  return { post, watch, read, brief, outstanding, lookup, refuse, notify }
})

export class SwarmConversation extends Context.Service<
  SwarmConversation,
  Effect.Success<typeof make>
>()("@glass/server/SwarmConversation") {
  static readonly layer = Layer.effect(SwarmConversation, make)
}
