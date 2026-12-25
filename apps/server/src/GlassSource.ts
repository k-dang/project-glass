import {
  AgentReviewFailedEvent,
  AgentReviewFinishedEvent,
  type Event,
  jobFailure,
  jobFinished,
  type PullRequestRef,
  referenceKey,
  sameReference,
  type Thread,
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
import { DateTime, Effect, Layer, Match, Option, Predicate, Stream } from "effect"
import { withUnit } from "./wideEvents"
import { AgentReviews } from "./AgentReviews"
import { glassWentAway } from "./cutOffTurns"
import { EventLog, KEPT_FOR, type NewEvent } from "./EventLog"
import { Issues, type MergedIssuePullRequest } from "./Issues"
import { Reports, sameStanding } from "./Reports"
import { StartedWork } from "./StartedWork"
import { Subscriptions } from "./Subscriptions"
import { threadPullRequestKey, ThreadPullRequests } from "./ThreadPullRequests"
import { Threads } from "./Threads"
import { type EndedUpdate, Transcripts } from "./Transcripts"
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

interface Covered<Subject> {
  readonly subject: Subject
  readonly since: DateTime.Utc
  readonly lastFollowed: DateTime.Utc
}

const cover = <Subject>(
  covered: Map<string, Covered<Subject>>,
  key: string,
  subject: Subject,
  followed: DateTime.Utc,
) => {
  const { since, lastFollowed } = covered.get(key) ?? { since: followed, lastFollowed: followed }

  covered.set(key, {
    subject,
    since: DateTime.min(since, followed),
    lastFollowed: DateTime.max(lastFollowed, followed),
  })
}

type ToldEvent = Extract<
  Event,
  { readonly _tag: "ThreadFinished" | "ThreadFailed" | "AgentReviewFinished" }
>

const isTold = (event: Event): event is ToldEvent =>
  Predicate.isTagged(event, "ThreadFinished") ||
  Predicate.isTagged(event, "ThreadFailed") ||
  Predicate.isTagged(event, "AgentReviewFinished")

const mergedForIssues = (
  threads: ReadonlyArray<Thread>,
  pullRequests: ReadonlyArray<ThreadPullRequest>,
): ReadonlyArray<MergedIssuePullRequest> =>
  threads.flatMap(({ id, startedBy, issue }) =>
    startedBy === null || issue === null
      ? []
      : pullRequests.flatMap(({ threadId, ref: pullRequest, state }) =>
          threadId === id && Predicate.isTagged(state, "Merged") && state.head !== undefined
            ? [{ leadId: startedBy, number: issue, pullRequest, head: state.head }]
            : [],
        ),
  )

const endedPullRequestEvents = (
  { ref: pullRequest, state, threadId }: ThreadPullRequest,
  { name, startedBy, issue }: Thread,
  finished: ReadonlyArray<MergedIssuePullRequest>,
  since: DateTime.Utc,
): ReadonlyArray<NewEvent> => {
  const by = finished.find(
    (merged) =>
      merged.leadId === startedBy &&
      merged.number === issue &&
      sameReference(merged.pullRequest, pullRequest),
  )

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
          ThreadPullRequestMergedEvent.make({
            threadId,
            name,
            pullRequest,
            mergedAt,
            ...(by && { finishedIssueOf: by.leadId }),
          }),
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
    const agentReviews = yield* AgentReviews
    const startedWork = yield* StartedWork
    const reports = yield* Reports
    const issues = yield* Issues
    const threadPullRequests = yield* ThreadPullRequests

    const covered = subscriptions.about("glass").pipe(
      Effect.map((states) => {
        const ofThreads = new Map<string, Covered<string>>()
        const ofReviews = new Map<string, Covered<PullRequestRef>>()

        for (const { subject, subjectKey, createdAt } of states)
          Match.value(subject).pipe(
            Match.tagsExhaustive({
              Thread: ({ threadId }) => cover(ofThreads, subjectKey, threadId, createdAt),
              AgentReview: ({ pullRequest }) =>
                cover(ofReviews, subjectKey, pullRequest, createdAt),
              PullRequest: () => undefined,
              Schedule: () => undefined,
            }),
          )

        return { ofThreads, ofReviews }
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
    ) {
      const [backgrounded, report, finishes] = yield* Effect.all(
        [transcripts.backgroundedNow, reportAfter(turn.threadId), finishesOf(turn.threadId)],
        { concurrency: "unbounded" },
      )

      const last = finishes.at(-1)
      const lastReported = finishes.findLast((finish) => finish.report !== undefined)
      const changed = !sameStanding(report, lastReported?.report ?? null)
      const reportMoved = changed && Predicate.isTagged(report, "Written")
      const wroteReport = reportMoved && !report.outdated

      const everyoneTold =
        !changed &&
        lastReported !== undefined &&
        DateTime.isGreaterThan(lastReported.occurredAt, lastFollowed)

      const waitsOnBackgroundWork = backgrounded.has(turn.threadId) && !wroteReport

      const news =
        !waitsOnBackgroundWork &&
        (last === undefined ||
          reportMoved ||
          (yield* transcripts.messageTurnBetween(turn.threadId, last.endedAt, turn.endedAt)))

      if (!news) {
        passedOver.set(turn.threadId, once)

        return null
      }

      return {
        subject: turn.threadId,
        once,
        event: ThreadFinishedEvent.make(
          report === null || everyoneTold ? turn : { ...turn, report },
        ),
      }
    })

    const threadEvents = Effect.fnUntraced(function* (
      ofThreads: ReadonlyMap<string, Covered<string>>,
    ) {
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

      const finishedIssues = yield* issues
        .finishMerged(mergedForIssues(listed, pullRequests))
        .pipe(
          Effect.catch((cause) =>
            warn("Couldn't mark Issues Done on merge", cause).pipe(
              Effect.as<ReadonlyArray<MergedIssuePullRequest>>([]),
            ),
          ),
        )

      const parts = listed.flatMap((thread) => {
        const { id: threadId, name } = thread
        const found = ofThreads.get(threadId)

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
              thread,
              finishedIssues,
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
        ({ once, turn, lastFollowed }) => finishWithNews(once, turn, lastFollowed),
        { concurrency: "unbounded" },
      )

      return [...parts.flatMap(({ events }) => events), ...reported.filter(Predicate.isNotNull)]
    })

    const reviewEvents = (ofReviews: ReadonlyMap<string, Covered<PullRequestRef>>) =>
      Effect.forEach(
        ofReviews,
        ([key, { subject: pullRequest, since }]) =>
          Effect.gen(function* () {
            const state = yield* agentReviews
              .watch(pullRequest)
              .pipe(Stream.runHead, Effect.map(Option.getOrThrow))

            const written = jobFinished(state.job) ? state.review : null

            if (written !== null)
              return DateTime.isGreaterThan(written.writtenAt, since)
                ? [
                    {
                      subject: key,
                      once: `written:${key}:${DateTime.formatIso(written.writtenAt)}`,
                      event: AgentReviewFinishedEvent.make({
                        pullRequest,
                        writtenAt: written.writtenAt,
                      }),
                    },
                  ]
                : []

            const reason = jobFailure(state.job)

            if (reason === null) return []

            const startedAt = (yield* startedWork.agentReviewStartedAt(pullRequest)) ?? since

            return [
              {
                subject: key,
                once: `failed:${key}:${DateTime.formatIso(startedAt)}`,
                event: AgentReviewFailedEvent.make({ pullRequest, reason }),
              },
            ]
          }).pipe(
            Effect.catch((cause) =>
              warn("Couldn't read a started Agent review", cause).pipe(
                Effect.as<ReadonlyArray<NewEvent>>([]),
              ),
            ),
          ),
        { concurrency: "unbounded" },
      ).pipe(Effect.map((found) => found.flat()))

    const report = Effect.gen(function* () {
      const { ofThreads, ofReviews } = yield* covered

      const [fromThreads, fromReviews] = yield* Effect.all(
        [threadEvents(ofThreads), reviewEvents(ofReviews)],
        { concurrency: "unbounded" },
      )

      yield* eventLog.record("glass", [...fromThreads, ...fromReviews])
    }).pipe(
      Effect.catch((cause) => warn("Couldn't report on started work", cause)),
      withUnit("GlassSource.report"),
    )

    const changes = subscriptions.changes.pipe(
      Stream.mapEffect(() => covered),
      Stream.switchMap(({ ofThreads, ofReviews }) =>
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
                ...[...ofReviews.values()].map(({ subject }) =>
                  agentReviews.watch(subject).pipe(Stream.catch(() => Stream.empty)),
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

    const markSeen = (event: ToldEvent) =>
      Match.value(event).pipe(
        Match.tagsExhaustive({
          ThreadFinished: ({ threadId, endedAt }) => transcripts.markSeen(threadId, endedAt),
          ThreadFailed: ({ threadId, endedAt }) => transcripts.markSeen(threadId, endedAt),
          AgentReviewFinished: ({ pullRequest, writtenAt }) =>
            agentReviews.markDone(pullRequest, writtenAt),
        }),
      )

    const markToldBy = (threadId: string) =>
      transcripts.lastEndedUpdate(threadId).pipe(
        Effect.flatMap((last) =>
          Effect.forEach(toldIn(last), markSeen, { concurrency: 1, discard: true }),
        ),
        Effect.catch((cause) => warn("Couldn't mark told work seen", cause)),
      )

    yield* (yield* transcripts.subscribeEnded).pipe(
      Stream.runForEach(markToldBy),
      Effect.forkScoped,
    )
  }),
)
