import type { Issue, Thread, ThreadPullRequest } from "@glass/contracts"
import { Context, DateTime, Effect, Layer, Predicate, Schema, Stream } from "effect"
import { Issues } from "./Issues"
import { ThreadPullRequests } from "./ThreadPullRequests"
import { Threads } from "./Threads"
import { Transcripts } from "./Transcripts"

const sameIds = Schema.toEquivalence(Schema.Array(Schema.String))

const issueKey = (leadId: string | null, number: number | null) => `${leadId}/${number}`

const doneIssues = (issues: ReadonlyArray<Issue>): ReadonlyMap<string, DateTime.Utc> =>
  new Map(
    issues.flatMap(({ leadId, number, standing, changedAt }) =>
      Predicate.isTagged(standing, "Done") ? [[issueKey(leadId, number), changedAt] as const] : [],
    ),
  )

const byThread = (listed: ReadonlyArray<ThreadPullRequest>) =>
  new Map(listed.map((pullRequest) => [pullRequest.threadId, pullRequest.state] as const))

const settledAt = (
  { lead, startedBy, issue, id }: Thread,
  pullRequests: ReturnType<typeof byThread>,
  done: ReadonlyMap<string, DateTime.Utc>,
) => {
  if (lead !== null) return undefined

  const state = pullRequests.get(id)

  if (state === undefined) return done.get(issueKey(startedBy, issue))

  return Predicate.isTagged(state, "Merged") ? state.mergedAt : undefined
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
      const issues = yield* Issues

      return SettledThreads.of({
        watch: () =>
          Stream.zipLatestAll(
            threads.watch().pipe(Stream.orDie),
            pullRequests.watch().pipe(Stream.map(byThread)),
            issues.watch().pipe(Stream.map(doneIssues)),
            transcripts.running,
            transcripts.waiting,
            threads.keptGoing,
          ).pipe(
            Stream.map(([all, merged, done, running, waiting, keptGoing]) =>
              all.flatMap((thread) => {
                const at = settledAt(thread, merged, done)

                if (at === undefined || running.has(thread.id) || waiting.has(thread.id)) return []

                const lastKeptGoing = keptGoing.get(thread.id)

                return lastKeptGoing === undefined || DateTime.isGreaterThan(at, lastKeptGoing)
                  ? [thread.id]
                  : []
              }),
            ),
            Stream.changesWith(sameIds),
          ),
      })
    }),
  )
}
