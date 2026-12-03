import type { Issue, Thread, ThreadPullRequest } from "@glass/contracts"
import { Context, DateTime, Effect, Layer, Predicate, Schema, Stream } from "effect"
import { Issues } from "./Issues"
import { ThreadPullRequests } from "./ThreadPullRequests"
import { Threads } from "./Threads"
import { Transcripts, type WaitingByThread } from "./Transcripts"

const sameIds = Schema.toEquivalence(Schema.Array(Schema.String))

type DoneIssues = ReadonlyMap<string, ReadonlyMap<number, DateTime.Utc>>

interface World {
  readonly pullRequests: ReadonlyMap<string, ThreadPullRequest["state"]>
  readonly done: DoneIssues
  readonly running: ReadonlySet<string>
  readonly waiting: WaitingByThread
  readonly keptGoing: ReadonlyMap<string, DateTime.Utc>
  readonly settledByHand: ReadonlyMap<string, DateTime.Utc>
}

const doneIssues = (issues: ReadonlyArray<Issue>): DoneIssues => {
  const done = new Map<string, Map<number, DateTime.Utc>>()

  for (const { leadId, number, standing, changedAt } of issues)
    if (Predicate.isTagged(standing, "Done"))
      done.set(leadId, (done.get(leadId) ?? new Map()).set(number, changedAt))

  return done
}

const statesByThread = (listed: ReadonlyArray<ThreadPullRequest>) =>
  new Map(listed.map(({ threadId, state }) => [threadId, state] as const))

const finishedAt = ({ id, startedBy, issue }: Thread, { pullRequests, done }: World) => {
  const state = pullRequests.get(id)

  if (state !== undefined) return Predicate.isTagged(state, "Merged") ? state.mergedAt : undefined

  return startedBy === null || issue === null ? undefined : done.get(startedBy)?.get(issue)
}

const isSettled = (thread: Thread, world: World) => {
  if (thread.lead !== null || world.running.has(thread.id) || world.waiting.has(thread.id))
    return false

  const lastKeptGoing = world.keptGoing.get(thread.id)

  return [finishedAt(thread, world), world.settledByHand.get(thread.id)].some(
    (at) =>
      at !== undefined &&
      (lastKeptGoing === undefined || DateTime.isGreaterThan(at, lastKeptGoing)),
  )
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
            pullRequests.watch().pipe(Stream.map(statesByThread)),
            issues.watch().pipe(Stream.map(doneIssues)),
            transcripts.running,
            transcripts.waiting,
            threads.keptGoing,
            threads.settledByHand,
          ).pipe(
            Stream.map(([all, states, done, running, waiting, keptGoing, settledByHand]) => {
              const world = {
                pullRequests: states,
                done,
                running,
                waiting,
                keptGoing,
                settledByHand,
              }

              return all.filter((thread) => isSettled(thread, world)).map(({ id }) => id)
            }),
            Stream.changesWith(sameIds),
          ),
      })
    }),
  )
}
