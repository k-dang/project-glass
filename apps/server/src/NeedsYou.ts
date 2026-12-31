import {
  NeedsYouThread,
  NeedsYouLeadQuestion,
  NeedsYouGlobalChat,
  NeedsYouItems,
  type NeedsYouReport,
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
import { Threads, type WaitingThread } from "./Threads"
import { isPutAway } from "./threadStanding"
import { ThreadStandings } from "./ThreadStandings"
import { GlobalChat } from "./GlobalChat"

const oldestFirst = Order.mapInput(
  DateTime.Order,
  Match.typeTags<NeedsYouThread | NeedsYouLeadQuestion | NeedsYouReport>()({
    Thread: ({ since }) => since,
    LeadQuestion: ({ question }) => question.askedAt,
    Report: ({ endedAt }) => endedAt,
  }),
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
  leads: ReadonlySet<string>,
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

const leadQuestionItems = (
  leads: ReadonlySet<string>,
  threads: ReadonlyArray<Thread>,
): ReadonlyArray<NeedsYouLeadQuestion> =>
  threads.flatMap(({ id, name, startedBy, question }) => {
    const leadId = startedBy ?? id

    return question === null || !leads.has(leadId)
      ? []
      : [NeedsYouLeadQuestion.make({ leadId, id, name, question })]
  })

interface Waiting {
  readonly threads: ReadonlyArray<Thread>
  readonly standings: ThreadStandingList
  readonly asking: ReadonlyArray<WaitingThread>
  readonly reports: ReadonlyArray<NeedsYouReport>
  readonly globalChat: boolean
  readonly isPutAway: (threadId: string) => boolean
}

const needsYouOf = (waiting: Waiting): NeedsYouItems => {
  const leads = new Set(
    waiting.threads.flatMap(({ id, lead }) => (lead === null || waiting.isPutAway(id) ? [] : [id])),
  )

  return [
    ...Arr.sort(
      [
        ...waiting.asking.map(waitingItem),
        ...leadQuestionItems(leads, waiting.threads),
        ...unfinishedItems(leads, waiting),
        ...waiting.reports.filter(({ leadId }) => leads.has(leadId)),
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
      const globalChat = yield* GlobalChat
      const standings = yield* ThreadStandings

      return NeedsYou.of({
        watch: () =>
          Stream.zipLatestAll(
            threads.watch().pipe(Stream.orDie),
            standings.watch(),
            threads.watchWaiting(),
            threads.watchUnreadReports(),
            globalChat.waiting,
            threads.settledByHand,
            threads.keptGoing,
          ).pipe(
            Stream.map(([all, standing, asking, reports, chatWaiting, settled, kept]) =>
              needsYouOf({
                threads: all,
                standings: standing,
                asking,
                reports,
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
