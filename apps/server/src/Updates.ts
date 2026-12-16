import { ThreadError, Update, type UpdatedSubscription } from "@glass/contracts"
import { Array as Arr, DateTime, Effect, Exit, Layer, Predicate, Ref, Stream } from "effect"
import { EventLog } from "./EventLog"
import { Issues, type PendingReview } from "./Issues"
import { withLostNews, type LostWork, wakes } from "./cutOffTurns"
import { GlobalChat } from "./GlobalChat"
import { ThreadStandings } from "./ThreadStandings"
import { Subscriptions, type SubscriptionState } from "./Subscriptions"
import { Threads } from "./Threads"
import { Transcripts } from "./Transcripts"
import { cursorsOf, deliveredOf, isTelling, pendingFor, type Telling } from "./updateDelivery"
import { recordUnit } from "./wideEvents"

const RUN_AT_ONCE = 3

export const changed = (changes: ReadonlyArray<Stream.Stream<unknown, unknown>>) =>
  Stream.mergeAll(
    changes.map((change) =>
      change.pipe(
        Stream.catch((cause) =>
          Stream.fromEffect(Effect.logWarning("Stopped following a change Updates follow", cause)),
        ),
        Stream.as(undefined),
      ),
    ),
    { concurrency: "unbounded" },
  ).pipe(Stream.buffer({ capacity: 1, strategy: "sliding" }))

export const pendingOf = Effect.fnUntraced(function* (
  eventLog: EventLog["Service"],
  states: ReadonlyArray<SubscriptionState>,
  lastMessageTurn: string | null,
  settled: boolean,
) {
  const events = yield* eventLog
    .after(cursorsOf(states))
    .pipe(Effect.mapError(({ message }) => new ThreadError({ message })))

  const now = yield* DateTime.now

  return states.map((state) => pendingFor(state, events, lastMessageTurn, now, settled))
})

const updated = ({ state, standing: { events } }: Telling): UpdatedSubscription => ({
  subscriptionId: state.id,
  subject: state.subject,
  note: state.note,
  events,
})

const asUnitOfWork = <E, R>(
  subscriber: string,
  threadId: string,
  told: ReadonlyArray<Telling>,
  send: (started: (turnId: string) => Effect.Effect<void>) => Effect.Effect<unknown, E, R>,
) =>
  Effect.gen(function* () {
    const startedAt = yield* DateTime.now
    const turn = yield* Ref.make<string | undefined>(undefined)

    yield* send((turnId) => Ref.set(turn, turnId)).pipe(
      Effect.onExit(
        Effect.fnUntraced(function* (exit) {
          const turnId = yield* Ref.get(turn)

          if (turnId === undefined && Exit.isSuccess(exit)) return

          yield* recordUnit("Update", {
            startedAt,
            endedAt: yield* DateTime.now,
            exit,
            fields: {
              subscriber,
              thread_id: threadId,
              turn_id: turnId,
              subjects: told.map(({ state }) => state.subjectKey).join(),
              subscription_ids: told.map(({ state }) => state.id).join(),
              kinds: Arr.dedupe(
                told.flatMap(({ standing }) => standing.events.map(({ event }) => event._tag)),
              ).join(),
            },
          })
        }),
      ),
    )

    return (yield* Ref.get(turn)) !== undefined
  })

export const Updates = Layer.effectDiscard(
  Effect.gen(function* () {
    const issues = yield* Issues
    const threads = yield* Threads
    const global = yield* GlobalChat
    const subscriptions = yield* Subscriptions
    const transcripts = yield* Transcripts
    const eventLog = yield* EventLog
    const standings = yield* ThreadStandings

    const whenIdleFor = (subscriber: string): (typeof GlobalChat.Service)["whenIdle"] =>
      subscriber === global.id ? global.whenIdle : (effect) => threads.whenIdle(subscriber, effect)

    const undecidedOf = (leadId: string, lost: LostWork["mergeReviews"]) =>
      Effect.forEach(lost, ({ number }) => issues.lookup(leadId, number), { concurrency: 1 }).pipe(
        Effect.map((found) =>
          found.flatMap((issue): ReadonlyArray<PendingReview> => {
            if (!Predicate.isTagged(issue?.standing, "InProgress")) return []

            const { review } = issue.standing

            return review === undefined || review.pending ? [] : [{ issue, review }]
          }),
        ),
      )

    const sendUpdate = (
      subscriber: string,
      reviews: ReadonlyArray<PendingReview>,
      waits: Effect.Effect<void>,
    ) =>
      whenIdleFor(subscriber)((start, threadId, lost) =>
        Effect.gen(function* () {
          const lastMessageTurn = yield* transcripts.lastMessageTurn(threadId)

          const pending = yield* pendingOf(
            eventLog,
            yield* subscriptions.states(subscriber),
            lastMessageTurn,
            yield* standings.isSettled(subscriber),
          )

          const told = pending.filter(isTelling)
          const quiet = pending.filter(Predicate.not(isTelling))

          if (told.length === 0 && reviews.length === 0 && !wakes(lost))
            return yield* subscriptions.deliver(deliveredOf(quiet))

          if ((yield* transcripts.runningUpdates).length >= RUN_AT_ONCE) {
            yield* subscriptions.deliver(deliveredOf(quiet))

            return yield* waits
          }

          const undecided = [
            ...(yield* undecidedOf(subscriber, lost?.mergeReviews ?? [])),
            ...reviews,
          ]

          const mergeReviews = undecided.map(({ issue, review }) => {
            const { pullRequest, revision } = review
            const request = { number: issue.number, pullRequest, revision }

            return review.closed ? { ...request, closed: review.closed } : request
          })

          const context = Update.make({
            subscriptions: withLostNews(lost?.subscriptions ?? [], told.map(updated)),
            ...(Arr.isArrayNonEmpty(mergeReviews) && { mergeReviews }),
            ...(lost !== null && { cutOff: lost.cutOff }),
          })

          return yield* issues.deliverReviews(undecided, (record) =>
            asUnitOfWork(subscriber, threadId, told, (started) =>
              start(
                {
                  message: "",
                  images: lost?.images ?? [],
                  feedback: lost?.feedback ?? [],
                  context,
                  redelivers: subscriber === global.id,
                },
                (turnId) =>
                  subscriptions
                    .deliver(deliveredOf(pending))
                    .pipe(Effect.andThen(record), Effect.andThen(started(turnId))),
              ),
            ),
          )
        }),
      )

    const waiting = yield* Ref.make<ReadonlyArray<string>>([])

    const sendUpdates = Effect.gen(function* () {
      const reviews = Map.groupBy(yield* issues.pendingReviews, ({ issue }) => issue.leadId)

      const subscribed = Arr.dedupe([
        ...(yield* transcripts.leadsToWake),
        ...(yield* subscriptions.subscribers),
        ...reviews.keys(),
      ])

      const inLine = (yield* Ref.get(waiting)).filter((subscriber) =>
        subscribed.includes(subscriber),
      )

      const next = yield* Ref.make<ReadonlyArray<string>>([])

      yield* Effect.forEach(
        [...inLine, ...subscribed.filter((subscriber) => !inLine.includes(subscriber))],
        (subscriber) =>
          sendUpdate(
            subscriber,
            reviews.get(subscriber) ?? [],
            Ref.update(next, Arr.append(subscriber)),
          ).pipe(Effect.catch((cause) => Effect.logWarning("Couldn't send an Update", cause))),
        { concurrency: 1, discard: true },
      )

      yield* Ref.set(waiting, yield* Ref.get(next))
    }).pipe(
      Effect.catch((cause: ThreadError) =>
        Effect.logWarning("Couldn't read the Subscriptions", cause),
      ),
    )

    yield* changed([
      issues.watch(),
      subscriptions.changes,
      eventLog.changes,
      yield* transcripts.subscribeMaybeIdle,
      standings.watchSettled(),
    ]).pipe(
      Stream.runForEach(() => sendUpdates),
      Effect.forkScoped,
    )
  }),
)
