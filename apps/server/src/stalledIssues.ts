import type { Issue, Thread, TurnEnd } from "@glass/contracts"
import { Array as Arr, DateTime, Effect, Predicate, Schema, Stream } from "effect"
import { SqlClient } from "effect/sql"
import { EventLog } from "./EventLog"
import { endedOnce } from "./GlassSource"
import { Issues } from "./Issues"
import { Subscriptions, type SubscriptionState } from "./Subscriptions"
import { ThreadPullRequests } from "./ThreadPullRequests"
import { Threads } from "./Threads"
import { Transcripts } from "./Transcripts"
import { endsWhenDue, isTelling } from "./updateDelivery"
import { changed, pendingOf } from "./Updates"

export const issueKey = ({ leadId, number }: Pick<Issue, "leadId" | "number">) =>
  `${leadId}:${number}`

export type Stalled = ReadonlyMap<string, DateTime.Utc>

const IssueThread = Schema.Struct({ id: Schema.String, key: Schema.String })

type IssueThread = typeof IssueThread.Type

const sameIssueThreads = Schema.toEquivalence(Schema.Array(IssueThread))

const sameIds = Schema.toEquivalence(Schema.Array(Schema.String))

const sameStalled = Schema.toEquivalence(Schema.ReadonlyMap(Schema.String, Schema.DateTimeUtc))

const threadOf = (state: SubscriptionState) =>
  Predicate.isTagged(state.subject, "Thread") ? [state.subject.threadId] : []

const issueThreadsOf = (listed: ReadonlyArray<Thread>): ReadonlyArray<IssueThread> =>
  listed.flatMap(({ id, startedBy, issue }) =>
    startedBy === null || issue === null
      ? []
      : [{ id, key: issueKey({ leadId: startedBy, number: issue }) }],
  )

const stalledSince = (
  issue: Issue,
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

interface Known {
  readonly issueThreads: ReadonlyArray<IssueThread>
  readonly withOpenPullRequest: ReadonlyArray<string>
  readonly filed: ReadonlyArray<Issue>
}

export const stalledIssues = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const threads = yield* Threads
  const transcripts = yield* Transcripts
  const subscriptions = yield* Subscriptions
  const eventLog = yield* EventLog
  const threadPullRequests = yield* ThreadPullRequests
  const issues = yield* Issues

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

    const pending = yield* pendingOf(eventLog, states, yield* transcripts.lastMessageTurn(leadId))

    return pending.some(isTelling)
  })

  const leadHearsAgain = Effect.fnUntraced(function* (leadId: string) {
    const states = yield* subscriptions.states(leadId)

    if (states.some(({ subject }) => endsWhenDue(subject))) return true

    return states.length > 0 && (yield* owesUpdate(leadId, states))
  })

  const read = Effect.fnUntraced(function* ({ issueThreads, withOpenPullRequest, filed }: Known) {
    const inProgress = filed.filter(({ standing }) => Predicate.isTagged(standing, "InProgress"))
    const threadsOf = Arr.groupBy(issueThreads, ({ key }) => key)
    const onIssue = (issue: Issue) => (threadsOf[issueKey(issue)] ?? []).map(({ id }) => id)
    const open = new Set(withOpenPullRequest)
    const waiting = yield* transcripts.waitingNow

    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const running = new Set(
          (yield* transcripts.unfinishedTurns).map(({ threadId }) => threadId),
        )

        const busy = (threadId: string) => running.has(threadId) || waiting.has(threadId)

        const unworked = inProgress.filter(
          (issue) =>
            !busy(issue.leadId) &&
            !onIssue(issue).some((threadId) => busy(threadId) || open.has(threadId)),
        )

        const hearing = new Set(
          yield* Effect.filter(Arr.dedupe(unworked.map(({ leadId }) => leadId)), leadHearsAgain),
        )

        const left = unworked.filter(({ leadId }) => !hearing.has(leadId))

        const ends = yield* transcripts.lastEnds(
          Arr.dedupe(left.flatMap((issue) => [issue.leadId, ...onIssue(issue)])),
        )

        const stalled: Stalled = new Map(
          left.map((issue) => [
            issueKey(issue),
            stalledSince(issue, [issue.leadId, ...onIssue(issue)], ends),
          ]),
        )

        return stalled
      }),
    )
  })

  return Stream.zipLatestAll(
    threads
      .watch()
      .pipe(Stream.orDie, Stream.map(issueThreadsOf), Stream.changesWith(sameIssueThreads)),
    threadPullRequests.watch().pipe(
      Stream.map((pullRequests) =>
        pullRequests.flatMap(({ threadId, state }) =>
          Predicate.isTagged(state, "Open") ? [threadId] : [],
        ),
      ),
      Stream.changesWith(sameIds),
    ),
    issues.watch(),
    changed([transcripts.running, transcripts.waiting, subscriptions.changes, eventLog.changes]),
  ).pipe(
    Stream.buffer({ capacity: 1, strategy: "sliding" }),
    Stream.mapEffect(([issueThreads, withOpenPullRequest, filed]) =>
      read({ issueThreads, withOpenPullRequest, filed }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Couldn't tell which Issues are Stalled", cause).pipe(
            Effect.as<Stalled>(new Map()),
          ),
        ),
      ),
    ),
    Stream.changesWith(sameStalled),
  )
})
