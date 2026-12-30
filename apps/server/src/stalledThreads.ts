import type { TurnEnd } from "@glass/contracts"
import { Array as Arr, DateTime, Effect, Option, Predicate, Schema, Stream } from "effect"
import { SqlClient } from "effect/sql"
import { EventLog } from "./EventLog"
import { endedOnce } from "./GlassSource"
import { LeadThreads } from "./LeadThreads"
import { Subscriptions, type SubscriptionState } from "./Subscriptions"
import { ThreadPullRequests } from "./ThreadPullRequests"
import { Threads } from "./Threads"
import { Transcripts } from "./Transcripts"
import { endsWhenDue, isTelling } from "./updateDelivery"
import { changed, pendingOf } from "./Updates"
import { warn } from "./diagnosticLog"

export type Stalled = ReadonlyMap<string, DateTime.Utc>

const GoingThread = Schema.Struct({
  id: Schema.String,
  leadId: Schema.String,
  changedAt: Schema.DateTimeUtcFromString,
})

type GoingThread = typeof GoingThread.Type

const decodeGoing = Schema.decodeUnknownEffect(Schema.Array(GoingThread))

const sameStalled = Schema.toEquivalence(Schema.ReadonlyMap(Schema.String, Schema.DateTimeUtc))

const threadOf = (state: SubscriptionState) =>
  Predicate.isTagged(state.subject, "Thread") ? [state.subject.threadId] : []

const stalledSince = ({ id, leadId, changedAt }: GoingThread, ends: ReadonlyMap<string, TurnEnd>) =>
  Arr.reduce(
    [leadId, id].flatMap((threadId) => {
      const ended = ends.get(threadId)

      return ended === undefined ? [] : [ended.at]
    }),
    changedAt,
    (latest, at) => DateTime.max(latest, at),
  )

export const stalledThreads = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const threads = yield* Threads
  const transcripts = yield* Transcripts
  const subscriptions = yield* Subscriptions
  const eventLog = yield* EventLog
  const leadThreads = yield* LeadThreads
  const threadPullRequests = yield* ThreadPullRequests

  const owesUpdate = Effect.fnUntraced(function* (
    leadId: string,
    states: ReadonlyArray<SubscriptionState>,
  ) {
    const ends = yield* transcripts.lastEnds(states.flatMap(threadOf))

    const unreported = states.flatMap((state) =>
      threadOf(state).flatMap((threadId) => {
        const ended = ends.get(threadId)
        const once = ended === undefined ? null : endedOnce(threadId, ended, state.createdAt)

        return once === null ? [] : [once]
      }),
    )

    const reported = yield* eventLog.recorded("glass", unreported)

    if (unreported.some((once) => !reported.has(once))) return true

    const pending = yield* pendingOf(
      eventLog,
      states,
      yield* transcripts.lastMessageTurn(leadId),
      false,
    )

    return pending.some(isTelling)
  })

  const leadHearsAgain = Effect.fnUntraced(function* (leadId: string) {
    if ((yield* transcripts.owedWork(leadId)).due !== "withNews") return true

    const states = yield* subscriptions.states(leadId)

    if (states.some(({ subject }) => endsWhenDue(subject))) return true

    return states.length > 0 && (yield* owesUpdate(leadId, states))
  })

  const read = Effect.gen(function* () {
    const waiting = yield* transcripts.waitingNow

    const opened = yield* threadPullRequests
      .watch()
      .pipe(Stream.runHead, Effect.map(Option.getOrThrow))

    const withOpenPullRequest = new Set(
      opened.flatMap(({ threadId, state }) =>
        Predicate.isTagged(state, "Open") ? [threadId] : [],
      ),
    )

    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const going = yield* sql`
          SELECT t.id, t.lead_id AS leadId, t.changed_at AS changedAt
          FROM lead_thread t JOIN lead l ON l.thread_id = t.lead_id
          WHERE json_extract(t.standing, '$._tag') = 'Open'
            AND (t.unstarted = 'null' OR json_extract(t.unstarted, '$.waitsFor') IS NOT NULL)
            AND NOT EXISTS (
              SELECT 1 FROM lead_thread awaited
              WHERE awaited.id = json_extract(t.unstarted, '$.waitsFor')
                AND json_extract(awaited.standing, '$._tag') <> 'Closed'
            )
        `.pipe(Effect.flatMap(decodeGoing))

        const running = new Set(
          (yield* transcripts.unfinishedTurns).map(({ threadId }) => threadId),
        )

        const busy = (threadId: string) => running.has(threadId) || waiting.has(threadId)

        const unworked = going.filter(
          ({ id, leadId }) => !busy(leadId) && !busy(id) && !withOpenPullRequest.has(id),
        )

        const hearing = new Set(
          yield* Effect.filter(Arr.dedupe(unworked.map(({ leadId }) => leadId)), leadHearsAgain, {
            concurrency: 1,
          }),
        )

        const left = unworked.filter(({ leadId }) => !hearing.has(leadId))

        const ends = yield* transcripts.lastEnds(
          Arr.dedupe(left.flatMap(({ id, leadId }) => [leadId, id])),
        )

        const stalled: Stalled = new Map(left.map((one) => [one.id, stalledSince(one, ends)]))

        return stalled
      }),
    )
  })

  return changed([
    threadPullRequests.watch(),
    threads.watch(),
    leadThreads.watch(),
    transcripts.running,
    transcripts.waiting,
    subscriptions.changes,
    eventLog.changes,
  ]).pipe(
    Stream.mapEffect(() =>
      read.pipe(
        Effect.catch((cause) =>
          warn("Couldn't tell which Threads are Stalled", cause).pipe(
            Effect.as<Stalled>(new Map()),
          ),
        ),
      ),
    ),
    Stream.changesWith(sameStalled),
  )
})
