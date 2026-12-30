import {
  type LeadThread,
  KeptThread,
  type Thread,
  type ThreadError,
  type ThreadNotFound,
  type ThreadPullRequest,
  ThreadPullRequestState,
  ThreadsRemoved,
  type ThreadStandingList,
} from "@glass/contracts"
import {
  Array as Arr,
  Context,
  type DateTime,
  Effect,
  Exit,
  Layer,
  Option,
  Predicate,
  Schema,
  Stream,
} from "effect"
import { activityWithSideChats } from "./threadStanding"
import { LeadThreads } from "./LeadThreads"
import { ThreadPullRequests } from "./ThreadPullRequests"
import { Threads } from "./Threads"
import { isSettledBy, standingOf, type StandingFacts } from "./threadStanding"
import { Transcripts } from "./Transcripts"
import { warn } from "./diagnosticLog"

const sameIds = Schema.toEquivalence(Schema.Array(Schema.String))

const closedAt = (one: LeadThread | undefined) =>
  one !== undefined && Predicate.isTagged(one.standing, "Closed") ? one.changedAt : undefined

const closedByLead = (all: ReadonlyArray<LeadThread>): ReadonlyMap<string, DateTime.Utc> =>
  new Map(
    all.flatMap((one): ReadonlyArray<[string, DateTime.Utc]> => {
      const at = closedAt(one)

      return at === undefined ? [] : [[one.id, at]]
    }),
  )

const pullRequestsByThread = (listed: ReadonlyArray<ThreadPullRequest>) =>
  Arr.groupBy(listed, ({ threadId }) => threadId)

interface StandingRow {
  readonly facts: StandingFacts
  readonly listed: ThreadStandingList[number]
}

const sameStates = Schema.toEquivalence(Schema.Array(ThreadPullRequestState))

const sameFacts = (a: StandingFacts, b: StandingFacts) =>
  a.thread.lead === b.thread.lead &&
  a.thread.forReview === b.thread.forReview &&
  a.waiting === b.waiting &&
  a.running === b.running &&
  a.backgrounded === b.backgrounded &&
  a.lastEnd === b.lastEnd &&
  a.lastEndUnseen === b.lastEndUnseen &&
  sameStates(a.pullRequests, b.pullRequests) &&
  a.closedByLead === b.closedByLead &&
  a.keptGoing === b.keptGoing &&
  a.settledByHand === b.settledByHand

export class ThreadStandings extends Context.Service<
  ThreadStandings,
  {
    readonly watch: () => Stream.Stream<ThreadStandingList>
    readonly watchSettled: () => Stream.Stream<ReadonlyArray<string>>
    readonly isSettled: (threadId: string) => Effect.Effect<boolean>
    readonly settle: (threadId: string) => Effect.Effect<void, ThreadNotFound | ThreadError>
    readonly removeSettled: (
      threadIds: ReadonlyArray<string>,
      force: boolean,
    ) => Effect.Effect<ThreadsRemoved>
  }
>()("@glass/server/ThreadStandings") {
  static readonly layer = Layer.effect(
    ThreadStandings,
    Effect.gen(function* () {
      const pullRequests = yield* ThreadPullRequests
      const threads = yield* Threads
      const transcripts = yield* Transcripts
      const leadThreads = yield* LeadThreads

      const standings = Stream.zipLatestAll(
        threads.watch().pipe(Stream.orDie),
        pullRequests.watch().pipe(Stream.map(pullRequestsByThread)),
        leadThreads.watch().pipe(Stream.map(closedByLead)),
        transcripts.running,
        transcripts.backgrounded,
        transcripts.waiting,
        transcripts.unseen,
        transcripts.ended,
        threads.keptGoing,
        threads.settledByHand,
      ).pipe(
        Stream.mapAccum(
          () => new Map<string, StandingRow>(),
          (
            previous,
            [
              all,
              states,
              closed,
              running,
              backgrounded,
              waiting,
              unseen,
              ended,
              keptGoing,
              settledByHand,
            ],
          ) => {
            const next = new Map<string, StandingRow>()
            const settled: Thread[] = []

            const sideChats = Arr.groupBy(
              all.filter(({ sideChat }) => sideChat !== null),
              ({ sideChat }) => sideChat?.of ?? "",
            )

            const listed = all.map((thread) => {
              const { id } = thread
              const beside = (sideChats[id] ?? []).map((sideChat) => sideChat.id)

              const facts: StandingFacts = {
                thread,
                ...activityWithSideChats(id, beside, { waiting, running, backgrounded }),
                lastEnd: unseen.get(id) ?? ended.get(id),
                lastEndUnseen: unseen.has(id),
                pullRequests: (states[id] ?? []).map(({ state }) => state),
                closedByLead: closed.get(id),
                keptGoing: keptGoing.get(id),
                settledByHand: settledByHand.get(id),
              }

              const old = previous.get(id)

              const row =
                old && sameFacts(old.facts, facts)
                  ? old
                  : {
                      facts,
                      listed: { threadId: id, standing: standingOf(facts) },
                    }

              next.set(id, row)

              if (Predicate.isTagged(row.listed.standing, "Settled")) settled.push(thread)

              return row.listed
            })

            return [next, [{ listed, settled }]] as const
          },
        ),
      )

      const shared = yield* Stream.share(standings, { capacity: 1, replay: 1, strategy: "sliding" })

      const settledNow = standings.pipe(
        Stream.runHead,
        Effect.map((current) => Option.getOrUndefined(current)?.settled ?? []),
      )

      const settledById = Effect.fnUntraced(function* (threadId: string) {
        const history = yield* threads.settlementHistory(threadId)

        if (history === undefined) return false

        const { thread, keptGoing, settledByHand, sideChats } = history
        const opened = yield* pullRequests.ofThread(threadId)

        const waiting = yield* transcripts.waitingNow
        const running = yield* transcripts.runningNow
        const backgrounded = yield* transcripts.backgroundedNow

        return isSettledBy({
          thread,
          ...activityWithSideChats(threadId, sideChats, { waiting, running, backgrounded }),
          pullRequests: opened.map(({ state }) => state),
          closedByLead: closedAt(yield* leadThreads.lookup(threadId)),
          keptGoing,
          settledByHand,
        })
      })

      const removeSettled = Effect.fn("ThreadStandings.removeSettled")(function* (
        threadIds: ReadonlyArray<string>,
        force: boolean,
      ) {
        const settled = new Map((yield* settledNow).map((thread) => [thread.id, thread]))
        const removed: string[] = []
        const kept: KeptThread[] = []
        const skipped: string[] = []
        const failed: string[] = []

        for (const id of new Set(threadIds)) {
          const thread = settled.get(id)

          if (!thread || thread.lead !== null) {
            skipped.push(id)
            continue
          }

          const exit = yield* Effect.exit(threads.removeIf(id, settledById(id), force))

          if (Exit.isFailure(exit)) {
            yield* warn(`Couldn't remove Settled Thread ${id}`, exit.cause)
            failed.push(id)
          } else if (exit.value === "unwanted") skipped.push(id)
          else if (exit.value === "removed") removed.push(id)
          else kept.push(new KeptThread({ thread, reason: exit.value }))
        }

        return new ThreadsRemoved({ removed, kept, skipped, failed })
      })

      return ThreadStandings.of({
        watch: () => shared.pipe(Stream.map(({ listed }) => listed)),
        watchSettled: () =>
          shared.pipe(
            Stream.map(({ settled }) => settled.map(({ id }) => id)),
            Stream.changesWith(sameIds),
          ),
        isSettled: settledById,
        settle: (threadId) => threads.settle(threadId, settledById),
        removeSettled,
      })
    }),
  )
}
