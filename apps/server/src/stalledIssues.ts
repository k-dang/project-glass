import { FollowedRepository, type Issue, type TurnEnd } from "@glass/contracts"
import { Array as Arr, DateTime, Effect, Predicate, Schema, Stream } from "effect"
import { SqlClient } from "effect/sql"
import { wakes } from "./cutOffTurns"
import { EventLog } from "./EventLog"
import { endedOnce } from "./GlassSource"
import { Issues } from "./Issues"
import { type Mirror, mirrorOf, PullRequestMirror } from "./PullRequestMirror"
import { Subscriptions, type SubscriptionState } from "./Subscriptions"
import { Threads } from "./Threads"
import { Transcripts } from "./Transcripts"
import { endsWhenDue, isTelling } from "./updateDelivery"
import { changed, pendingOf } from "./Updates"
import { warn } from "./diagnosticLog"

export const issueKey = ({ leadId, number }: Pick<Issue, "leadId" | "number">) =>
  `${leadId}:${number}`

export type Stalled = ReadonlyMap<string, DateTime.Utc>

const InProgressIssue = Schema.Struct({
  leadId: Schema.String,
  number: Schema.Int,
  changedAt: Schema.DateTimeUtcFromString,
  reviewPending: Schema.NullOr(Schema.Number),
})

type InProgressIssue = typeof InProgressIssue.Type

const IssueThread = Schema.Struct({
  id: Schema.String,
  leadId: Schema.String,
  number: Schema.Int,
  owner: Schema.String,
  repo: Schema.String,
  branch: Schema.NullOr(Schema.String),
})

type IssueThread = typeof IssueThread.Type

const decodeIssues = Schema.decodeUnknownEffect(Schema.Array(InProgressIssue))

const decodeIssueThreads = Schema.decodeUnknownEffect(Schema.Array(IssueThread))

const sameStalled = Schema.toEquivalence(Schema.ReadonlyMap(Schema.String, Schema.DateTimeUtc))

const threadOf = (state: SubscriptionState) =>
  Predicate.isTagged(state.subject, "Thread") ? [state.subject.threadId] : []

const hasOpenPullRequest = (mirror: Mirror | undefined, { owner, repo, branch }: IssueThread) =>
  branch !== null &&
  mirror !== undefined &&
  (mirrorOf(mirror, new FollowedRepository({ owner, repo }))?.pullRequests.some(
    ({ headBranch }) => headBranch === branch,
  ) ??
    false)

const stalledSince = (
  issue: InProgressIssue,
  threadIds: ReadonlyArray<string>,
  ends: ReadonlyMap<string, TurnEnd>,
) =>
  Arr.reduce(
    threadIds.flatMap((threadId) => {
      const ended = ends.get(threadId)

      return ended === undefined ? [] : [ended.at]
    }),
    issue.changedAt,
    (latest, at) => DateTime.max(latest, at),
  )

export const stalledIssues = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const threads = yield* Threads
  const transcripts = yield* Transcripts
  const subscriptions = yield* Subscriptions
  const eventLog = yield* EventLog
  const issues = yield* Issues
  const pullRequestMirror = yield* PullRequestMirror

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
    if (wakes(yield* transcripts.lostWork(leadId))) return true

    const states = yield* subscriptions.states(leadId)

    if (states.some(({ subject }) => endsWhenDue(subject))) return true

    return states.length > 0 && (yield* owesUpdate(leadId, states))
  })

  const read = Effect.gen(function* () {
    const waiting = yield* transcripts.waitingNow

    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const mirror = yield* pullRequestMirror.saved

        const inProgress = yield* sql`
          SELECT i.lead_id AS leadId, i.number, i.changed_at AS changedAt, json_extract(i.standing, '$.review.pending') AS reviewPending
          FROM issue i JOIN lead l ON l.thread_id = i.lead_id
          WHERE json_extract(i.standing, '$._tag') = 'InProgress'
        `.pipe(Effect.flatMap(decodeIssues))

        const issueThreads = yield* sql`
          SELECT id, started_by AS leadId, issue AS number, owner, repo, branch
          FROM thread WHERE started_by IS NOT NULL AND issue IS NOT NULL AND removing = 0
        `.pipe(Effect.flatMap(decodeIssueThreads))

        const running = new Set(
          (yield* transcripts.unfinishedTurns).map(({ threadId }) => threadId),
        )

        const threadsOf = Arr.groupBy(issueThreads, issueKey)
        const onIssue = (issue: InProgressIssue) => threadsOf[issueKey(issue)] ?? []
        const busy = (threadId: string) => running.has(threadId) || waiting.has(threadId)

        const unworked = inProgress.filter(
          (issue) =>
            issue.reviewPending !== 1 &&
            !busy(issue.leadId) &&
            !onIssue(issue).some(
              (thread) =>
                busy(thread.id) ||
                (issue.reviewPending === null && hasOpenPullRequest(mirror, thread)),
            ),
        )

        const hearing = new Set(
          yield* Effect.filter(
            Arr.dedupe(
              unworked.filter((issue) => issue.reviewPending === null).map(({ leadId }) => leadId),
            ),
            leadHearsAgain,
            { concurrency: 1 },
          ),
        )

        const left = unworked.filter(
          ({ leadId, reviewPending }) => reviewPending === 0 || !hearing.has(leadId),
        )

        const watched = (issue: InProgressIssue) => [
          issue.leadId,
          ...onIssue(issue).map(({ id }) => id),
        ]

        const ends = yield* transcripts.lastEnds(Arr.dedupe(left.flatMap(watched)))

        const stalled: Stalled = new Map(
          left.map((issue) => [issueKey(issue), stalledSince(issue, watched(issue), ends)]),
        )

        return stalled
      }),
    )
  })

  return changed([
    pullRequestMirror.changes,
    threads.watch(),
    issues.watch(),
    transcripts.running,
    transcripts.waiting,
    subscriptions.changes,
    eventLog.changes,
  ]).pipe(
    Stream.mapEffect(() =>
      read.pipe(
        Effect.catch((cause) =>
          warn("Couldn't tell which Issues are Stalled", cause).pipe(Effect.as<Stalled>(new Map())),
        ),
      ),
    ),
    Stream.changesWith(sameStalled),
  )
})
