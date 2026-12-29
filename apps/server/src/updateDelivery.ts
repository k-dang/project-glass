import {
  type Event,
  type EventKind,
  finalEventKinds,
  isRepeating,
  isSchedule,
  type LoggedEvent,
  type SubscriptionSubject,
  type Update,
  userEventKinds,
} from "@glass/contracts"
import { Array as Arr, Data, DateTime, Predicate, Struct } from "effect"
import type { SubjectEvent } from "./EventLog"
import { isScheduleState, type SubscriptionState } from "./Subscriptions"

export const GIVES_UP_AFTER = 3

type Progress = Pick<
  SubscriptionState,
  "deliveredThrough" | "updatesInARow" | "afterMessage" | "dueAfter"
>

type Next = Data.TaggedEnum<{
  Continues: { readonly progress: Progress }
  Ends: {}
}>

export const { Continues, Ends } = Data.taggedEnum<Next>()

type Standing = Data.TaggedEnum<{
  UpToDate: {}
  PassesOver: { readonly next: Next }
  Tells: { readonly events: Arr.NonEmptyReadonlyArray<LoggedEvent>; readonly next: Next }
  GaveUp: {}
}>

const Standing = Data.taggedEnum<Standing>()

export const { PassesOver, Tells } = Standing

export interface Pending {
  readonly state: SubscriptionState
  readonly updatesInARow: number
  readonly standing: Standing
}

export interface Telling extends Pending {
  readonly standing: Extract<Standing, { readonly _tag: "Tells" }>
}

export const isTelling = (pending: Pending): pending is Telling =>
  Predicate.isTagged(pending.standing, "Tells")

export interface Delivered {
  readonly subscriptionId: string
  readonly next: Next
}

export const cursorsOf = (states: ReadonlyArray<SubscriptionState>) =>
  states.map(({ source, subjectKey, deliveredThrough }) => ({
    source,
    subject: subjectKey,
    after: deliveredThrough,
  }))

export const endsWhenDue = (subject: SubscriptionSubject) =>
  isSchedule(subject) && !isRepeating(subject.when)

const pullRequestEndKinds: ReadonlySet<EventKind> = new Set([
  "PullRequestMerged",
  "PullRequestClosed",
])

const endsPullRequest = ({ event }: LoggedEvent) => pullRequestEndKinds.has(event._tag)

export const heardWhenSettled = (news: Update["subscriptions"]): Update["subscriptions"] =>
  news.flatMap((told) => {
    const events = told.events.filter(endsPullRequest)

    return Arr.isReadonlyArrayNonEmpty(events) ? [{ ...told, events }] : []
  })

const replyKinds: ReadonlySet<EventKind> = new Set(["ThreadFinished", "ThreadFailed"])

const repliesAfter =
  (since: DateTime.Utc) =>
  ({ event }: LoggedEvent): boolean =>
    replyKinds.has(event._tag) && "endedAt" in event && DateTime.isGreaterThan(event.endedAt, since)

const needsNothingFrom = (subscriber: string, event: Event) =>
  (Predicate.isTagged(event, "ThreadPullRequestMerged") && event.doneIssueOf === subscriber) ||
  (Predicate.isTagged(event, "ThreadFinished") && event.planOnIssueOf === subscriber)

const standingOf = (
  state: SubscriptionState,
  mine: ReadonlyArray<LoggedEvent>,
  updatesInARow: number,
  lastMessageTurn: string | null,
  now: DateTime.Utc,
  settled: boolean,
): Standing => {
  if (!Arr.isReadonlyArrayNonEmpty(mine)) return Standing.UpToDate()

  const deliveredThrough = Arr.lastNonEmpty(mine).id

  const asked = mine.filter(
    (logged) =>
      state.kinds.includes(logged.event._tag) &&
      (!settled || endsPullRequest(logged)) &&
      !needsNothingFrom(state.subscriber, logged.event),
  )

  const ends =
    settled ||
    endsWhenDue(state.subject) ||
    mine.some(({ event }) => finalEventKinds.has(event._tag)) ||
    (state.replyAfter !== null && asked.some(repliesAfter(state.replyAfter)))

  const nextWith = (progress: Progress) => (ends ? Ends() : Continues({ progress }))

  if (!Arr.isReadonlyArrayNonEmpty(asked))
    return PassesOver({
      next: nextWith({
        ...Struct.pick(state, ["afterMessage", "dueAfter"]),
        updatesInARow,
        deliveredThrough,
      }),
    })

  if (
    !settled &&
    Predicate.isTagged(state.subject, "PullRequest") &&
    updatesInARow >= GIVES_UP_AFTER
  )
    return Standing.GaveUp()

  return Tells({
    events: asked,
    next: nextWith({
      deliveredThrough,
      updatesInARow: updatesInARow + 1,
      afterMessage: lastMessageTurn,
      dueAfter: isScheduleState(state) ? now : null,
    }),
  })
}

export const pendingFor = (
  state: SubscriptionState,
  events: ReadonlyArray<SubjectEvent>,
  lastMessageTurn: string | null,
  now: DateTime.Utc,
  settled: boolean,
): Pending => {
  const mine = events.flatMap(({ subject, logged }) =>
    logged.source === state.source &&
    subject === state.subjectKey &&
    logged.id > state.deliveredThrough
      ? [logged]
      : [],
  )

  const userWrote =
    state.afterMessage !== lastMessageTurn ||
    mine.some(({ event }) => userEventKinds.has(event._tag))

  const updatesInARow = userWrote ? 0 : state.updatesInARow

  return {
    state,
    updatesInARow,
    standing: standingOf(state, mine, updatesInARow, lastMessageTurn, now, settled),
  }
}

export const deliveredOf = (pending: ReadonlyArray<Pending>): ReadonlyArray<Delivered> =>
  pending.flatMap(({ state, standing }) =>
    Standing.$match(standing, {
      UpToDate: () => [],
      GaveUp: () => [],
      PassesOver: ({ next }) => [{ subscriptionId: state.id, next }],
      Tells: ({ next }) => [{ subscriptionId: state.id, next }],
    }),
  )
