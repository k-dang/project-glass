import {
  type Event,
  type OpenPullRequestChecks,
  isStartedByLead,
  referenceKey,
  sameReference,
  ThreadFailedEvent,
  ThreadAskedEvent,
  ThreadFinishedEvent,
  type Thread,
  type ThreadPullRequest,
  ThreadPullRequestClosedEvent,
  ThreadPullRequestMergedEvent,
  ThreadWaitingEvent,
  type TurnEnd,
  type TurnEnding,
} from "@glass/contracts"
import { DateTime, Duration, Effect, Layer, Match, Option, Predicate, Stream } from "effect"
import { withUnit } from "./wideEvents"
import { glassWentAway } from "./cutOffTurns"
import { EventLog, KEPT_FOR, type NewEvent, type SubjectEvent } from "./EventLog"
import { Subscriptions } from "./Subscriptions"
import {
  type OpenPullRequests,
  threadPullRequestKey,
  ThreadPullRequests,
} from "./ThreadPullRequests"
import { Threads } from "./Threads"
import { type EndedUpdate, Transcripts } from "./Transcripts"
import { withoutLongEnd } from "./turnActivity"
import { warn } from "./diagnosticLog"

const failureOf = (ending: TurnEnding) =>
  Match.value(ending).pipe(
    Match.tagsExhaustive({
      Done: () => null,
      Stopped: () => null,
      Failed: ({ reason }) => reason,
      CutOff: () => "Glass lost the agent while it worked.",
      Interrupted: () => "Glass quit while it worked.",
    }),
  )

type ToldEvent = Extract<Event, { readonly _tag: "ThreadFinished" | "ThreadFailed" }>

const isTold = (event: Event): event is ToldEvent =>
  Predicate.isTagged(event, "ThreadFinished") || Predicate.isTagged(event, "ThreadFailed")

const endedPullRequestEvents = (
  { ref: pullRequest, state, threadId }: ThreadPullRequest,
  name: string,
  since: DateTime.Utc,
): ReadonlyArray<NewEvent> => {
  const ended = (kind: string, at: DateTime.Utc, event: Event) =>
    DateTime.isGreaterThan(at, since)
      ? [{ subject: threadId, once: `${kind}:${threadId}:${referenceKey(pullRequest)}`, event }]
      : []

  return Match.value(state).pipe(
    Match.tagsExhaustive({
      Open: () => [],
      Merged: ({ mergedAt }) =>
        ended(
          "merged",
          mergedAt,
          ThreadPullRequestMergedEvent.make({ threadId, name, pullRequest, mergedAt }),
        ),
      Closed: ({ closedAt }) =>
        ended(
          "closed",
          closedAt,
          ThreadPullRequestClosedEvent.make({ threadId, name, pullRequest, closedAt }),
        ),
    }),
  )
}

const endedOnce = (threadId: string, ended: TurnEnd, since: DateTime.Utc) =>
  DateTime.isGreaterThan(ended.at, since) && !Predicate.isTagged(ended.ending, "Stopped")
    ? `ended:${threadId}:${DateTime.formatIso(ended.at)}`
    : null

const CHECKS_APPEAR_WITHIN = Duration.seconds(15)

const STOPS_WAITING_AFTER = Duration.minutes(15)

export const checksToTell = (
  { open, readAt }: OpenPullRequests,
  endedAt: DateTime.Utc,
  now: DateTime.Utc,
): ReadonlyArray<OpenPullRequestChecks> | "wait" => {
  const stopsWaiting = DateTime.isGreaterThanOrEqualTo(
    now,
    DateTime.addDuration(endedAt, STOPS_WAITING_AFTER),
  )

  if (readAt === null || DateTime.isLessThanOrEqualTo(readAt, endedAt))
    return stopsWaiting ? [] : "wait"

  const checksMayAppear = DateTime.isLessThanOrEqualTo(
    readAt,
    DateTime.addDuration(endedAt, CHECKS_APPEAR_WITHIN),
  )

  const unfinished = open.some(
    ({ checks }) => checks === "running" || (checks === "unavailable" && checksMayAppear),
  )

  return unfinished && !stopsWaiting ? "wait" : open
}

interface ToldFinish {
  readonly id: number
  readonly event: typeof ThreadFinishedEvent.Type
}

const failedSince = (
  last: ToldFinish,
  open: ReadonlyArray<OpenPullRequestChecks>,
  about: ReadonlyArray<SubjectEvent>,
) =>
  about.some(
    ({ logged: { id, event } }) => id > last.id && Predicate.isTagged(event, "ChecksFailed"),
  ) ||
  open.some(
    ({ pullRequest, checks }) =>
      checks === "failing" &&
      !(last.event.openPullRequests ?? []).some(
        (told) => told.checks === "failing" && sameReference(told.pullRequest, pullRequest),
      ),
  )

export const toldIn = (last: EndedUpdate | null): ReadonlyArray<ToldEvent> =>
  last === null || Predicate.isTagged(last.ended.ending, "Failed") || glassWentAway(last.ended)
    ? []
    : last.update.subscriptions.flatMap(({ events }) =>
        events.flatMap(({ event }) => (isTold(event) ? [event] : [])),
      )

export const GlassSource = Layer.effectDiscard(
  Effect.gen(function* () {
    const subscriptions = yield* Subscriptions
    const eventLog = yield* EventLog
    const transcripts = yield* Transcripts
    const threads = yield* Threads
    const threadPullRequests = yield* ThreadPullRequests

    const covered = subscriptions.about("glass").pipe(
      Effect.map((states) => {
        const ofThreads = new Map<string, DateTime.Utc>()

        for (const { subject, subjectKey, createdAt } of states)
          if (Predicate.isTagged(subject, "Thread"))
            ofThreads.set(
              subjectKey,
              DateTime.min(ofThreads.get(subjectKey) ?? createdAt, createdAt),
            )

        return ofThreads
      }),
    )

    const lastFinishOf = (threadId: string) =>
      eventLog
        .after([{ source: "glass", subject: threadId, after: 0 }])
        .pipe(
          Effect.map((found) =>
            found
              .flatMap(({ logged: { id, event } }) =>
                Predicate.isTagged(event, "ThreadFinished") ? [{ id, event }] : [],
              )
              .at(-1),
          ),
        )

    const eventsAbout = (open: ReadonlyArray<OpenPullRequestChecks>) =>
      eventLog.after(
        open.map(({ pullRequest }) => ({
          source: "github",
          subject: referenceKey(pullRequest),
          after: 0,
        })),
      )

    const stillToHear = Effect.fnUntraced(function* (
      threadId: string,
      about: ReadonlyArray<SubjectEvent>,
      now: DateTime.Utc,
    ) {
      const states = yield* subscriptions.states(threadId)
      const hearsWithin = DateTime.subtractDuration(now, STOPS_WAITING_AFTER)

      return states.some((state) =>
        about.some(
          ({ subject, logged }) =>
            state.source === logged.source &&
            state.subjectKey === subject &&
            logged.id > state.deliveredThrough &&
            state.kinds.includes(logged.event._tag) &&
            DateTime.isGreaterThan(logged.occurredAt, hearsWithin),
        ),
      )
    })

    const endedLastAt = (threadId: string, endedAt: DateTime.Utc) =>
      transcripts.lastEnds([threadId]).pipe(
        Effect.map((ends) => {
          const last = ends.get(threadId)

          return last !== undefined && DateTime.Equivalence(last.at, endedAt)
        }),
      )

    const finishWithNews = Effect.fnUntraced(function* (
      once: string,
      turn: { readonly threadId: string; readonly name: string; readonly endedAt: DateTime.Utc },
      thread: Thread,
      listed: ReadonlyArray<Thread>,
    ) {
      const { question, startedBy } = thread

      if ((yield* transcripts.backgroundedNow).has(turn.threadId)) return null

      const forLead = isStartedByLead(thread, listed)

      const last = yield* lastFinishOf(turn.threadId)

      const sender =
        last === undefined
          ? null
          : yield* transcripts.messageSenderBetween(turn.threadId, last.event.endedAt, turn.endedAt)

      const asked = last === undefined || sender !== null

      if (!asked && !forLead) return null

      const planAnswersTurn =
        question?.planDoc !== undefined &&
        (sender === "user" ||
          last === undefined ||
          DateTime.isGreaterThan(question.askedAt, last.event.endedAt))

      const planFor = planAnswersTurn ? startedBy : null

      const read = planFor === null && forLead ? yield* threadPullRequests.openOf(thread) : null

      const now = yield* DateTime.now
      const openPullRequests = read === null ? [] : checksToTell(read, turn.endedAt, now)

      if (openPullRequests === "wait") return null

      const about = yield* eventsAbout(openPullRequests)

      if (!asked && !failedSince(last, openPullRequests, about)) return null

      if (yield* stillToHear(turn.threadId, about, now)) return null

      if (!(yield* endedLastAt(turn.threadId, turn.endedAt))) return null

      const lastMessage = yield* transcripts.lastMessageOf(turn.threadId, turn.endedAt)

      return {
        subject: turn.threadId,
        once,
        event: ThreadFinishedEvent.make({
          ...turn,
          ...(lastMessage !== null && { lastMessage: withoutLongEnd(lastMessage) }),
          ...(openPullRequests.length > 0 && { openPullRequests }),
          ...(planFor !== null && { planFor }),
        }),
      }
    })

    const threadEvents = Effect.fnUntraced(function* (
      ofThreads: ReadonlyMap<string, DateTime.Utc>,
    ) {
      if (ofThreads.size === 0) return []

      const kept = DateTime.subtractDuration(yield* DateTime.now, KEPT_FOR)

      const [ends, waiting, pullRequests] = yield* Effect.all(
        [
          transcripts.lastEnds([...ofThreads.keys()]),
          transcripts.waitingNow,
          threadPullRequests.watch().pipe(Stream.runHead, Effect.map(Option.getOrThrow)),
        ],
        { concurrency: "unbounded" },
      )

      const listed = yield* threads.watch().pipe(Stream.runHead, Effect.map(Option.getOrThrow))

      const parts = listed.flatMap((thread) => {
        const { id: threadId, name } = thread
        const since = ofThreads.get(threadId)

        if (since === undefined) return []

        const after = (at: DateTime.Utc) => DateTime.isGreaterThan(at, since)

        const asked = (waiting.get(threadId) ?? []).flatMap(({ part, since: waitingSince }) =>
          after(waitingSince)
            ? [
                {
                  subject: threadId,
                  once: `waiting:${threadId}:${part.requestId}`,
                  event: Predicate.isTagged(part, "Question")
                    ? ThreadAskedEvent.make({
                        threadId,
                        name,
                        requestId: part.requestId,
                        questions: part.questions,
                      })
                    : ThreadWaitingEvent.make({ threadId, name, requestId: part.requestId }),
                },
              ]
            : [],
        )

        const prEnded = pullRequests
          .filter((pullRequest) => pullRequest.threadId === threadId)
          .flatMap((pullRequest) =>
            endedPullRequestEvents(pullRequest, name, DateTime.max(since, kept)),
          )

        const reportedNow = [...asked, ...prEnded]
        const ended = ends.get(threadId)
        const once = ended === undefined ? null : endedOnce(threadId, ended, since)

        if (ended === undefined || once === null) return [{ events: reportedNow, finished: [] }]

        const reason = failureOf(ended.ending)
        const turn = { threadId, name, endedAt: ended.at }

        return [
          reason === null
            ? {
                events: reportedNow,
                finished: [{ once, turn, thread }],
              }
            : {
                events: [
                  ...reportedNow,
                  { subject: threadId, once, event: ThreadFailedEvent.make({ ...turn, reason }) },
                ],
                finished: [],
              },
        ]
      })

      const finished = parts.flatMap((part) => part.finished)

      const checksFail = (id: string) =>
        pullRequests.some(
          ({ threadId, state }) =>
            threadId === id && Predicate.isTagged(state, "Open") && state.checks === "failing",
        )

      const told = yield* eventLog.recorded(
        "glass",
        finished.map(({ once }) => once),
      )

      const reported = yield* Effect.forEach(
        finished.flatMap((finish) => {
          if (!told.has(finish.once)) return [finish]

          return checksFail(finish.turn.threadId)
            ? [{ ...finish, once: `${finish.once}:failing` }]
            : []
        }),
        ({ once, turn, thread }) => finishWithNews(once, turn, thread, listed),
        { concurrency: "unbounded" },
      )

      return [...parts.flatMap(({ events }) => events), ...reported.filter(Predicate.isNotNull)]
    })

    const report = Effect.gen(function* () {
      yield* eventLog.record("glass", yield* threadEvents(yield* covered))
    }).pipe(
      Effect.catch((cause) => warn("Couldn't report on started work", cause)),
      withUnit("GlassSource.report"),
    )

    const changes = subscriptions.changes.pipe(
      Stream.mapEffect(() => covered),
      Stream.switchMap((ofThreads) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const ended = yield* transcripts.subscribeEnded

            return Stream.mergeAll(
              [
                Stream.succeed(undefined),
                ended.pipe(Stream.filter((threadId) => ofThreads.has(threadId))),
                transcripts.waiting.pipe(
                  Stream.map((waiting) =>
                    [...ofThreads.keys()].map((threadId) => waiting.get(threadId)),
                  ),
                  Stream.changesWith((a, b) => a.every((one, index) => one === b[index])),
                ),
                transcripts.backgrounded.pipe(
                  Stream.map((backgrounded) =>
                    [...ofThreads.keys()].filter((threadId) => backgrounded.has(threadId)).join(),
                  ),
                  Stream.changes,
                ),
                threadPullRequests.refreshes,
                threadPullRequests.watch().pipe(
                  Stream.map((listed) =>
                    listed
                      .filter(
                        ({ threadId, state }) =>
                          ofThreads.has(threadId) && !Predicate.isTagged(state, "Open"),
                      )
                      .map(threadPullRequestKey)
                      .join(),
                  ),
                  Stream.changes,
                ),
              ].map((change: Stream.Stream<unknown>) => Stream.as(change, undefined)),
              { concurrency: "unbounded" },
            )
          }),
        ),
      ),
      Stream.catch((cause) => Stream.fromEffect(warn("Stopped following started work", cause))),
    )

    yield* changes.pipe(
      Stream.buffer({ capacity: 1, strategy: "sliding" }),
      Stream.runForEach(() => report),
      Effect.forkScoped,
    )

    const markToldBy = (threadId: string) =>
      transcripts.lastEndedUpdate(threadId).pipe(
        Effect.flatMap((last) =>
          Effect.forEach(
            toldIn(last),
            (event) => transcripts.markSeen(event.threadId, event.endedAt),
            { concurrency: 1, discard: true },
          ),
        ),
        Effect.catch((cause) => warn("Couldn't mark told work seen", cause)),
      )

    yield* (yield* transcripts.subscribeEnded).pipe(
      Stream.runForEach(markToldBy),
      Effect.forkScoped,
    )
  }),
)
