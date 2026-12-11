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
import { Threads } from "./Threads"
import { Transcripts, type WaitingByThread } from "./Transcripts"

const sameIds = Schema.toEquivalence(Schema.Array(Schema.String))

type DoneIssues = ReadonlyMap<string, ReadonlyMap<number, DateTime.Utc>>

interface World {
  readonly pullRequests: ReadonlyMap<string, ThreadPullRequest["state"]>
  readonly done: DoneIssues
  readonly running: ReadonlySet<string>
  readonly backgrounded: ReadonlySet<string>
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

const finishedOnItsOwnAt = ({ id, startedBy, issue }: Thread, { pullRequests, done }: World) => {
  const state = pullRequests.get(id)

  if (state !== undefined) return Predicate.isTagged(state, "Merged") ? state.mergedAt : undefined

  return startedBy === null || issue === null ? undefined : done.get(startedBy)?.get(issue)
}

const finishedAt = (thread: Thread, world: World) => {
  const onItsOwn = finishedOnItsOwnAt(thread, world)
  const byHand = world.settledByHand.get(thread.id)

  if (onItsOwn === undefined || byHand === undefined) return onItsOwn ?? byHand

  return DateTime.max(onItsOwn, byHand)
}

const isSettled = (thread: Thread, world: World) => {
  if (
    thread.lead !== null ||
    world.running.has(thread.id) ||
    world.backgrounded.has(thread.id) ||
    world.waiting.has(thread.id)
  )
    return false

  const at = finishedAt(thread, world)
  const lastKeptGoing = world.keptGoing.get(thread.id)

  return (
    at !== undefined && (lastKeptGoing === undefined || DateTime.isGreaterThan(at, lastKeptGoing))
  )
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
            ([all, states, done, running, backgrounded, waiting, keptGoing, settledByHand]) => {
              const world = {
                pullRequests: states,
                done,
                running,
                backgrounded,
                waiting,
                keptGoing,
                settledByHand,
              }

              return all.filter((thread) => isSettled(thread, world))
            },
          ),
        )

      const settledNow = settled().pipe(
        Stream.runHead,
        Effect.map(Option.getOrElse((): ReadonlyArray<Thread> => [])),
      )

      const settledById = (threadId: string) =>
        settledNow.pipe(Effect.map((all) => all.some(({ id }) => id === threadId)))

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
        const outcomes = yield* Effect.forEach(
          (yield* settledNow).filter(({ id }) => threadIds.includes(id)),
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
