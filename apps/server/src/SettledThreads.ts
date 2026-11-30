import type { ThreadPullRequest } from "@glass/contracts"
import { Context, DateTime, Effect, Layer, Predicate, Schema, Stream } from "effect"
import { ThreadPullRequests } from "./ThreadPullRequests"
import { Threads } from "./Threads"
import { Transcripts, type WaitingByThread } from "./Transcripts"

const sameIds = Schema.toEquivalence(Schema.Array(Schema.String))

const isSettled = (
  { threadId, state }: ThreadPullRequest,
  running: ReadonlySet<string>,
  waiting: WaitingByThread,
  keptGoing: ReadonlyMap<string, DateTime.Utc>,
  leads: ReadonlySet<string>,
) => {
  if (leads.has(threadId) || !Predicate.isTagged(state, "Merged")) return false

  if (running.has(threadId) || waiting.has(threadId)) return false

  const lastKeptGoing = keptGoing.get(threadId)

  return lastKeptGoing === undefined || DateTime.isGreaterThan(state.mergedAt, lastKeptGoing)
}

export class SettledThreads extends Context.Service<
  SettledThreads,
  {
    readonly watch: () => Stream.Stream<ReadonlyArray<string>>
  }
>()("@glass/server/SettledThreads") {
  static readonly layer = Layer.effect(
    SettledThreads,
    Effect.gen(function* () {
      const pullRequests = yield* ThreadPullRequests
      const threads = yield* Threads
      const transcripts = yield* Transcripts

      return SettledThreads.of({
        watch: () =>
          Stream.zipLatestAll(
            pullRequests.watch(),
            transcripts.running,
            transcripts.waiting,
            threads.keptGoing,
            threads.watch().pipe(
              Stream.map(
                (listed) => new Set(listed.flatMap(({ id, lead }) => (lead === null ? [] : [id]))),
              ),
              Stream.orDie,
            ),
          ).pipe(
            Stream.map(([listed, running, waiting, keptGoing, leads]) =>
              listed
                .filter((pullRequest) => isSettled(pullRequest, running, waiting, keptGoing, leads))
                .map(({ threadId }) => threadId),
            ),
            Stream.changesWith(sameIds),
          ),
      })
    }),
  )
}
