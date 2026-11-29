import { isRepeating, type ScheduleSubject } from "@glass/contracts"
import { DateTime, Effect, Match, Option, Predicate, Ref } from "effect"
import { EventLog } from "./EventLog"

export interface DueAfterMove {
  readonly subscriptionId: string
  readonly at: DateTime.Utc
}

interface StoredSchedule {
  readonly id: string
  readonly subject: ScheduleSubject
  readonly subjectKey: string
  readonly createdAt: DateTime.Utc
}

const lastDueOf = (eventLog: EventLog["Service"], subjectKey: string) =>
  eventLog.list({ limit: 1, about: { source: "clock", subjects: [subjectKey] } }).pipe(
    Effect.map(({ events }) =>
      Option.fromUndefinedOr(events[0]?.event).pipe(
        Option.flatMap((event) =>
          Predicate.isTagged(event, "ScheduleDue") ? Option.some(event.dueAt) : Option.none(),
        ),
      ),
    ),
    Effect.catch((cause) =>
      Effect.logWarning("Couldn't read when a Schedule last came due", cause).pipe(
        Effect.as(Option.none<DateTime.Utc>()),
      ),
    ),
  )

const seedOf =
  (eventLog: EventLog["Service"], startedAt: DateTime.Utc) =>
  ({ id, subject: { when }, subjectKey, createdAt }: StoredSchedule) =>
    Match.valueTags(when, {
      Once: () => Effect.succeed([]),
      Every: () => Effect.succeed([[id, DateTime.max(createdAt, startedAt)] as const]),
      Cron: () =>
        lastDueOf(eventLog, subjectKey).pipe(
          Effect.map((lastDue) => [[id, Option.getOrElse(lastDue, () => createdAt)] as const]),
        ),
    })

export const scheduleCursors = Effect.fnUntraced(function* (
  existing: ReadonlyArray<StoredSchedule>,
) {
  const eventLog = yield* EventLog
  const startedAt = yield* DateTime.now

  const seeded = yield* Effect.forEach(existing, seedOf(eventLog, startedAt))

  const cursors = yield* Ref.make<ReadonlyMap<string, DateTime.Utc>>(new Map(seeded.flat()))

  return {
    dueAfterOf: Ref.get(cursors).pipe(
      Effect.map(
        (dueAfter) =>
          ({ id, createdAt }: { readonly id: string; readonly createdAt: DateTime.Utc }) =>
            dueAfter.get(id) ?? createdAt,
      ),
    ),
    add: (id: string, { when }: ScheduleSubject, at: DateTime.Utc) =>
      isRepeating(when)
        ? Ref.update(cursors, (dueAfter) => new Map([...dueAfter, [id, at]]))
        : Effect.void,
    move: (moves: ReadonlyArray<DueAfterMove>) =>
      Ref.update(
        cursors,
        (dueAfter) =>
          new Map([
            ...dueAfter,
            ...moves.flatMap(({ subscriptionId, at }) =>
              dueAfter.has(subscriptionId) ? [[subscriptionId, at] as const] : [],
            ),
          ]),
      ),
    drop: (subscriptionIds: ReadonlyArray<string>) =>
      Ref.update(
        cursors,
        (dueAfter) => new Map([...dueAfter].filter(([id]) => !subscriptionIds.includes(id))),
      ),
  }
})
