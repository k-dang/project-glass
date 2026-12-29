import {
  NeedsYouThread,
  NeedsYouIssue,
  type Issue,
  IssueStalled,
  IssueLead,
  NeedsYouGlobalChat,
  NeedsYouItems,
  type Thread,
  type ThreadStanding,
  type ThreadStandingList,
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
import { Issues } from "./Issues"
import { Threads, type WaitingThread } from "./Threads"
import { isPutAway } from "./threadStanding"
import { ThreadStandings } from "./ThreadStandings"
import { GlobalChat } from "./GlobalChat"
import { issueKey, type Stalled, stalledIssues } from "./stalledIssues"

const oldestFirst = Order.mapInput(
  DateTime.Order,
  (item: NeedsYouThread | NeedsYouIssue) => item.since,
)

const waitingItem = ({ thread, requests }: WaitingThread) =>
  NeedsYouThread.make({
    thread,
    requests: requests.map(({ part }) => part),
    since: Arr.min(
      Arr.map(requests, ({ since }) => since),
      DateTime.Order,
    ),
  })

const unfinishedAt = (standing: ThreadStanding) =>
  (Predicate.isTagged(standing, "Idle") || Predicate.isTagged(standing, "Backgrounded")) &&
  standing.unseen &&
  standing.ended !== null &&
  !Predicate.isTagged(standing.ended.ending, "Done")
    ? standing.ended.at
    : undefined

const unfinishedItems = (
  leads: ReadonlyMap<string, IssueLead>,
  { threads, standings }: Waiting,
): ReadonlyArray<NeedsYouThread> => {
  const unfinished = new Map(
    standings.map(({ threadId, standing }) => [threadId, unfinishedAt(standing)]),
  )

  return threads.flatMap((thread) => {
    const since = unfinished.get(thread.id)

    return since === undefined ||
      thread.sideChat !== null ||
      (thread.startedBy !== null && leads.has(thread.startedBy))
      ? []
      : [NeedsYouThread.make({ thread, requests: [], since })]
  })
}

const issueItems = (leads: ReadonlyMap<string, IssueLead>, { issues, stalled }: Waiting) =>
  issues.flatMap((issue) => {
    const { leadId, number, title, standing, changedAt } = issue
    const lead = leads.get(leadId)

    if (lead === undefined) return []

    const item = { lead, number, title }

    return Match.valueTags(standing, {
      NeedsYou: (needs) => [NeedsYouIssue.make({ ...item, reason: needs, since: changedAt })],
      InProgress: () => {
        const since = stalled.get(issueKey(issue))

        return since === undefined
          ? []
          : [NeedsYouIssue.make({ ...item, reason: IssueStalled.make({}), since })]
      },
      Done: () => [],
    })
  })

interface Waiting {
  readonly threads: ReadonlyArray<Thread>
  readonly standings: ThreadStandingList
  readonly asking: ReadonlyArray<WaitingThread>
  readonly issues: ReadonlyArray<Issue>
  readonly stalled: Stalled
  readonly globalChat: boolean
  readonly isPutAway: (threadId: string) => boolean
}

const needsYouOf = (waiting: Waiting): NeedsYouItems => {
  const leads = new Map(
    waiting.threads.flatMap(({ id, name, lead }): ReadonlyArray<[string, IssueLead]> =>
      lead === null || waiting.isPutAway(id) ? [] : [[id, { id, name }]],
    ),
  )

  return [
    ...Arr.sort(
      [
        ...waiting.asking.map(waitingItem),
        ...issueItems(leads, waiting),
        ...unfinishedItems(leads, waiting),
      ],
      oldestFirst,
    ),
    ...(waiting.globalChat ? [NeedsYouGlobalChat.make({})] : []),
  ]
}

export class NeedsYou extends Context.Service<
  NeedsYou,
  {
    readonly watch: () => Stream.Stream<NeedsYouItems>
  }
>()("@glass/server/NeedsYou") {
  static readonly layer = Layer.effect(
    NeedsYou,
    Effect.gen(function* () {
      const threads = yield* Threads
      const issues = yield* Issues
      const globalChat = yield* GlobalChat
      const standings = yield* ThreadStandings
      const stalledIssueTimes = yield* stalledIssues

      return NeedsYou.of({
        watch: () =>
          Stream.zipLatestAll(
            threads.watch().pipe(Stream.orDie),
            standings.watch(),
            threads.watchWaiting(),
            issues.watch(),
            stalledIssueTimes,
            globalChat.waiting,
            threads.settledByHand,
            threads.keptGoing,
          ).pipe(
            Stream.map(([all, standing, asking, filed, stalled, chatWaiting, settled, kept]) =>
              needsYouOf({
                threads: all,
                standings: standing,
                asking,
                issues: filed,
                stalled,
                globalChat: chatWaiting,
                isPutAway: (id) =>
                  isPutAway({ settledByHand: settled.get(id), keptGoing: kept.get(id) }),
              }),
            ),
            Stream.changesWith(Schema.toEquivalence(NeedsYouItems)),
          ),
      })
    }),
  )
}
