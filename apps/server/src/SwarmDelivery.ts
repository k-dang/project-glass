import {
  type SendSwarmMessage,
  type Swarm,
  type SwarmMessage,
  type SwarmPost,
  ThreadError,
} from "@glass/contracts"
import { Context, DateTime, Effect, Layer } from "effect"
import { warn } from "./diagnosticLog"
import { SwarmConversation } from "./SwarmConversation"
import { SwarmStore, memberOf, swarmWork } from "./SwarmStore"
import { Threads } from "./Threads"
import { Transcripts } from "./Transcripts"

const make = Effect.gen(function* () {
  const store = yield* SwarmStore
  const conversation = yield* SwarmConversation
  const threads = yield* Threads
  const transcripts = yield* Transcripts

  const cancel = Effect.fnUntraced(function* (id: string, only?: string) {
    for (const message of yield* conversation.outstanding(id))
      for (const delivery of message.deliveries) {
        if (only !== undefined && delivery.threadId !== only) continue

        if (delivery.state === "queued")
          yield* transcripts
            .cancelQueued(delivery.threadId, delivery.id)
            .pipe(Effect.catchTag("QueuedMessageStarted", () => Effect.void))

        if (delivery.state === "pending")
          yield* conversation.refuse(id, delivery.id, "Canceled before starting.")
      }
  })

  const deliver = Effect.fnUntraced(function* (swarm: Swarm, message: SwarmMessage) {
    for (const d of message.deliveries) {
      if (d.state !== "pending") continue
      const refuse = (problem: string) => conversation.refuse(swarm.id, d.id, problem)

      if (
        memberOf(swarm, d.threadId)?.state !== "joined" ||
        (message.author !== null && memberOf(swarm, message.author)?.state !== "joined")
      ) {
        yield* refuse("This peer is no longer available.")
        continue
      }

      yield* threads.deliverSwarm(swarm.id, message, d).pipe(
        Effect.catchTags({
          ThreadNotFound: () => refuse("This Thread has been removed."),
          RequestWaiting: () => refuse("Waiting for the user to answer a request."),
          ThreadError: ({ message: problem }) => refuse(problem),
        }),
      )
    }
  })

  const send = Effect.fnUntraced(function* (swarm: Swarm, post: SwarmPost) {
    if (!swarm.on) return yield* new ThreadError({ message: "Turn the Swarm on first." })

    const recipients = swarm.members
      .filter(
        (m) =>
          m.state === "joined" &&
          (post.recipient === null || post.recipient === m.threadId) &&
          m.threadId !== post.author,
      )
      .map((m) => m.threadId)

    const saved = yield* conversation.post(swarm.id, post, recipients)

    if (!saved.deliveries.some((d) => d.state === "pending")) return saved
    yield* deliver(swarm, saved)
    yield* conversation.notify(swarm.id)
    const result = yield* conversation.lookup(swarm.id, saved.id)

    if (!result) return yield* new ThreadError({ message: "This message no longer exists." })

    return result
  }, Effect.uninterruptible)

  for (const swarm of yield* store.list)
    if (swarm.on)
      for (const message of yield* conversation
        .outstanding(swarm.id)
        .pipe(
          Effect.catch((cause) =>
            warn("Couldn't load Swarm deliveries", cause).pipe(Effect.as([])),
          ),
        ))
        yield* deliver(swarm, message).pipe(
          Effect.catch((cause) => warn("Couldn't resume Swarm delivery", cause)),
        )

  return {
    cancel,
    send,
    fromUser: ({ id, messageId, ...post }: SendSwarmMessage) =>
      swarmWork.exclusive(
        id,
        Effect.gen(function* () {
          const swarm = yield* store.find(id)

          return yield* send(swarm, {
            planVersion: swarm.planVersion,
            id: messageId,
            ...post,
            author: null,
            sentAt: yield* DateTime.now,
          })
        }),
      ),
  }
})

export class SwarmDelivery extends Context.Service<SwarmDelivery, Effect.Success<typeof make>>()(
  "@glass/server/SwarmDelivery",
) {
  static readonly layer = Layer.effect(SwarmDelivery, make)
}
