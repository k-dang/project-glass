import { type EventKind, isGone, type PullRequestRef, type Thread } from "@glass/contracts"
import { Array as Arr, Context, Effect, Layer, Option, Predicate, Stream } from "effect"
import { EventLog } from "./EventLog"
import { Subscriptions, type SubscriptionState } from "./Subscriptions"
import { Threads } from "./Threads"
import { Transcripts } from "./Transcripts"
import { isTelling } from "./updateDelivery"
import { changed, pendingOf } from "./Updates"

export interface PullRequestStanding {
  readonly pullRequest: PullRequestRef
  readonly kinds: ReadonlyArray<EventKind>
  readonly thread: Thread
  readonly state: "handling" | "tried"
}

export class PullRequestStandings extends Context.Service<
  PullRequestStandings,
  {
    readonly watch: () => Stream.Stream<ReadonlyArray<PullRequestStanding>>
  }
>()("@glass/server/PullRequestStandings") {
  static readonly layer = Layer.effect(
    PullRequestStandings,
    Effect.gen(function* () {
      const threads = yield* Threads
      const subscriptions = yield* Subscriptions
      const transcripts = yield* Transcripts
      const eventLog = yield* EventLog

      const standingsOf = Effect.fnUntraced(function* (
        thread: Thread,
        states: ReadonlyArray<SubscriptionState>,
        beingTold: ReadonlySet<string>,
      ) {
        const pending = yield* pendingOf(
          eventLog,
          states,
          yield* transcripts.lastMessageTurn(thread.id),
          false,
        )

        return pending.flatMap((one): ReadonlyArray<PullRequestStanding> => {
          const { subject } = one.state

          return Predicate.isTagged(subject, "PullRequest")
            ? [
                {
                  pullRequest: subject.pullRequest,
                  kinds: one.state.kinds,
                  thread,
                  state:
                    beingTold.has(one.state.id) || isTelling(one) || one.updatesInARow === 0
                      ? "handling"
                      : "tried",
                },
              ]
            : []
        })
      })

      const standings = Effect.gen(function* () {
        const bySubscriber = Map.groupBy(
          yield* subscriptions.about("github"),
          ({ subscriber }) => subscriber,
        )

        if (bySubscriber.size === 0) return []

        const listed = Option.getOrElse(
          yield* threads.watch().pipe(Stream.runHead),
          (): ReadonlyArray<Thread> => [],
        )

        const byId = new Map(listed.map((thread) => [thread.id, thread]))

        const beingTold = new Set(
          (yield* transcripts.runningUpdates).flatMap(({ update }) =>
            update.subscriptions.map(({ subscriptionId }) => subscriptionId),
          ),
        )

        return yield* Effect.forEach(yield* subscriptions.subscribers, (threadId) => {
          const states = bySubscriber.get(threadId)
          const thread = byId.get(threadId)

          return states === undefined ||
            thread === undefined ||
            (thread.sandbox !== null && isGone(thread.sandbox.reach))
            ? Effect.succeed([])
            : standingsOf(thread, states, beingTold)
        }).pipe(Effect.map(Arr.flatten))
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Couldn't read what subscribed Threads are doing", cause).pipe(
            Effect.as<ReadonlyArray<PullRequestStanding>>([]),
          ),
        ),
      )

      return PullRequestStandings.of({
        watch: () =>
          changed([
            subscriptions.changes,
            eventLog.changes,
            threads.watch(),
            threads.keptGoing,
            transcripts.running,
          ]).pipe(Stream.mapEffect(() => standings)),
      })
    }),
  )
}
