import type { Issue, Thread, ThreadPullRequest } from "@glass/contracts"
import { Context, DateTime, Effect, Layer, Predicate, Schema, Stream } from "effect"
import { Issues } from "./Issues"
import { ThreadPullRequests } from "./ThreadPullRequests"
import { Threads } from "./Threads"
import { Transcripts, type WaitingByThread } from "./Transcripts"

const sameIds = Schema.toEquivalence(Schema.Array(Schema.String))

interface Quiet {
  readonly running: ReadonlySet<string>
  readonly waiting: WaitingByThread
  readonly keptGoing: ReadonlyMap<string, DateTime.Utc>
}

const quietSince = (threadId: string, at: DateTime.Utc, { running, waiting, keptGoing }: Quiet) => {
  if (running.has(threadId) || waiting.has(threadId)) return false

  const lastKeptGoing = keptGoing.get(threadId)

  return lastKeptGoing === undefined || DateTime.isGreaterThan(at, lastKeptGoing)
}

const mergedAndQuiet = (
  { threadId, state }: ThreadPullRequest,
  leads: ReadonlySet<string>,
  quiet: Quiet,
) =>
  !leads.has(threadId) &&
  Predicate.isTagged(state, "Merged") &&
  quietSince(threadId, state.mergedAt, quiet)

const issueDoneAndQuiet = (
  { id, startedBy, issue }: Thread,
  done: ReadonlyMap<string, DateTime.Utc>,
  quiet: Quiet,
) => {
  const doneAt = done.get(`${startedBy}/${issue}`)

  return doneAt !== undefined && quietSince(id, doneAt, quiet)
}

const doneIssues = (issues: ReadonlyArray<Issue>) =>
  new Map(
    issues.flatMap(({ leadId, number, standing, changedAt }) =>
      Predicate.isTagged(standing, "Done") ? [[`${leadId}/${number}`, changedAt] as const] : [],
    ),
  )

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
            pullRequests.watch(),
            transcripts.running,
            transcripts.waiting,
            threads.keptGoing,
            threads.watch().pipe(Stream.orDie),
            issues.watch(),
          ).pipe(
            Stream.map(([listed, running, waiting, keptGoing, all, filed]) => {
              const quiet = { running, waiting, keptGoing }
              const leads = new Set(all.flatMap(({ id, lead }) => (lead === null ? [] : [id])))
              const withPullRequest = new Set(listed.map(({ threadId }) => threadId))
              const done = doneIssues(filed)

              return [
                ...listed
                  .filter((pullRequest) => mergedAndQuiet(pullRequest, leads, quiet))
                  .map(({ threadId }) => threadId),
                ...all
                  .filter(
                    (thread) =>
                      !withPullRequest.has(thread.id) && issueDoneAndQuiet(thread, done, quiet),
                  )
                  .map(({ id }) => id),
              ]
            }),
            Stream.changesWith(sameIds),
          ),
      })
    }),
  )
}
