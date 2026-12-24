import {
  type CheckIn,
  InboxThread,
  InboxIssue,
  type Issue,
  IssueStalled,
  IssueLead,
  InboxGlobalChat,
  type InboxItem,
  InboxItems,
  type OutsideAgentRequest,
  type AgentInput,
  inboxGroupOf,
  inboxGroups,
  type Thread,
  TurnFinished,
  WaitingRequests,
} from "@glass/contracts"
import {
  Array as Arr,
  Context,
  DateTime,
  Effect,
  Layer,
  Match,
  Order,
  Predicate,
  Schema,
  Stream,
} from "effect"
import { CheckIns } from "./CheckIns"
import { Issues } from "./Issues"
import { Threads, type FinishedThread, type WaitingThread } from "./Threads"
import { GlobalChat } from "./GlobalChat"
import { McpOAuth } from "./mcp/McpOAuth"
import { AgentInputs } from "./AgentInputs"
import { issueKey, type Stalled, stalledIssues } from "./stalledIssues"
import type { WaitingRequest } from "./Transcripts"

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

const issueItems = (leads: ReadonlyMap<string, IssueLead>, { issues, stalled }: Waiting) =>
  issues.flatMap((issue) => {
    const { leadId, number, title, description, standing, changedAt } = issue
    const lead = leads.get(leadId)

    if (lead === undefined) return []

    const item = { lead, number, title, description }

    return Match.valueTags(standing, {
      NeedsYou: (needs) => [InboxIssue.make({ ...item, reason: needs, since: changedAt })],
      InProgress: () => {
        const since = stalled.get(issueKey(issue))

        return since === undefined
          ? []
          : [InboxIssue.make({ ...item, reason: IssueStalled.make({}), since })]
      },
      Done: () => [],
    })
  })

const leftOut =
  (leads: ReadonlyMap<string, IssueLead>) =>
  ({ thread, ended }: FinishedThread) =>
    (thread.startedBy !== null && leads.has(thread.startedBy)) ||
    Predicate.isTagged(ended.ending, "Done")

const leadsOf = (listed: ReadonlyArray<Thread>): ReadonlyArray<IssueLead> =>
  listed.flatMap(({ id, name, lead }) => (lead === null ? [] : [{ id, name, mark: lead.mark }]))

interface Waiting {
  readonly leads: ReadonlyArray<IssueLead>
  readonly issues: ReadonlyArray<Issue>
  readonly stalled: Stalled
  readonly threads: ReadonlyArray<WaitingThread>
  readonly finished: ReadonlyArray<FinishedThread>
  readonly inputs: ReadonlyArray<AgentInput>
  readonly checkIns: ReadonlyArray<CheckIn>
  readonly outsideAgentRequests: ReadonlyArray<OutsideAgentRequest>
  readonly global: ReadonlyArray<WaitingRequest>
}

const inboxOf = (waiting: Waiting): InboxItems => {
  const leads = new Map(waiting.leads.map((lead) => [lead.id, lead]))

  return Arr.sort(
    [
      ...waiting.threads.map(waitingItem),
      ...issueItems(leads, waiting),
      ...Arr.filter(waiting.finished, Predicate.not(leftOut(leads))).map(finishedItem),
      ...waiting.inputs,
      ...waiting.checkIns,
      ...waiting.outsideAgentRequests,
      ...globalItem(waiting.global),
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
      const issues = yield* Issues
      const inputs = yield* AgentInputs
      const checkIns = yield* CheckIns
      const globalChat = yield* GlobalChat
      const oauth = yield* McpOAuth
      const stalled = yield* stalledIssues

      return Inbox.of({
        watch: () =>
          Stream.zipLatestAll(
            threads
              .watch()
              .pipe(
                Stream.orDie,
                Stream.map(leadsOf),
                Stream.changesWith(Schema.toEquivalence(Schema.Array(IssueLead))),
              ),
            issues.watch(),
            stalled,
            threads.watchWaiting(),
            threads.watchFinished(),
            inputs.watch(),
            checkIns.watch(),
            oauth.watchRequests(),
            globalChat.waiting,
          ).pipe(
            Stream.map(
              ([
                leads,
                filed,
                stalledNow,
                waiting,
                finished,
                asked,
                checkingIn,
                connecting,
                global,
              ]) =>
                inboxOf({
                  leads,
                  issues: filed,
                  stalled: stalledNow,
                  threads: waiting,
                  finished,
                  inputs: asked,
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
