import {
  type ChecksWaitSubject,
  type PullRequestRef,
  EventKind,
  type EventLogError,
  EventSource,
  isSchedule,
  ScheduleSubject,
  type PullRequestSubject,
  type StartedWorkSubject,
  Subscription,
  SubscriptionSubject,
  subjectKey,
  subjectSource,
  ThreadError,
} from "@glass/contracts"
import {
  Context,
  DateTime,
  Effect,
  Layer,
  Match,
  Predicate,
  Schema,
  Stream,
  Struct,
  SubscriptionRef,
} from "effect"
import { SqlClient, type Statement } from "effect/sql"
import { randomUUID } from "node:crypto"
import { EventLog, type NewEvent } from "./EventLog"
import { nextDue } from "./scheduleTimes"
import { storedOr } from "./storedOr"
import { Transcripts } from "./Transcripts"
import type { Delivered } from "./updateDelivery"

export interface NewSubscription<E> {
  readonly prepare: Effect.Effect<
    { readonly subject: SubscriptionSubject; readonly initial?: NewEvent | undefined },
    E
  >
  readonly kinds: ReadonlyArray<EventKind>
  readonly note: string
}

const KindsJson = Schema.fromJsonString(Schema.Array(EventKind))

const encodeKinds = Schema.encodeSync(KindsJson)

const SubjectJson = Schema.fromJsonString(SubscriptionSubject)

const encodeSubject = Schema.encodeSync(SubjectJson)

const storedFields = {
  id: Schema.String,
  subscriber: Schema.String,
  subjectKey: Schema.String,
  kinds: KindsJson,
  note: Schema.String,
  deliveredThrough: Schema.Int,
  updatesInARow: Schema.Int,
  afterMessage: Schema.NullOr(Schema.String),
  createdAt: Schema.DateTimeUtcFromString,
}

const StoredSubscription = Schema.Union([
  Schema.Struct({
    ...storedFields,
    source: EventSource.pick(["clock"]),
    subject: Schema.fromJsonString(ScheduleSubject),
    dueAfter: Schema.DateTimeUtcFromString,
  }),
  Schema.Struct({
    ...storedFields,
    source: EventSource.pick(["github", "glass"]),
    subject: SubjectJson,
    dueAfter: Schema.Null,
  }),
])

export type SubscriptionState = typeof StoredSubscription.Type

export interface DueAfterMove {
  readonly subscriptionId: string
  readonly at: DateTime.Utc
}

export type ScheduleState = Extract<SubscriptionState, { readonly source: "clock" }>

export const isScheduleState = (state: SubscriptionState): state is ScheduleState =>
  state.source === "clock"

const isoOrNull = (at: DateTime.Utc | null) => (at === null ? null : DateTime.formatIso(at))

const decodeStored = Schema.decodeUnknownEffect(Schema.Array(StoredSubscription))

const decodeSaved = Schema.decodeUnknownEffect(Schema.Tuple([StoredSubscription]))

const decodeSubscribers = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ subscriber: Schema.String })),
)

export interface AskedIn {
  readonly threadId: string
  readonly turnId: string | null
}

interface Following {
  readonly subject: StartedWorkSubject | typeof PullRequestSubject.Type
  readonly kinds: ReadonlyArray<EventKind>
  readonly note: string
  readonly since: DateTime.Utc
  readonly deliveredThrough?: number
}

export const subscriptionOf = (state: SubscriptionState) => {
  const fields = Struct.pick(state, ["id", "subscriber", "source", "subject", "kinds", "note"])

  return isScheduleState(state)
    ? new Subscription({ ...fields, nextDue: nextDue(state.subject, state.dueAfter) })
    : new Subscription(fields)
}

const sameSubscriptions = Schema.toEquivalence(Schema.Array(Subscription))

const stored = storedOr(
  () => new ThreadError({ message: "Couldn't read or save the Subscription." }),
)

const noEvents = ({ message }: EventLogError) => new ThreadError({ message })

export class Subscriptions extends Context.Service<
  Subscriptions,
  {
    readonly subscribe: <E>(
      subscriber: string,
      askedIn: AskedIn,
      input: NewSubscription<E>,
    ) => Effect.Effect<Subscription, ThreadError | E>
    readonly follow: (subscriber: string, following: Following) => Effect.Effect<void, ThreadError>
    readonly list: (subscriber: string) => Effect.Effect<ReadonlyArray<Subscription>, ThreadError>
    readonly watch: (subscriber: string) => Stream.Stream<ReadonlyArray<Subscription>, ThreadError>
    readonly end: (
      subscriber: string,
      subscriptionId: string,
    ) => Effect.Effect<boolean, ThreadError>
    readonly endAll: (subscriber: string) => Effect.Effect<void, ThreadError>
    readonly changes: Stream.Stream<unknown>
    readonly subscribers: Effect.Effect<ReadonlyArray<string>, ThreadError>
    readonly states: (
      subscriber: string,
    ) => Effect.Effect<ReadonlyArray<SubscriptionState>, ThreadError>
    readonly githubCoverage: Effect.Effect<
      {
        readonly pullRequests: ReadonlyArray<PullRequestRef>
        readonly waits: ReadonlyArray<ChecksWaitSubject>
      },
      ThreadError
    >
    readonly about: (
      source: EventSource,
    ) => Effect.Effect<ReadonlyArray<SubscriptionState>, ThreadError>
    readonly deliver: (delivered: ReadonlyArray<Delivered>) => Effect.Effect<void, ThreadError>
    readonly moveDueAfter: (moves: ReadonlyArray<DueAfterMove>) => Effect.Effect<void, ThreadError>
  }
>()("@glass/server/Subscriptions") {
  static readonly layer = Layer.effect(
    Subscriptions,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const transcripts = yield* Transcripts
      const eventLog = yield* EventLog
      const writes = yield* SubscriptionRef.make(0)

      const wrote = SubscriptionRef.update(writes, (count) => count + 1)

      const columns = sql`
        id, subscriber, source, subject, subject_key AS subjectKey, kinds,
        note, delivered_through AS deliveredThrough, updates_in_a_row AS updatesInARow,
        after_message AS afterMessage, due_after AS dueAfter, created_at AS createdAt
      `

      const matching = (condition: Statement.Fragment) =>
        sql`
          SELECT ${columns} FROM subscription WHERE ${condition} ORDER BY created_at, id
        `.pipe(Effect.flatMap(decodeStored), stored("read Subscriptions"))

      const list = (subscriber: string) =>
        matching(sql`subscriber = ${subscriber}`).pipe(
          Effect.map((found) => found.map(subscriptionOf)),
        )

      const subscribe = Effect.fn("Subscriptions.subscribe")(function* <E>(
        subscriber: string,
        { threadId, turnId }: AskedIn,
        input: NewSubscription<E>,
      ) {
        if (!(yield* transcripts.startedByMessage(threadId, turnId)))
          return yield* new ThreadError({
            message:
              "Only a Turn a message started can subscribe. Glass started this one, or it began by itself.",
          })

        const { subject, initial } = yield* input.prepare
        const source = subjectSource(subject)
        const deliveredThrough = yield* eventLog.latestId.pipe(Effect.mapError(noEvents))
        const createdAt = yield* DateTime.now

        const save = sql`
          INSERT INTO subscription ${sql.insert({
            id: randomUUID(),
            subscriber,
            source,
            subject: encodeSubject(subject),
            subject_key: subjectKey(subject),
            kinds: encodeKinds(input.kinds),
            note: input.note,
            delivered_through: deliveredThrough,
            due_after: isSchedule(subject) ? DateTime.formatIso(createdAt) : null,
            created_at: DateTime.formatIso(createdAt),
          })}
          ON CONFLICT (subscriber, source, subject_key)
          DO UPDATE SET kinds = excluded.kinds, note = excluded.note,
            delivered_through = excluded.delivered_through
          RETURNING ${columns}
        `.pipe(Effect.flatMap(decodeSaved), stored("save a Subscription"))

        const [saved] = yield* initial === undefined
          ? save
          : save.pipe(
              Effect.tap(() =>
                eventLog.insert(source, initial, createdAt).pipe(Effect.mapError(noEvents)),
              ),
              sql.withTransaction,
              stored("save a Subscription"),
            )

        yield* wrote

        return subscriptionOf(saved)
      })

      const follow = Effect.fn("Subscriptions.follow")(function* (
        subscriber: string,
        { subject, kinds, note, since, deliveredThrough }: Following,
      ) {
        const cursor =
          deliveredThrough ?? (yield* eventLog.latestIdAt(since).pipe(Effect.mapError(noEvents)))

        yield* sql`
          INSERT INTO subscription ${sql.insert({
            id: randomUUID(),
            subscriber,
            source: subjectSource(subject),
            subject: encodeSubject(subject),
            subject_key: subjectKey(subject),
            kinds: encodeKinds(kinds),
            note,
            delivered_through: cursor,
            created_at: DateTime.formatIso(since),
          })}
          ON CONFLICT (subscriber, source, subject_key) DO NOTHING
        `.pipe(stored("save a Subscription"))

        yield* wrote
      })

      const end = Effect.fn("Subscriptions.end")(function* (
        subscriber: string,
        subscriptionId: string,
      ) {
        const ended = yield* sql`
          DELETE FROM subscription WHERE id = ${subscriptionId} AND subscriber = ${subscriber}
          RETURNING id
        `.pipe(stored("end a Subscription"))

        yield* wrote

        return ended.length > 0
      })

      const endAll = Effect.fn("Subscriptions.endAll")(function* (subscriber: string) {
        yield* sql`DELETE FROM subscription WHERE subscriber = ${subscriber}`.pipe(
          stored("end a Thread's Subscriptions"),
        )

        yield* wrote
      })

      const deliver = (delivered: ReadonlyArray<Delivered>) =>
        Effect.forEach(
          delivered,
          ({ subscriptionId, next }) =>
            Match.valueTags(next, {
              Ends: () => sql`DELETE FROM subscription WHERE id = ${subscriptionId} RETURNING id`,
              Continues: ({ progress }) => sql`
              UPDATE subscription
              SET delivered_through = ${progress.deliveredThrough},
                updates_in_a_row = ${progress.updatesInARow},
                after_message = ${progress.afterMessage},
                due_after = ${isoOrNull(progress.dueAfter)}
              WHERE id = ${subscriptionId}
              RETURNING id
            `,
            }),
          { concurrency: 1 },
        ).pipe(
          stored("save what a Subscription delivered"),
          Effect.flatMap((rows) =>
            rows.every((row) => row.length > 0)
              ? Effect.void
              : Effect.fail(
                  new ThreadError({ message: "A Subscription ended before it was told." }),
                ),
          ),
          Effect.andThen(delivered.length > 0 ? wrote : Effect.void),
        )

      const moveDueAfter = (moves: ReadonlyArray<DueAfterMove>) =>
        moves.length === 0
          ? Effect.void
          : Effect.forEach(
              moves,
              ({ subscriptionId, at }) => sql`
                UPDATE subscription SET due_after = ${DateTime.formatIso(at)}
                WHERE id = ${subscriptionId}
              `,
              { concurrency: 1, discard: true },
            ).pipe(stored("move when a Subscription is due"), Effect.andThen(wrote))

      return Subscriptions.of({
        subscribe,
        follow,
        list,
        end,
        endAll,
        deliver,
        moveDueAfter,
        watch: (subscriber) =>
          SubscriptionRef.changes(writes).pipe(
            Stream.mapEffect(() => list(subscriber)),
            Stream.changesWith(sameSubscriptions),
          ),
        changes: SubscriptionRef.changes(writes),
        subscribers: sql`
          SELECT subscriber FROM subscription
          GROUP BY subscriber ORDER BY MIN(created_at), MIN(rowid)
        `.pipe(
          Effect.flatMap(decodeSubscribers),
          Effect.map((found) => found.map(({ subscriber }) => subscriber)),
          stored("read who has Subscriptions"),
        ),
        states: (subscriber) => matching(sql`subscriber = ${subscriber}`),
        githubCoverage: matching(sql`
          source = 'github' AND NOT EXISTS (
            SELECT 1 FROM event WHERE source = 'github' AND once = subscription.subject_key
          )
        `).pipe(
          Effect.map((rows) => ({
            pullRequests: rows.flatMap(({ subject }) =>
              Predicate.isTagged(subject, "PullRequest") ? [subject.pullRequest] : [],
            ),
            waits: rows.flatMap(({ subject }) =>
              Predicate.isTagged(subject, "ChecksWait") ? [subject] : [],
            ),
          })),
        ),
        about: (source) => matching(sql`source = ${source}`),
      })
    }),
  )
}
