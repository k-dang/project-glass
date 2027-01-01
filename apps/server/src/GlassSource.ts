import {
  type Event,
  type OpenPullRequestChecks,
  isAsync,
  isStartedByLead,
  type PullRequestRef,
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
import { ThreadStandings } from "./ThreadStandings"
import { isTelling, pendingFor } from "./updateDelivery"
import { type EndedUpdate, Transcripts } from "./Transcripts"
import { cutMiddle, MAX_LAST_MESSAGE_CHARS, withoutLongEnd } from "./turnActivity"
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

type ToldChecks = NonNullable<(typeof ThreadFinishedEvent.Type)["openPullRequests"]>

export const checksToTell = (
  { open, readAt }: Pick<OpenPullRequests, "open" | "readAt">,
  endedAt: DateTime.Utc,
  now: DateTime.Utc,
): ToldChecks | "wait" => {
  const stopsWaiting = DateTime.isGreaterThanOrEqualTo(
    now,
    DateTime.addDuration(endedAt, STOPS_WAITING_AFTER),
  )

  if (readAt === null || DateTime.isLessThanOrEqualTo(readAt, endedAt))
    return stopsWaiting ? "unread" : "wait"

  const checksMayAppear = DateTime.isLessThanOrEqualTo(
    readAt,
    DateTime.addDuration(endedAt, CHECKS_APPEAR_WITHIN),
  )

  const unfinished = open.some(
    ({ checks }) => checks === "running" || (checks === "unavailable" && checksMayAppear),
  )

  return unfinished && !stopsWaiting ? "wait" : open
}

interface EndedTurn {
  readonly threadId: string
  readonly name: string
  readonly endedAt: DateTime.Utc
}

interface ToldFinish {
  readonly id: number
  readonly event: typeof ThreadFinishedEvent.Type
}

const failingIn = (checks: ToldChecks) =>
  checks === "unread" ? [] : checks.filter((one) => one.checks === "failing")

const failedSince = (
  last: ToldFinish,
  openPullRequests: ToldChecks,
  about: ReadonlyArray<SubjectEvent>,
) =>
  about.some(
    ({ logged: { id, event } }) => id > last.id && Predicate.isTagged(event, "ChecksFailed"),
  ) ||
  failingIn(openPullRequests).some(
    ({ pullRequest, head }) =>
      !failingIn(last.event.openPullRequests ?? []).some(
        (told) =>
          sameReference(told.pullRequest, pullRequest) &&
          (told.head === undefined || told.head === head),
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
    const standings = yield* ThreadStandings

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

    const finishesOf = (threadId: string) =>
      eventLog
        .after([{ source: "glass", subject: threadId, after: 0 }])
        .pipe(
          Effect.map((found) =>
            found.flatMap(({ logged: { id, event } }) =>
              Predicate.isTagged(event, "ThreadFinished") ? [{ id, event }] : [],
            ),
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

    const threadActsFirst = Effect.fnUntraced(function* (
      { threadId, endedAt }: EndedTurn,
      withoutDetails: ReadonlyArray<PullRequestRef>,
      about: ReadonlyArray<SubjectEvent>,
      now: DateTime.Utc,
    ) {
      const waitsSince = DateTime.subtractDuration(now, STOPS_WAITING_AFTER)

      const undetailed = new Set(withoutDetails.map(referenceKey))
      const states = yield* subscriptions.states(threadId)

      const stillToHear = states.some(
        (state) =>
          isTelling(pendingFor(state, about, null, now, false)) ||
          (state.source === "github" &&
            undetailed.has(state.subjectKey) &&
            DateTime.isGreaterThan(DateTime.max(state.createdAt, endedAt), waitsSince)),
      )

      if (stillToHear) return true

      // WARNING: Read this after the Subscriptions, or an Update starting in between wakes the Lead too.
      const last = (yield* transcripts.lastEnds([threadId])).get(threadId)

      return last === undefined || !DateTime.Equivalence(last.at, endedAt)
    })

    const finishWithNews = Effect.fnUntraced(function* (
      once: string,
      turn: EndedTurn,
      thread: Thread,
      listed: ReadonlyArray<Thread>,
    ) {
      const { question, startedBy } = thread

      if ((yield* transcripts.backgroundActivityNow).get(turn.threadId) === "reportsBack")
        return null

      const forLead = isStartedByLead(thread, listed)

      const finishes = yield* finishesOf(turn.threadId)
      const last = finishes.at(-1)

      const promptedBy =
        last === undefined
          ? null
          : yield* transcripts.promptedBetween(turn.threadId, last.event.endedAt, turn.endedAt)

      const prompted = last === undefined || promptedBy !== null

      if (!prompted && !forLead) return null

      const planAnswersTurn =
        question?.planDoc !== undefined &&
        (promptedBy === "user" ||
          last === undefined ||
          DateTime.isGreaterThan(question.askedAt, last.event.endedAt))

      const planFor = planAnswersTurn ? startedBy : null

      const read = planFor === null && forLead ? yield* threadPullRequests.openOf(thread) : null

      const now = yield* DateTime.now
      const openPullRequests = read === null ? [] : checksToTell(read, turn.endedAt, now)

      if (openPullRequests === "wait") return null

      const about = yield* eventsAbout(read?.open ?? [])

      if (!prompted) {
        if (!failedSince(last, openPullRequests, about)) return null

        if (yield* standings.isSettled(turn.threadId)) return null
      }

      if (yield* threadActsFirst(turn, read?.withoutDetails ?? [], about, now)) return null

      const toldBefore =
        last !== undefined && DateTime.Equivalence(last.event.endedAt, turn.endedAt)

      const lastMessage = yield* transcripts.lastMessageOf(turn.threadId, turn.endedAt)

      const lastHeard = finishes.findLast(({ event }) => event.planFor === undefined)

      const userWrote =
        forLead && planFor === null
          ? yield* transcripts.userWroteBetween(
              turn.threadId,
              lastHeard?.event.endedAt ?? DateTime.subtractDuration(turn.endedAt, KEPT_FOR),
              turn.endedAt,
            )
          : []

      return {
        subject: turn.threadId,
        once: toldBefore ? `${once}:after:${last.id}` : once,
        event: ThreadFinishedEvent.make({
          ...turn,
          ...(lastMessage !== null && { lastMessage: withoutLongEnd(lastMessage) }),
          ...(userWrote.length > 0 && {
            userWrote: cutMiddle(userWrote.join("\n\n"), MAX_LAST_MESSAGE_CHARS),
          }),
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
                        ...(isAsync(part) && { async: true }),
                      })
                    : ThreadWaitingEvent.make({ threadId, name, requestId: part.requestId }),
                },
              ]
            : [],
        )

        const own = pullRequests.filter((pullRequest) => pullRequest.threadId === threadId)

        const prEnded = own.flatMap((pullRequest) =>
          endedPullRequestEvents(pullRequest, name, DateTime.max(since, kept)),
        )

        const failing =
          isStartedByLead(thread, listed) &&
          own.some(({ state }) => Predicate.isTagged(state, "Open") && state.checks === "failing")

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
                finished: [{ once, turn, thread, failing }],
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

      const told = yield* eventLog.recorded(
        "glass",
        finished.map(({ once }) => once),
      )

      const reported = yield* Effect.forEach(
        finished.filter(({ once, failing }) => failing || !told.has(once)),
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
                transcripts.backgroundActivity.pipe(
                  Stream.map((backgroundActivity) =>
                    [...ofThreads.keys()]
                      .filter((threadId) => backgroundActivity.get(threadId) === "reportsBack")
                      .join(),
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
