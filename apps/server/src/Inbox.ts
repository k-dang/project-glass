import {
  type CheckIn,
  InboxThread,
  InboxRecruit,
  type Swarm,
  InboxIssue,
  type Issue,
  IssueStalled,
  type IssueLead,
  type InboxMergeAsk,
  InboxGlobalChat,
  type InboxItem,
  InboxItems,
  type OutsideAgentRequest,
  type AgentInput,
  inboxGroupOf,
  inboxGroups,
  Thread,
  type ThreadPullRequest,
  type ThreadReport,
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
} from "effect"
import { CheckIns } from "./CheckIns"
import { memberOf, SwarmStore } from "./SwarmStore"
import { Issues } from "./Issues"
import { Threads, type FinishedThread, type WaitingThread } from "./Threads"
import { GlobalChat } from "./GlobalChat"
import { McpOAuth } from "./mcp/McpOAuth"
import { AgentInputs } from "./AgentInputs"
import {
  type Mirror,
  mirroredPullRequest,
  mirroredRevision,
  PullRequestMirror,
  summaryOf,
} from "./PullRequestMirror"
import { Reports } from "./Reports"
import { issueThreadPullRequests, ThreadPullRequests } from "./ThreadPullRequests"
import { issueKey, type Stalled, stalledIssues } from "./stalledIssues"
import { Transcripts, type WaitingRequest } from "./Transcripts"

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

const recruits = (swarm: Swarm) =>
  swarm.on
    ? swarm.members.flatMap((member) => {
        if (member.state !== "proposed" || member.invitedBy === null) return []

        const inviter = memberOf(swarm, member.invitedBy)

        return inviter
          ? [
              InboxRecruit.make({
                swarmId: swarm.id,
                objective: swarm.objective,
                inviter: inviter.name,
                member,
                since: member.since,
              }),
            ]
          : []
      })
    : []

const finishedItem = ({ thread, ended }: FinishedThread) =>
  InboxThread.make({
    thread,
    reasons: [TurnFinished.make({ ended })],
    since: ended.at,
  })

const listedKeys = ["id", "name", "lead", "startedBy", "issue"] as const

const ListedThread = Schema.Struct(Struct.pick(Thread.fields, listedKeys))

type ListedThread = typeof ListedThread.Type

const reportingThread = (
  onPullRequest: ReadonlyArray<ThreadPullRequest>,
  reports: ReadonlyMap<string, ThreadReport>,
) => {
  const written = onPullRequest.flatMap(({ threadId }) => {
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
    : (onPullRequest[0]?.threadId ?? null)
}

const issueItems = (
  leads: ReadonlyMap<string, IssueLead>,
  { listed, opened, reports, running, issues, stalled, mirror }: Waiting,
) =>
  issues.flatMap((issue) => {
    const { leadId, number, title, description, standing, changedAt } = issue
    const lead = leads.get(leadId)

    if (lead === undefined) return []

    const item = { lead, number, title, description }

    return Match.valueTags(standing, {
      NeedsYou: (needs) => {
        const ask = (merge: InboxMergeAsk | null) => [
          InboxIssue.make({ ...item, reason: needs, merge, since: changedAt }),
        ]

        const request = needs.merge

        if (!request) return ask(null)

        const onPullRequest = issueThreadPullRequests(listed, opened, issue, request.pullRequest)

        if (onPullRequest.some(({ threadId }) => running.has(threadId))) return []

        const pr = mirror && mirroredPullRequest(mirror, request.pullRequest)

        if (!pr) return ask(null)

        if (!Equal.equals(request.revision, mirroredRevision(pr))) return []

        return ask({
          pullRequestId: pr.id,
          revision: request.revision,
          pullRequest: summaryOf(pr),
          threadId: reportingThread(onPullRequest, reports),
        })
      },
      InProgress: ({ review }) => {
        if (review?.pending) return []
        const since = stalled.get(issueKey(issue))

        return since === undefined
          ? []
          : [
              InboxIssue.make({
                ...item,
                reason: IssueStalled.make(review ? { review } : {}),
                merge: null,
                since,
              }),
            ]
      },
      Done: () => [],
    })
  })

const leftOut =
  (leads: ReadonlyMap<string, IssueLead>) =>
  ({ thread, ended }: FinishedThread) =>
    (thread.startedBy !== null && leads.has(thread.startedBy)) ||
    Predicate.isTagged(ended.ending, "Done")

const leadsOf = (listed: ReadonlyArray<ListedThread>): ReadonlyArray<IssueLead> =>
  listed.flatMap(({ id, name, lead }) => (lead === null ? [] : [{ id, name, mark: lead.mark }]))

interface Waiting {
  readonly listed: ReadonlyArray<ListedThread>
  readonly opened: ReadonlyArray<ThreadPullRequest>
  readonly reports: ReadonlyMap<string, ThreadReport>
  readonly running: ReadonlySet<string>
  readonly issues: ReadonlyArray<Issue>
  readonly stalled: Stalled
  readonly mirror: Mirror | undefined
  readonly threads: ReadonlyArray<WaitingThread>
  readonly finished: ReadonlyArray<FinishedThread>
  readonly inputs: ReadonlyArray<AgentInput>
  readonly checkIns: ReadonlyArray<CheckIn>
  readonly outsideAgentRequests: ReadonlyArray<OutsideAgentRequest>
  readonly global: ReadonlyArray<WaitingRequest>
  readonly proposals: ReadonlyArray<InboxRecruit>
}

const inboxOf = (waiting: Waiting): InboxItems => {
  const leads = new Map(leadsOf(waiting.listed).map((lead) => [lead.id, lead]))

  return Arr.sort(
    [
      ...waiting.threads.map(waitingItem),
      ...issueItems(leads, waiting),
      ...Arr.filter(waiting.finished, Predicate.not(leftOut(leads))).map(finishedItem),
      ...waiting.inputs,
      ...waiting.checkIns,
      ...waiting.outsideAgentRequests,
      ...globalItem(waiting.global),
      ...waiting.proposals,
    ],
    order,
  )
}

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
      const swarms = yield* SwarmStore
      const issues = yield* Issues
      const inputs = yield* AgentInputs
      const checkIns = yield* CheckIns
      const mirror = yield* PullRequestMirror
      const globalChat = yield* GlobalChat
      const oauth = yield* McpOAuth
      const stalled = yield* stalledIssues
      const threadPullRequests = yield* ThreadPullRequests
      const reports = yield* Reports
      const transcripts = yield* Transcripts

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
            transcripts.running,
            issues.watch(),
            stalled,
            mirror.changes,
            threads.watchWaiting(),
            threads.watchFinished(),
            inputs.watch(),
            checkIns.watch(),
            oauth.watchRequests(),
            globalChat.waiting,
            swarms.watch().pipe(
              Stream.map((groups) => groups.flatMap(recruits)),
              Stream.changesWith(Schema.toEquivalence(Schema.Array(InboxRecruit))),
            ),
          ).pipe(
            Stream.map(
              ([
                listed,
                opened,
                reported,
                running,
                filed,
                stalledNow,
                mirrored,
                waiting,
                finished,
                asked,
                checkingIn,
                connecting,
                global,
                proposals,
              ]) =>
                inboxOf({
                  listed,
                  opened,
                  reports: reported,
                  running,
                  issues: filed,
                  stalled: stalledNow,
                  mirror: mirrored,
                  threads: waiting,
                  finished,
                  inputs: asked,
                  checkIns: checkingIn,
                  outsideAgentRequests: connecting,
                  global,
                  proposals,
                }),
            ),
            Stream.changesWith(Schema.toEquivalence(InboxItems)),
          ),
      })
    }),
  )
}
