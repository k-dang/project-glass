import {
  type Event,
  type Issue,
  referenceKey,
  ThreadFailedEvent,
  ThreadAskedEvent,
  ThreadFinishedEvent,
  type ThreadPullRequest,
  ThreadPullRequestClosedEvent,
  ThreadPullRequestMergedEvent,
  ThreadWaitingEvent,
  type TurnEnd,
  type TurnEnding,
} from "@glass/contracts"
import { Array as Arr, DateTime, Effect, Layer, Match, Option, Predicate, Stream } from "effect"
import { withUnit } from "./wideEvents"
import { glassWentAway } from "./cutOffTurns"
import { EventLog, KEPT_FOR, type NewEvent } from "./EventLog"
import { Issues, leftByMerge } from "./Issues"
import { Reports, sameStanding } from "./Reports"
import { Subscriptions } from "./Subscriptions"
import { threadPullRequestKey, ThreadPullRequests } from "./ThreadPullRequests"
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

interface Covered {
  readonly since: DateTime.Utc
  readonly lastFollowed: DateTime.Utc
}

const cover = (covered: Map<string, Covered>, key: string, followed: DateTime.Utc) => {
  const { since, lastFollowed } = covered.get(key) ?? { since: followed, lastFollowed: followed }

  covered.set(key, {
    since: DateTime.min(since, followed),
    lastFollowed: DateTime.max(lastFollowed, followed),
  })
}

type ToldEvent = Extract<Event, { readonly _tag: "ThreadFinished" | "ThreadFailed" }>

const isTold = (event: Event): event is ToldEvent =>
  Predicate.isTagged(event, "ThreadFinished") || Predicate.isTagged(event, "ThreadFailed")

const endedPullRequestEvents = (
  { ref: pullRequest, state, threadId }: ThreadPullRequest,
  name: string,
  issue: Issue | undefined,
  filed: ReadonlyArray<Issue>,
  since: DateTime.Utc,
): ReadonlyArray<NewEvent> => {
  const ended = (kind: string, at: DateTime.Utc, event: Event) =>
    DateTime.isGreaterThan(at, since)
      ? [{ subject: threadId, once: `${kind}:${threadId}:${referenceKey(pullRequest)}`, event }]
      : []

  return Match.value(state).pipe(
    Match.tagsExhaustive({
      Open: () => [],
      Merged: ({ mergedAt }) => {
        const leavesIssues = issue === undefined ? [] : leftByMerge(filed, { issue, pullRequest })

        return ended(
          "merged",
          mergedAt,
          ThreadPullRequestMergedEvent.make({
            threadId,
            name,
            pullRequest,
            mergedAt,
            ...(Arr.isReadonlyArrayNonEmpty(leavesIssues)
              ? { leavesIssues }
              : issue !== undefined &&
                Predicate.isTagged(issue.standing, "Done") && { doneIssueOf: issue.leadId }),
          }),
        )
      },
      Closed: ({ closedAt }) =>
        ended(
          "closed",
          closedAt,
          ThreadPullRequestClosedEvent.make({ threadId, name, pullRequest, closedAt }),
        ),
    }),
  )
}

export const endedOnce = (threadId: string, ended: TurnEnd, since: DateTime.Utc) =>
  DateTime.isGreaterThan(ended.at, since) && !Predicate.isTagged(ended.ending, "Stopped")
    ? `ended:${threadId}:${DateTime.formatIso(ended.at)}`
    : null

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
    const reports = yield* Reports
    const issues = yield* Issues
    const threadPullRequests = yield* ThreadPullRequests

    const covered = subscriptions.about("glass").pipe(
      Effect.map((states) => {
        const ofThreads = new Map<string, Covered>()

        for (const { subject, subjectKey, createdAt } of states)
          if (Predicate.isTagged(subject, "Thread")) cover(ofThreads, subjectKey, createdAt)

        return ofThreads
      }),
    )

    const reportAfter = (threadId: string) =>
      threads.followBranch(threadId).pipe(
        Effect.catchCause((cause) => warn("Couldn't read a Thread's branch", cause)),
        Effect.andThen(reports.standing(threadId)),
      )

    const finishesOf = (threadId: string) =>
      eventLog
        .after([{ source: "glass", subject: threadId, after: 0 }])
        .pipe(
          Effect.map((found) =>
            found.flatMap(({ logged: { event, occurredAt } }) =>
              Predicate.isTagged(event, "ThreadFinished") ? [{ ...event, occurredAt }] : [],
            ),
          ),
        )

    const passedOver = new Map<string, string>()

    const finishWithNews = Effect.fnUntraced(function* (
      once: string,
      turn: { readonly threadId: string; readonly name: string; readonly endedAt: DateTime.Utc },
      lastFollowed: DateTime.Utc,
      issue: Issue | undefined,
    ) {
      const [backgrounded, report, finishes] = yield* Effect.all(
        [transcripts.backgroundedNow, reportAfter(turn.threadId), finishesOf(turn.threadId)],
        { concurrency: "unbounded" },
      )

      const last = finishes.at(-1)
      const lastReported = finishes.findLast((finish) => finish.report !== undefined)
      const changed = !sameStanding(report, lastReported?.report ?? null)
      const reportMoved = changed && report !== null
      const wroteReport = reportMoved && !report.outdated

      const everyoneTold =
        !changed &&
        lastReported !== undefined &&
        DateTime.isGreaterThan(lastReported.occurredAt, lastFollowed)

      if (backgrounded.has(turn.threadId) && !wroteReport) return null

      const sender =
        last === undefined
          ? null
          : yield* transcripts.messageSenderBetween(turn.threadId, last.endedAt, turn.endedAt)

      const news = last === undefined || reportMoved || sender !== null

      if (!news) {
        passedOver.set(turn.threadId, once)

        return null
      }

      const told = everyoneTold ? null : report

      const plan =
        issue !== undefined &&
        Predicate.isTagged(issue.standing, "NeedsYou") &&
        issue.standing.planDoc !== undefined
          ? issue.standing
          : null

      const planAnswersTurn =
        plan?.threadId === turn.threadId &&
        (sender === "user" ||
          last === undefined ||
          DateTime.isGreaterThan(plan.askedAt, last.endedAt))

      const lastMessage =
        told === null || told.outdated
          ? yield* transcripts.lastMessageOf(turn.threadId, turn.endedAt)
          : null

      return {
        subject: turn.threadId,
        once,
        event: ThreadFinishedEvent.make({
          ...turn,
          ...(told !== null && { report: told }),
          ...(lastMessage !== null && { lastMessage: withoutLongEnd(lastMessage) }),
          ...(sender === "user" && { askedByUser: true as const }),
          ...(issue !== undefined && planAnswersTurn && { planOnIssueOf: issue.leadId }),
        }),
      }
    })

    const threadEvents = Effect.fnUntraced(function* (ofThreads: ReadonlyMap<string, Covered>) {
      if (ofThreads.size === 0) return []

      const kept = DateTime.subtractDuration(yield* DateTime.now, KEPT_FOR)

      const [listed, ends, waiting, pullRequests] = yield* Effect.all(
        [
          threads.watch().pipe(Stream.runHead, Effect.map(Option.getOrThrow)),
          transcripts.lastEnds([...ofThreads.keys()]),
          transcripts.waitingNow,
          threadPullRequests.watch().pipe(Stream.runHead, Effect.map(Option.getOrThrow)),
        ],
        { concurrency: "unbounded" },
      )

      const filed = yield* issues.watch().pipe(Stream.runHead, Effect.map(Option.getOrThrow))
      const issueOf = new Map<string, Issue>()

      for (const { id, startedBy, issue } of listed) {
        if (startedBy === null || issue === null) continue

        const found = filed.find((one) => one.leadId === startedBy && one.number === issue)

        if (found !== undefined) issueOf.set(id, found)
      }

      const parts = listed.flatMap(({ id: threadId, name }) => {
        const found = ofThreads.get(threadId)
        const issue = issueOf.get(threadId)

        if (found === undefined) return []

        const after = (at: DateTime.Utc) => DateTime.isGreaterThan(at, found.since)

        const asked = (waiting.get(threadId) ?? []).flatMap(({ part, since }) =>
          after(since)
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
            endedPullRequestEvents(
              pullRequest,
              name,
              issue,
              filed,
              DateTime.max(found.since, kept),
            ),
          )

        const reportedNow = [...asked, ...prEnded]
        const ended = ends.get(threadId)
        const once = ended === undefined ? null : endedOnce(threadId, ended, found.since)

        if (ended === undefined || once === null) return [{ events: reportedNow, finished: [] }]

        const reason = failureOf(ended.ending)
        const turn = { threadId, name, endedAt: ended.at }

        return [
          reason === null
            ? { events: reportedNow, finished: [{ once, turn, lastFollowed: found.lastFollowed }] }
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
        finished.filter(
          ({ once, turn }) => !told.has(once) && passedOver.get(turn.threadId) !== once,
        ),
        ({ once, turn, lastFollowed }) =>
          finishWithNews(once, turn, lastFollowed, issueOf.get(turn.threadId)),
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
