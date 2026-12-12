import {
  type Issue,
  KeptThread,
  type Thread,
  type ThreadPullRequest,
  ThreadsRemoved,
} from "@glass/contracts"
import { Context, DateTime, Effect, Layer, Option, Predicate, Schema, Stream } from "effect"
import { Issues } from "./Issues"
import { ThreadPullRequests } from "./ThreadPullRequests"
import { type SettlementHistory, Threads } from "./Threads"
import { Transcripts, type WaitingByThread } from "./Transcripts"

const sameIds = Schema.toEquivalence(Schema.Array(Schema.String))

type DoneIssues = ReadonlyMap<string, ReadonlyMap<number, DateTime.Utc>>

interface SettlementFacts extends SettlementHistory {
  readonly pullRequest: ThreadPullRequest["state"] | undefined
  readonly issueDoneAt: DateTime.Utc | undefined
}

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

const statesByThread = (listed: ReadonlyArray<ThreadPullRequest>) =>
  new Map(listed.map(({ threadId, state }) => [threadId, state] as const))

const finishedOnItsOwnAt = ({ pullRequest, issueDoneAt }: SettlementFacts) => {
  if (pullRequest === undefined) return issueDoneAt

  return Predicate.isTagged(pullRequest, "Merged") ? pullRequest.mergedAt : undefined
}

const finishedAt = (facts: SettlementFacts) => {
  const onItsOwn = finishedOnItsOwnAt(facts)
  const byHand = facts.settledByHand

  if (onItsOwn === undefined || byHand === undefined) return onItsOwn ?? byHand

  return DateTime.max(onItsOwn, byHand)
}

const isSettled = (
  facts: SettlementFacts,
  running: ReadonlySet<string>,
  backgrounded: ReadonlySet<string>,
  waiting: WaitingByThread,
) => {
  const {
    thread: { id, lead },
    keptGoing,
  } = facts

  if (lead !== null || running.has(id) || backgrounded.has(id) || waiting.has(id)) return false

  const at = finishedAt(facts)

  return at !== undefined && (keptGoing === undefined || DateTime.isGreaterThan(at, keptGoing))
}

export class SettledThreads extends Context.Service<
  SettledThreads,
  {
    readonly watch: () => Stream.Stream<ReadonlyArray<string>>
    readonly isSettled: (threadId: string) => Effect.Effect<boolean>
    readonly removeAll: (
      threadIds: ReadonlyArray<string>,
      force: boolean,
    ) => Effect.Effect<ThreadsRemoved>
  }
>()("@glass/server/SettledThreads") {
  static readonly layer = Layer.effect(
    SettledThreads,
    Effect.gen(function* () {
      const pullRequests = yield* ThreadPullRequests
      const threads = yield* Threads
      const transcripts = yield* Transcripts
      const issues = yield* Issues

      const settled = () =>
        Stream.zipLatestAll(
          threads.watch().pipe(Stream.orDie),
          pullRequests.watch().pipe(Stream.map(statesByThread)),
          issues.watch().pipe(Stream.map(doneIssues)),
          transcripts.running,
          transcripts.backgrounded,
          transcripts.waiting,
          threads.keptGoing,
          threads.settledByHand,
        ).pipe(
          Stream.map(
            ([all, states, done, running, backgrounded, waiting, keptGoing, settledByHand]) =>
              all.filter((thread) => {
                const { id, startedBy, issue } = thread

                return isSettled(
                  {
                    thread,
                    pullRequest: states.get(id),
                    issueDoneAt:
                      startedBy === null || issue === null
                        ? undefined
                        : done.get(startedBy)?.get(issue),
                    keptGoing: keptGoing.get(id),
                    settledByHand: settledByHand.get(id),
                  },
                  running,
                  backgrounded,
                  waiting,
                )
              }),
          ),
        )

      const settledNow = settled().pipe(
        Stream.runHead,
        Effect.map(Option.getOrElse((): ReadonlyArray<Thread> => [])),
      )

      const settledById = Effect.fnUntraced(function* (threadId: string) {
        const history = yield* threads.settlementHistory(threadId)

        if (history === undefined) return false

        const { startedBy, issue } = history.thread
        const pullRequest = yield* pullRequests.forThread(threadId)

        const linked =
          pullRequest === undefined && startedBy !== null && issue !== null
            ? yield* issues.lookup(startedBy, issue)
            : undefined

        return isSettled(
          {
            ...history,
            pullRequest: pullRequest?.state,
            issueDoneAt: linked === undefined ? undefined : doneAt(linked),
          },
          yield* transcripts.runningNow,
          yield* transcripts.backgroundedNow,
          yield* transcripts.waitingNow,
        )
      })

      const removeOne = (thread: Thread, force: boolean) =>
        threads.removeIf(thread.id, settledById(thread.id), force).pipe(
          Effect.map((outcome) => {
            if (outcome === "removed") return thread.id

            if (outcome === "unwanted") return null

            return new KeptThread({ thread, reason: outcome })
          }),
          Effect.catchCause((cause) =>
            Effect.logWarning("Couldn't remove a Settled Thread", cause).pipe(Effect.as(null)),
          ),
        )

      const removeAll = Effect.fn("SettledThreads.removeAll")(function* (
        threadIds: ReadonlyArray<string>,
        force: boolean,
      ) {
        const requested = new Set(threadIds)

        const outcomes = yield* Effect.forEach(
          (yield* settledNow).filter(({ id }) => requested.has(id)),
          (thread) => removeOne(thread, force),
        )

        return new ThreadsRemoved({
          removed: outcomes.filter(Predicate.isString),
          kept: outcomes.filter((outcome) => outcome instanceof KeptThread),
        })
      })

      return SettledThreads.of({
        watch: () =>
          settled().pipe(
            Stream.map((all) => all.map(({ id }) => id)),
            Stream.changesWith(sameIds),
          ),
        isSettled: settledById,
        removeAll,
      })
    }),
  )
}
