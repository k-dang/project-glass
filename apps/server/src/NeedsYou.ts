import {
  NeedsYouThread,
  NeedsYouLeadThread,
  type LeadThread,
  leadThreadName,
  LeadThreadStalled,
  type LeadOf,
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
import { LeadThreads } from "./LeadThreads"
import { Threads, type WaitingThread } from "./Threads"
import { isPutAway } from "./threadStanding"
import { ThreadStandings } from "./ThreadStandings"
import { GlobalChat } from "./GlobalChat"
import { type Stalled, stalledThreads } from "./stalledThreads"

const oldestFirst = Order.mapInput(
  DateTime.Order,
  (item: NeedsYouThread | NeedsYouLeadThread) => item.since,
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
  leads: ReadonlyMap<string, LeadOf>,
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

const leadThreadItems = (
  leads: ReadonlyMap<string, LeadOf>,
  { threads, standings, leadThreads, stalled }: Waiting,
) => {
  const settled = new Set(
    standings.flatMap(({ threadId, standing }) =>
      Predicate.isTagged(standing, "Settled") ? [threadId] : [],
    ),
  )

  const awaited = new Set(leadThreads.map(({ unstarted }) => unstarted?.waitsFor))

  return leadThreads.flatMap((one) => {
    const { id, leadId, unstarted, standing } = one
    const lead = leads.get(leadId)

    if (lead === undefined) return []

    const item = { lead, id, name: leadThreadName(one, threads), started: unstarted === null }

    return Match.valueTags(standing, {
      NeedsYou: (needs) => [
        NeedsYouLeadThread.make({ ...item, reason: needs, since: needs.askedAt }),
      ],
      Open: () => {
        const since = stalled.get(id)

        return since === undefined || (settled.has(id) && !awaited.has(id))
          ? []
          : [NeedsYouLeadThread.make({ ...item, reason: LeadThreadStalled.make({}), since })]
      },
      Closed: () => [],
    })
  })
}

interface Waiting {
  readonly threads: ReadonlyArray<Thread>
  readonly standings: ThreadStandingList
  readonly asking: ReadonlyArray<WaitingThread>
  readonly leadThreads: ReadonlyArray<LeadThread>
  readonly stalled: Stalled
  readonly globalChat: boolean
  readonly isPutAway: (threadId: string) => boolean
}

const needsYouOf = (waiting: Waiting): NeedsYouItems => {
  const leads = new Map(
    waiting.threads.flatMap(({ id, name, lead }): ReadonlyArray<[string, LeadOf]> =>
      lead === null || waiting.isPutAway(id) ? [] : [[id, { id, name }]],
    ),
  )

  return [
    ...Arr.sort(
      [
        ...waiting.asking.map(waitingItem),
        ...leadThreadItems(leads, waiting),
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
      const leadThreads = yield* LeadThreads
      const globalChat = yield* GlobalChat
      const standings = yield* ThreadStandings
      const stalledTimes = yield* stalledThreads

      return NeedsYou.of({
        watch: () =>
          Stream.zipLatestAll(
            threads.watch().pipe(Stream.orDie),
            standings.watch(),
            threads.watchWaiting(),
            leadThreads.watch(),
            stalledTimes,
            globalChat.waiting,
            threads.settledByHand,
            threads.keptGoing,
          ).pipe(
            Stream.map(([all, standing, asking, ofLeads, stalled, chatWaiting, settled, kept]) =>
              needsYouOf({
                threads: all,
                standings: standing,
                asking,
                leadThreads: ofLeads,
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
