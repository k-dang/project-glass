import {
  type CheckIn,
  InboxThread,
  InboxIssue,
  type Issue,
  IssueStalled,
  type IssueLead,
  type IssueMerge,
  type InboxMergeAsk,
  AgentReviewFinished,
  AwaitingReply,
  ChangesRequested,
  ChecksFailing,
  splitOpening,
  InboxGlobalChat,
  canRunQueueWork,
  type InboxItem,
  InboxItems,
  type OutsideAgentRequest,
  type OutsideQuestion,
  InboxPullRequest,
  type PullRequestMerge,
  type PullRequestReason,
  type PullRequestSummary,
  type QueuedPullRequest,
  ReadyToMerge,
  referenceKey,
  Revision,
  inboxGroupOf,
  inboxGroups,
  type EventKind,
  type PullRequestRef,
  Thread,
  type ThreadPullRequest,
  type ThreadReport,
  type TriedThread,
  TurnFinished,
  WaitingRequests,
} from "@glass/contracts"
import {
  Array as Arr,
  Context,
  DateTime,
  Effect,
  Equal,
  Layer,
  Match,
  Order,
  Predicate,
  Schema,
  Stream,
  Struct,
  SubscriptionRef,
} from "effect"
import { AgentReviews } from "./AgentReviews"
import { CheckIns } from "./CheckIns"
import { GitHubClient } from "./github/GitHubClient"
import { BackgroundGitHubRequest } from "./github/GitHubRequestPolicy"
import { Issues } from "./Issues"
import { Threads, type FinishedThread, type WaitingThread } from "./Threads"
import { GlobalChat } from "./GlobalChat"
import { McpOAuth } from "./mcp/McpOAuth"
import { OutsideQuestions } from "./OutsideQuestions"
import {
  type Mirror,
  type MirroredPullRequest,
  leftTheMirror,
  mirroredPullRequest,
  PullRequestMirror,
  summaryOf,
} from "./PullRequestMirror"
import { type PullRequestStanding, PullRequestStandings } from "./PullRequestStandings"
import { type EndedState, heldBackFeedback } from "./gitHubEvents"
import { Queue } from "./Queue"
import { Reports } from "./Reports"
import { issueThreadPullRequests, ThreadPullRequests } from "./ThreadPullRequests"
import { issueKey, type Stalled, stalledIssues } from "./stalledIssues"
import type { WaitingRequest } from "./Transcripts"

interface WaitingPullRequest {
  readonly pullRequest: PullRequestSummary
  readonly reasons: Arr.NonEmptyReadonlyArray<PullRequestReason>
  readonly triedBy: ReadonlyArray<TriedThread>
  readonly merge: PullRequestMerge | null
  readonly since: DateTime.Utc
}

const order: Order.Order<InboxItem> = Order.combine(
  Order.mapInput(Order.Number, (item: InboxItem) => inboxGroups.indexOf(inboxGroupOf(item))),
  Order.mapInput(DateTime.Order, (item: InboxItem) => item.since),
)

const waitingOn = (requests: Arr.NonEmptyReadonlyArray<WaitingRequest>) => ({
  requests: Arr.map(requests, ({ part }) => part),
  since: Arr.min(
    Arr.map(requests, ({ since }) => since),
    DateTime.Order,
  ),
})

const waitingItem = ({ thread, requests }: WaitingThread) => {
  const { requests: parts, since } = waitingOn(requests)

  return InboxThread.make({
    thread,
    reasons: [WaitingRequests.make({ requests: parts })],
    since,
  })
}

const globalItem = (requests: ReadonlyArray<WaitingRequest>) =>
  Arr.isReadonlyArrayNonEmpty(requests) ? [InboxGlobalChat.make(waitingOn(requests))] : []

const finishedItem = ({ thread, ended }: FinishedThread) =>
  InboxThread.make({
    thread,
    reasons: [TurnFinished.make({ ended })],
    since: ended.at,
  })

const pullRequestItems = (waiting: ReadonlyArray<WaitingPullRequest>) =>
  Object.values(Arr.groupBy(waiting, ({ pullRequest }) => referenceKey(pullRequest.ref))).map(
    (group) =>
      InboxPullRequest.make({
        pullRequest: group[0].pullRequest,
        reasons: Arr.flatMap(group, ({ reasons }) => reasons),
        triedBy: group.flatMap(({ triedBy }) => triedBy),
        merge: group.find(({ merge }) => merge !== null)?.merge ?? null,
        since: Arr.min(
          Arr.map(group, ({ since }) => since),
          DateTime.Order,
        ),
      }),
  )

const mergeAsked = (issues: ReadonlyArray<Issue>): ReadonlyArray<PullRequestRef> =>
  Arr.dedupeWith(
    issues.flatMap(({ standing }) =>
      Predicate.isTagged(standing, "NeedsYou") && standing.merge !== undefined
        ? [standing.merge.pullRequest]
        : [],
    ),
    (a, b) => referenceKey(a) === referenceKey(b),
  )

const listedKeys = ["id", "name", "lead", "startedBy", "issue"] as const

const ListedThread = Schema.Struct(Struct.pick(Thread.fields, listedKeys))

type ListedThread = typeof ListedThread.Type

type ReportingThread = (issue: Issue, pullRequest: PullRequestRef) => string | null

const reportingThreadOf =
  (
    listed: ReadonlyArray<ListedThread>,
    opened: ReadonlyArray<ThreadPullRequest>,
    reports: ReadonlyMap<string, ThreadReport>,
  ): ReportingThread =>
  (issue, pullRequest) => {
    const working = issueThreadPullRequests(listed, opened, issue, pullRequest)

    const written = working.flatMap(({ threadId }) => {
      const report = reports.get(threadId)

      return report !== undefined && Predicate.isTagged(report, "Written")
        ? [{ threadId, writtenAt: report.report.writtenAt }]
        : []
    })

    return Arr.isReadonlyArrayNonEmpty(written)
      ? Arr.max(
          written,
          Order.mapInput(DateTime.Order, ({ writtenAt }) => writtenAt),
        ).threadId
      : (working[0]?.threadId ?? null)
  }

const mergeAskOf = (
  { pullRequest, revision }: IssueMerge,
  mirror: Mirror | undefined,
  threadId: string | null,
): InboxMergeAsk | null => {
  const pr = mirror === undefined ? undefined : mirroredPullRequest(mirror, pullRequest)

  return pr === undefined
    ? null
    : {
        pullRequestId: pr.id,
        revision,
        pullRequest: summaryOf(pr),
        state: Equal.equals(revision, new Revision({ base: pr.base, head: pr.head }))
          ? "current"
          : "changed",
        threadId,
      }
}

const issueItems = (
  leads: ReadonlyMap<string, IssueLead>,
  issues: ReadonlyArray<Issue>,
  stalled: Stalled,
  mirror: Mirror | undefined,
  merged: ReadonlySet<string>,
  reportingThread: ReportingThread,
) =>
  issues.flatMap((issue) => {
    const { leadId, number, title, description, standing, changedAt } = issue
    const lead = leads.get(leadId)

    if (lead === undefined) return []

    const item = { lead, number, title, description }

    return Match.valueTags(standing, {
      NeedsYou: (needs) => {
        const { merge } = needs

        if (merge !== undefined && merged.has(referenceKey(merge.pullRequest))) return []

        return [
          InboxIssue.make({
            ...item,
            reason: needs,
            merge:
              merge === undefined
                ? null
                : mergeAskOf(merge, mirror, reportingThread(issue, merge.pullRequest)),
            since: changedAt,
          }),
        ]
      },
      InProgress: () => {
        const since = stalled.get(issueKey(issue))

        return since === undefined
          ? []
          : [InboxIssue.make({ ...item, reason: IssueStalled.make({}), merge: null, since })]
      },
      Done: () => [],
    })
  })

const onlyReadyToMerge = ({ reasons }: InboxPullRequest) =>
  reasons.every(Predicate.isTagged("ReadyToMerge"))

const leftOut =
  (leads: ReadonlyMap<string, IssueLead>) =>
  ({ thread, ended, update }: FinishedThread) =>
    (thread.startedBy !== null && leads.has(thread.startedBy)) ||
    ((update || thread.lead !== null) && Predicate.isTagged(ended.ending, "Done"))

const leadsOf = (listed: ReadonlyArray<ListedThread>): ReadonlyArray<IssueLead> =>
  listed.flatMap(({ id, name, lead }) => (lead === null ? [] : [{ id, name, mark: lead.mark }]))

interface Waiting {
  readonly listed: ReadonlyArray<ListedThread>
  readonly opened: ReadonlyArray<ThreadPullRequest>
  readonly reports: ReadonlyMap<string, ThreadReport>
  readonly issues: ReadonlyArray<Issue>
  readonly stalled: Stalled
  readonly mirror: Mirror | undefined
  readonly merged: ReadonlySet<string>
  readonly threads: ReadonlyArray<WaitingThread>
  readonly finished: ReadonlyArray<FinishedThread>
  readonly pullRequests: ReadonlyArray<WaitingPullRequest>
  readonly questions: ReadonlyArray<OutsideQuestion>
  readonly checkIns: ReadonlyArray<CheckIn>
  readonly outsideAgentRequests: ReadonlyArray<OutsideAgentRequest>
  readonly global: ReadonlyArray<WaitingRequest>
}

const inboxOf = (waiting: Waiting): InboxItems => {
  const leads = new Map(leadsOf(waiting.listed).map((lead) => [lead.id, lead]))

  const issues = issueItems(
    leads,
    waiting.issues,
    waiting.stalled,
    waiting.mirror,
    waiting.merged,
    reportingThreadOf(waiting.listed, waiting.opened, waiting.reports),
  )

  const asked = new Set(
    issues.flatMap(({ merge }) => (merge === null ? [] : [referenceKey(merge.pullRequest.ref)])),
  )

  const foldedIntoIssue = (item: InboxPullRequest) =>
    asked.has(referenceKey(item.pullRequest.ref)) && onlyReadyToMerge(item)

  return Arr.sort(
    [
      ...waiting.threads.map(waitingItem),
      ...issues,
      ...Arr.filter(waiting.finished, Predicate.not(leftOut(leads))).map(finishedItem),
      ...waiting.questions,
      ...waiting.checkIns,
      ...waiting.outsideAgentRequests,
      ...globalItem(waiting.global),
      ...Arr.filter(pullRequestItems(waiting.pullRequests), Predicate.not(foldedIntoIssue)),
    ],
    order,
  )
}

const reasonsOf = ({
  attention,
  checks,
}: MirroredPullRequest): ReadonlyArray<PullRequestReason> => {
  const reasons: Array<PullRequestReason> = []

  if (attention?.changesRequested) reasons.push(ChangesRequested.make({}))

  if (checks === "failing") {
    reasons.push(ChecksFailing.make({ failing: attention?.failingChecks ?? [] }))
  }

  if (attention && attention.awaitingReply > 0) {
    reasons.push(AwaitingReply.make({ reviewThreads: attention.awaitingReply }))
  }

  if (reasons.length === 0 && attention?.approved && attention.mergeClean) {
    reasons.push(ReadyToMerge.make({}))
  }

  return reasons
}

const kindOf: Partial<Record<PullRequestReason["_tag"], EventKind>> = {
  ChangesRequested: "ChangesRequested",
  ChecksFailing: "ChecksFailed",
  AwaitingReply: "ReviewFeedback",
}

const heldBackOf = (
  reason: PullRequestReason,
  { details }: MirroredPullRequest,
): ReadonlyArray<PullRequestReason> => {
  if (details === null) return []

  const { changesRequested, reviewThreads } = heldBackFeedback(details)

  if (Predicate.isTagged(reason, "ChangesRequested"))
    return changesRequested.length > 0 ? [reason] : []

  return Predicate.isTagged(reason, "AwaitingReply") && reviewThreads.length > 0
    ? [AwaitingReply.make({ reviewThreads: reviewThreads.length })]
    : []
}

const leftToYou = (pr: MirroredPullRequest, standings: ReadonlyArray<PullRequestStanding>) => {
  const left = reasonsOf(pr).map((reason) => {
    const kind = kindOf[reason._tag]
    const standing = standings.filter(({ kinds }) => kind !== undefined && kinds.includes(kind))

    return standing.some(({ state }) => state === "handling")
      ? { reasons: heldBackOf(reason, pr), triedBy: [] }
      : {
          reasons: [reason],
          triedBy: standing.map(({ thread }): TriedThread => ({
            threadId: thread.id,
            name: thread.name,
          })),
        }
  })

  return {
    reasons: left.flatMap(({ reasons }) => reasons),
    triedBy: Arr.dedupeWith(
      left.flatMap(({ triedBy }) => triedBy),
      (a, b) => a.threadId === b.threadId,
    ),
  }
}

const yourPullRequests = (
  mirror: Mirror | undefined,
  standings: ReadonlyArray<PullRequestStanding>,
): ReadonlyArray<WaitingPullRequest> => {
  const standingsOf = Arr.groupBy(standings, ({ pullRequest }) => referenceKey(pullRequest))

  return (mirror?.repositories ?? []).flatMap(({ pullRequests }) =>
    pullRequests.flatMap((pr) => {
      if (!pr.viewerIsAuthor) return []

      const { reasons, triedBy } = leftToYou(pr, standingsOf[referenceKey(pr.ref)] ?? [])

      if (!Arr.isReadonlyArrayNonEmpty(reasons)) return []

      const merge = reasons.some(Predicate.isTagged("ReadyToMerge"))
        ? { pullRequestId: pr.id, revision: new Revision({ base: pr.base, head: pr.head }) }
        : null

      return [{ pullRequest: summaryOf(pr), reasons, triedBy, merge, since: pr.updatedAt }]
    }),
  )
}

const reviewable = (queued: ReadonlyArray<QueuedPullRequest>) =>
  queued.flatMap((row) => (canRunQueueWork(row) ? [row.pullRequest] : []))

const samePullRequests = (
  before: ReadonlyArray<PullRequestSummary>,
  after: ReadonlyArray<PullRequestSummary>,
) =>
  before.length === after.length &&
  before.every((summary, index) => {
    const next = after[index]

    return (
      next !== undefined &&
      referenceKey(summary.ref) === referenceKey(next.ref) &&
      DateTime.Equivalence(summary.updatedAt, next.updatedAt)
    )
  })

export class Inbox extends Context.Service<
  Inbox,
  {
    readonly watch: () => Stream.Stream<InboxItems>
  }
>()("@glass/server/Inbox") {
  static readonly layer = Layer.effect(
    Inbox,
    Effect.gen(function* () {
      const threads = yield* Threads
      const issues = yield* Issues
      const queue = yield* Queue
      const agentReviews = yield* AgentReviews
      const questions = yield* OutsideQuestions
      const checkIns = yield* CheckIns
      const mirror = yield* PullRequestMirror
      const globalChat = yield* GlobalChat
      const oauth = yield* McpOAuth
      const standings = yield* PullRequestStandings
      const stalled = yield* stalledIssues
      const threadPullRequests = yield* ThreadPullRequests
      const reports = yield* Reports
      const github = yield* GitHubClient
      const ended = yield* SubscriptionRef.make<ReadonlyMap<string, EndedState>>(new Map())

      const lookUpEnded = Effect.fnUntraced(function* (
        filed: ReadonlyArray<Issue>,
        mirrored: Mirror | undefined,
      ) {
        if (mirrored === undefined) return

        const known = yield* SubscriptionRef.get(ended)

        const gone = mergeAsked(filed).filter(
          (pullRequest) =>
            !known.has(referenceKey(pullRequest)) && leftTheMirror(mirrored, pullRequest),
        )

        if (gone.length === 0) return

        const found = yield* github
          .queuedPullRequests(gone)
          .pipe(Effect.provideService(BackgroundGitHubRequest, true))

        yield* SubscriptionRef.update(
          ended,
          (before) =>
            new Map([
              ...before,
              ...Arr.zip(gone, found).flatMap(([pullRequest, lookedUp]) =>
                lookedUp?.state === "merged" || lookedUp?.state === "closed"
                  ? [[referenceKey(pullRequest), lookedUp.state] as const]
                  : [],
              ),
            ]),
        )
      })

      yield* Stream.zipLatest(issues.watch(), mirror.changes).pipe(
        Stream.runForEach(([filed, mirrored]) =>
          lookUpEnded(filed, mirrored).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Couldn't read whether asked merges happened", cause),
            ),
          ),
        ),
        Effect.forkScoped,
      )

      const merged = SubscriptionRef.changes(ended).pipe(
        Stream.map(
          (states) =>
            new Set([...states].flatMap(([key, state]) => (state === "merged" ? [key] : []))),
        ),
      )

      const finishedReviewOf = (pullRequest: PullRequestSummary) =>
        agentReviews.watch(pullRequest.ref).pipe(
          Stream.map(({ review, job }): WaitingPullRequest | null =>
            review === null || job.status !== "finished"
              ? null
              : {
                  pullRequest,
                  reasons: [
                    AgentReviewFinished.make({
                      writtenAt: review.writtenAt,
                      opening: splitOpening(review.markdown).opening,
                    }),
                  ],
                  triedBy: [],
                  merge: null,
                  since: review.writtenAt,
                },
          ),
          Stream.catch((cause) =>
            Stream.fromEffect(
              Effect.logWarning("Couldn't read a queued PR's Agent review", cause).pipe(
                Effect.as(null),
              ),
            ),
          ),
        )

      const finishedAgentReviews: Stream.Stream<ReadonlyArray<WaitingPullRequest>> = queue
        .watch()
        .pipe(
          Stream.map(reviewable),
          Stream.changesWith(samePullRequests),
          Stream.switchMap((pullRequests): Stream.Stream<ReadonlyArray<WaitingPullRequest>> =>
            Arr.isReadonlyArrayNonEmpty(pullRequests)
              ? Stream.zipLatestAll(...pullRequests.map(finishedReviewOf)).pipe(
                  Stream.map(Arr.filter(Predicate.isNotNull)),
                )
              : Stream.make([]),
          ),
          Stream.catch((cause) =>
            Stream.fromEffect(
              Effect.logWarning("Couldn't read the Queue for the Inbox", cause).pipe(
                Effect.as<ReadonlyArray<WaitingPullRequest>>([]),
              ),
            ),
          ),
        )

      const waitingPullRequests = Stream.zipLatest(
        finishedAgentReviews,
        Stream.zipLatest(mirror.changes, standings.watch()).pipe(
          Stream.map(([mirrored, standing]) => yourPullRequests(mirrored, standing)),
        ),
      ).pipe(Stream.map(([finished, yours]) => [...finished, ...yours]))

      return Inbox.of({
        watch: () =>
          Stream.zipLatestAll(
            threads.watch().pipe(
              Stream.orDie,
              Stream.map((listed) => listed.map((thread) => Struct.pick(thread, listedKeys))),
              Stream.changesWith(Schema.toEquivalence(Schema.Array(ListedThread))),
            ),
            threadPullRequests.watch(),
            reports.watch(),
            issues.watch(),
            stalled,
            mirror.changes,
            merged,
            threads.watchWaiting(),
            threads.watchFinished(),
            waitingPullRequests,
            questions.watch(),
            checkIns.watch(),
            oauth.watchRequests(),
            globalChat.waiting,
          ).pipe(
            Stream.map(
              ([
                listed,
                opened,
                reported,
                filed,
                stalledNow,
                mirrored,
                done,
                waiting,
                finished,
                pullRequests,
                asked,
                checkingIn,
                connecting,
                global,
              ]) =>
                inboxOf({
                  listed,
                  opened,
                  reports: reported,
                  issues: filed,
                  stalled: stalledNow,
                  mirror: mirrored,
                  merged: done,
                  threads: waiting,
                  finished,
                  pullRequests,
                  questions: asked,
                  checkIns: checkingIn,
                  outsideAgentRequests: connecting,
                  global,
                }),
            ),
            Stream.changesWith(Schema.toEquivalence(InboxItems)),
          ),
      })
    }),
  )
}
