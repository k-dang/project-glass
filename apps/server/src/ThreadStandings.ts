import {
  type Issue,
  KeptThread,
  type Thread,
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
import { Issues } from "./Issues"
import { ThreadPullRequests } from "./ThreadPullRequests"
import { Threads } from "./Threads"
import { isSettledBy, standingOf, type StandingFacts } from "./threadStanding"
import { Transcripts } from "./Transcripts"
import { warn } from "./diagnosticLog"

const sameIds = Schema.toEquivalence(Schema.Array(Schema.String))

type DoneIssues = ReadonlyMap<string, ReadonlyMap<number, DateTime.Utc>>

const doneAt = (issue: Issue) =>
  Predicate.isTagged(issue.standing, "Done") ? issue.changedAt : undefined

const doneIssues = (issues: ReadonlyArray<Issue>): DoneIssues => {
  const done = new Map<string, Map<number, DateTime.Utc>>()

  for (const issue of issues) {
    const at = doneAt(issue)

    if (at !== undefined)
      done.set(issue.leadId, (done.get(issue.leadId) ?? new Map()).set(issue.number, at))
  }

  return done
}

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
  a.issueDoneAt === b.issueDoneAt &&
  a.keptGoing === b.keptGoing &&
  a.settledByHand === b.settledByHand

export class ThreadStandings extends Context.Service<
  ThreadStandings,
  {
    readonly watch: () => Stream.Stream<ThreadStandingList>
    readonly watchSettled: () => Stream.Stream<ReadonlyArray<string>>
    readonly isSettled: (threadId: string) => Effect.Effect<boolean>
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
      const issues = yield* Issues

      const standings = Stream.zipLatestAll(
        threads.watch().pipe(Stream.orDie),
        pullRequests.watch().pipe(Stream.map(pullRequestsByThread)),
        issues.watch().pipe(Stream.map(doneIssues)),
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
              done,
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
              const { id, startedBy, issue } = thread
              const beside = (sideChats[id] ?? []).map((sideChat) => sideChat.id)

              const facts: StandingFacts = {
                thread,
                waiting: [id, ...beside].some((asking) => waiting.has(asking)),
                running: running.has(id),
                backgrounded:
                  backgrounded.has(id) ||
                  beside.some((other) => running.has(other) || backgrounded.has(other)),
                lastEnd: unseen.get(id) ?? ended.get(id),
                lastEndUnseen: unseen.has(id),
                pullRequests: (states[id] ?? []).map(({ state }) => state),
                issueDoneAt:
                  startedBy === null || issue === null
                    ? undefined
                    : done.get(startedBy)?.get(issue),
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

        const linked =
          opened.length === 0 && thread.startedBy !== null && thread.issue !== null
            ? yield* issues.lookup(thread.startedBy, thread.issue)
            : undefined

        const waiting = yield* transcripts.waitingNow
        const running = yield* transcripts.runningNow
        const backgrounded = yield* transcripts.backgroundedNow

        return isSettledBy({
          thread,
          waiting: [threadId, ...sideChats].some((id) => waiting.has(id)),
          running: [threadId, ...sideChats].some((id) => running.has(id)),
          backgrounded: [threadId, ...sideChats].some((id) => backgrounded.has(id)),
          pullRequests: opened.map(({ state }) => state),
          issueDoneAt: linked === undefined ? undefined : doneAt(linked),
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

          if (!thread) {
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
        removeSettled,
      })
    }),
  )
}
