import {
  agentReviewEventKinds,
  AgentReviewSubject,
  type AgentReviewFailure,
  type AgentReviewState,
  PullRequestRef,
  Thread,
  ThreadError,
  threadEventKinds,
  ThreadSubject,
  type TurnEnd,
  type TurnEnding,
} from "@glass/contracts"
import { Context, DateTime, Effect, Layer, Match, Option, Schema, Stream } from "effect"
import { SqlClient } from "effect/sql"
import { AgentReviews } from "./AgentReviews"
import { storedOr } from "./storedOr"
import { Subscriptions } from "./Subscriptions"
import { ThreadPullRequests } from "./ThreadPullRequests"
import { ThreadStandings } from "./ThreadStandings"
import { Threads } from "./Threads"
import { Transcripts } from "./Transcripts"

const StartedState = Schema.Literals([
  "running",
  "waiting",
  "finished",
  "failed",
  "cancelled",
]).annotate({
  description:
    "running: still working. waiting: waits for the user to answer a Question or Permission request. finished: done, or a Thread's Turn stopped by the user. failed: ended in an error, or Glass quit while it worked. cancelled: an Agent review cancelled before it finished.",
})

type StartedState = typeof StartedState.Type

const startedFields = {
  state: StartedState,
  askedWith: Schema.NullOr(Schema.String).annotate({
    description: "The user's message that asked for it, when known.",
  }),
  startedAt: Schema.DateTimeUtcFromString,
}

const StartedThread = Schema.TaggedStruct("Thread", {
  thread: Thread,
  pullRequests: Schema.Array(
    Schema.Struct({
      pullRequest: PullRequestRef,
      state: Schema.Literals(["Open", "Merged", "Closed"]),
    }),
  ).annotate({ description: "The PRs of the Thread's branches, and whether each has ended." }),
  settled: Schema.Boolean.annotate({
    description: "Whether the Thread is Settled: its work is finished and Glass lists it apart.",
  }),
  ...startedFields,
})

const StartedAgentReview = Schema.TaggedStruct("AgentReview", {
  pullRequest: PullRequestRef,
  ...startedFields,
})

export const StartedItem = Schema.Union([StartedThread, StartedAgentReview])

const ThreadRow = Schema.Struct({
  thread_id: Schema.String,
  asked_with: Schema.NullOr(Schema.String),
  started_at: Schema.DateTimeUtcFromString,
})

type ThreadRow = typeof ThreadRow.Type

const ReviewRow = Schema.Struct({
  owner: Schema.String,
  repo: Schema.String,
  number: Schema.Int,
  asked_with: Schema.NullOr(Schema.String),
  started_at: Schema.DateTimeUtcFromString,
})

type ReviewRow = typeof ReviewRow.Type

const decodeThreadRows = Schema.decodeUnknownEffect(Schema.Array(ThreadRow))

const decodeReviewRows = Schema.decodeUnknownEffect(Schema.Array(ReviewRow))

const decodeStartedAt = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ startedAt: Schema.NullOr(Schema.DateTimeUtcFromString) })),
)

const pullRequestOf = ({ owner, repo, number }: ReviewRow) =>
  new PullRequestRef({ owner, repo, number })

export interface Starter {
  readonly startedBy: string
  readonly sessionId: string
}

const stored = storedOr(
  () =>
    new ThreadError({ message: "Couldn't read or save what the Global chat or a Thread started." }),
)

const endingState = (ending: TurnEnding): StartedState =>
  Match.value(ending).pipe(
    Match.tagsExhaustive({
      Done: () => "finished" as const,
      Stopped: () => "finished" as const,
      Failed: () => "failed" as const,
      CutOff: () => "failed" as const,
      Interrupted: () => "failed" as const,
    }),
  )

const threadState = (ended: TurnEnd | undefined, waiting: boolean): StartedState => {
  if (waiting) return "waiting"

  return ended === undefined ? "running" : endingState(ended.ending)
}

const leadThreadKinds = threadEventKinds.filter((kind) => kind !== "ThreadWaiting")

const reviewStates: Record<AgentReviewState["job"]["status"], StartedState> = {
  idle: "failed",
  waiting: "running",
  reviewing: "running",
  finished: "finished",
  failed: "failed",
  cancelled: "cancelled",
  interrupted: "failed",
}

export class StartedWork extends Context.Service<
  StartedWork,
  {
    readonly linkThread: (
      starter: Starter,
      threadId: string,
      actedAt: DateTime.Utc,
    ) => Effect.Effect<void, ThreadError>
    readonly startedAgentReview: (
      starter: Starter,
      pullRequest: PullRequestRef,
      actedAt: DateTime.Utc,
    ) => Effect.Effect<void, ThreadError>
    readonly list: (
      startedBy: string,
    ) => Effect.Effect<ReadonlyArray<typeof StartedItem.Type>, ThreadError | AgentReviewFailure>
    readonly agentReviewStartedAt: (
      pullRequest: PullRequestRef,
    ) => Effect.Effect<DateTime.Utc | null, ThreadError>
  }
>()("@glass/server/StartedWork") {
  static readonly layer = Layer.effect(
    StartedWork,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const threads = yield* Threads
      const agentReviews = yield* AgentReviews
      const transcripts = yield* Transcripts
      const subscriptions = yield* Subscriptions
      const threadPullRequests = yield* ThreadPullRequests
      const standings = yield* ThreadStandings

      const rowsOf = (startedBy: string) =>
        Effect.all(
          {
            threadRows: sql`
              SELECT thread_id, asked_with, started_at FROM started_thread
              WHERE started_by = ${startedBy}
            `.pipe(Effect.flatMap(decodeThreadRows)),
            reviewRows: sql`
              SELECT owner, repo, number, asked_with, started_at FROM started_agent_review
              WHERE started_by = ${startedBy}
            `.pipe(Effect.flatMap(decodeReviewRows)),
          },
          { concurrency: "unbounded" },
        ).pipe(stored("read started work"))

      const threadKindsFor = (startedBy: string) =>
        threads
          .findLead(startedBy)
          .pipe(
            Effect.match({ onFailure: () => threadEventKinds, onSuccess: () => leadThreadKinds }),
          )

      const reviewNow = (row: ReviewRow) =>
        agentReviews.watch(pullRequestOf(row)).pipe(Stream.runHead, Effect.map(Option.getOrThrow))

      return StartedWork.of({
        linkThread: ({ startedBy, sessionId }, threadId, actedAt) =>
          Effect.gen(function* () {
            if ((yield* threads.startedBy(startedBy)) === threadId) return

            const askedWith = yield* transcripts.runningMessage(sessionId)
            const startedAt = DateTime.formatIso(actedAt)

            yield* sql`
              INSERT INTO started_thread (started_by, thread_id, asked_with, started_at)
              VALUES (${startedBy}, ${threadId}, ${askedWith}, ${startedAt})
              ON CONFLICT DO NOTHING
            `.pipe(stored("save a started Thread"))
            yield* subscriptions.follow(startedBy, {
              subject: ThreadSubject.make({ threadId }),
              kinds: yield* threadKindsFor(startedBy),
              note: askedWith ?? "",
              since: actedAt,
              untilReply: yield* threads
                .findLead(threadId)
                .pipe(Effect.match({ onFailure: () => false, onSuccess: () => true })),
            })
          }),
        startedAgentReview: ({ startedBy, sessionId }, pullRequest, actedAt) =>
          Effect.gen(function* () {
            const askedWith = yield* transcripts.runningMessage(sessionId)
            const startedAt = DateTime.formatIso(actedAt)
            const { owner, repo, number } = pullRequest

            yield* sql`
              INSERT INTO started_agent_review
                (started_by, owner, repo, number, asked_with, started_at)
              VALUES (${startedBy}, ${owner}, ${repo}, ${number}, ${askedWith}, ${startedAt})
              ON CONFLICT DO UPDATE
                SET asked_with = excluded.asked_with, started_at = excluded.started_at
            `.pipe(stored("save a started Agent review"))
            yield* subscriptions.follow(startedBy, {
              subject: AgentReviewSubject.make({ pullRequest }),
              kinds: agentReviewEventKinds,
              note: askedWith ?? "",
              since: actedAt,
            })
          }),
        list: (startedBy) =>
          Effect.gen(function* () {
            const { threadRows, reviewRows } = yield* rowsOf(startedBy)

            const [listed, ends, waiting, pullRequests, settledIds] = yield* Effect.all(
              [
                threads.watch().pipe(Stream.runHead, Effect.map(Option.getOrThrow)),
                transcripts.lastEnds(threadRows.map(({ thread_id }) => thread_id)),
                transcripts.waitingNow,
                threadPullRequests.watch().pipe(Stream.runHead, Effect.map(Option.getOrThrow)),
                Effect.filter(
                  threadRows.map(({ thread_id }) => thread_id),
                  standings.isSettled,
                  { concurrency: "unbounded" },
                ),
              ],
              { concurrency: "unbounded" },
            )

            const byId = new Map(listed.map((thread) => [thread.id, thread]))

            const threadItems = threadRows.flatMap((row) => {
              const thread = byId.get(row.thread_id)

              return thread === undefined
                ? []
                : [
                    StartedThread.make({
                      thread,
                      pullRequests: pullRequests.flatMap(({ threadId, ref, state }) =>
                        threadId === thread.id ? [{ pullRequest: ref, state: state._tag }] : [],
                      ),
                      settled: settledIds.includes(thread.id),
                      state: threadState(ends.get(thread.id), waiting.has(thread.id)),
                      askedWith: row.asked_with,
                      startedAt: row.started_at,
                    }),
                  ]
            })

            const reviews = yield* Effect.forEach(
              reviewRows,
              (row) =>
                reviewNow(row).pipe(
                  Effect.map((state) =>
                    StartedAgentReview.make({
                      pullRequest: pullRequestOf(row),
                      state: reviewStates[state.job.status],
                      askedWith: row.asked_with,
                      startedAt: row.started_at,
                    }),
                  ),
                ),
              { concurrency: "unbounded" },
            )

            return [...threadItems, ...reviews].toSorted((a, b) =>
              DateTime.Order(a.startedAt, b.startedAt),
            )
          }),
        agentReviewStartedAt: ({ owner, repo, number }) =>
          sql`
            SELECT MAX(started_at) AS startedAt FROM started_agent_review
            WHERE owner = ${owner} AND repo = ${repo} AND number = ${number}
          `.pipe(
            Effect.flatMap(decodeStartedAt),
            Effect.map(([found]) => found?.startedAt ?? null),
            stored("read when an Agent review started"),
          ),
      })
    }),
  )
}
