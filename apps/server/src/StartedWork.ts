import {
  type AgentReviewFailure,
  type AgentReviewState,
  type EventKind,
  PullRequestRef,
  ThreadError,
  threadEventKinds,
  ThreadSubject,
  type TurnEnd,
  type TurnEnding,
} from "@glass/contracts"
import { Context, DateTime, Effect, Layer, Match, Option, Order, Schema, Stream } from "effect"
import { SqlClient } from "effect/sql"
import { AgentReviews } from "./AgentReviews"
import { storedOr } from "./storedOr"
import { Subscriptions } from "./Subscriptions"
import { ThreadPullRequests } from "./ThreadPullRequests"
import { ThreadStandings } from "./ThreadStandings"
import { Threads } from "./Threads"
import { ToldThread } from "./toldThread"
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
  thread: ToldThread,
  pullRequests: Schema.Array(
    Schema.Struct({
      pullRequest: PullRequestRef,
      state: Schema.Literals(["Open", "Merged", "Closed"]),
    }),
  ).annotate({ description: "The PRs of the Thread's branches, and whether each has ended." }),
  ...startedFields,
})

const StartedAgentReview = Schema.TaggedStruct("AgentReview", {
  pullRequest: PullRequestRef,
  ...startedFields,
})

export const StartedItem = Schema.Union([StartedThread, StartedAgentReview])

export const SETTLED_PAGE_SIZE = 20

export const StartedList = Schema.Struct({
  items: Schema.Array(StartedItem),
  moreSettled: Schema.Int.annotate({
    description: "How many Settled Threads and ended Agent reviews remain to be listed.",
  }),
})

interface StartedPage {
  readonly settled?: boolean
  readonly before?: DateTime.Utc
}

interface Started {
  readonly startedAt: DateTime.Utc
  readonly settled: boolean
}

const oldestFirst = Order.mapInput(DateTime.Order, ({ startedAt }: Started) => startedAt)

const pageOf = <A extends Started>(
  started: ReadonlyArray<A>,
  { settled = false, before }: StartedPage,
) => {
  const sorted = started.toSorted(oldestFirst)
  const ended = sorted.filter((item) => item.settled)

  if (!settled && before === undefined)
    return { shown: sorted.filter((item) => !item.settled), moreSettled: ended.length }

  const left = ended
    .filter(({ startedAt }) => before === undefined || DateTime.isLessThan(startedAt, before))
    .toReversed()

  const last = left[SETTLED_PAGE_SIZE - 1]

  const shown =
    last === undefined
      ? left
      : left.filter(({ startedAt }) => DateTime.isGreaterThanOrEqualTo(startedAt, last.startedAt))

  return { shown, moreSettled: left.length - shown.length }
}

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

const pullRequestOf = ({ owner, repo, number }: ReviewRow) =>
  new PullRequestRef({ owner, repo, number })

export interface Starter {
  readonly startedBy: string
  readonly sessionId: string
  readonly canHearBack: boolean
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

export const leadThreadKinds = threadEventKinds.filter((kind) => kind !== "ThreadWaiting")

const untilDoneKinds = [
  "ThreadFinished",
  "ThreadFailed",
  "ThreadAsked",
  "ThreadWaiting",
] as const satisfies ReadonlyArray<EventKind>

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
      tellMeWhenDone: boolean,
    ) => Effect.Effect<void, ThreadError>
    readonly startedAgentReview: (
      starter: Starter,
      pullRequest: PullRequestRef,
      actedAt: DateTime.Utc,
    ) => Effect.Effect<void, ThreadError>
    readonly list: (
      startedBy: string,
      asked: StartedPage,
    ) => Effect.Effect<typeof StartedList.Type, ThreadError | AgentReviewFailure>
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

      const isLead = (threadId: string) => threads.findLead(threadId).pipe(Effect.isSuccess)

      const reviewNow = (row: ReviewRow) =>
        agentReviews.watch(pullRequestOf(row)).pipe(Stream.runHead, Effect.map(Option.getOrThrow))

      return StartedWork.of({
        linkThread: ({ startedBy, sessionId, canHearBack }, threadId, actedAt, tellMeWhenDone) =>
          Effect.gen(function* () {
            if ((yield* threads.startedBy(startedBy)) === threadId) return

            const askedWith = yield* transcripts.runningMessage(sessionId)
            const startedAt = DateTime.formatIso(actedAt)

            yield* sql`
              INSERT INTO started_thread (started_by, thread_id, asked_with, started_at)
              VALUES (${startedBy}, ${threadId}, ${askedWith}, ${startedAt})
              ON CONFLICT DO NOTHING
            `.pipe(stored("save a started Thread"))

            if (!canHearBack) return

            const byLead = yield* isLead(startedBy)

            if (!byLead && !tellMeWhenDone) return

            const following = byLead
              ? { kinds: leadThreadKinds, untilReply: yield* isLead(threadId) }
              : { kinds: untilDoneKinds, untilReply: true }

            yield* subscriptions.follow(startedBy, {
              subject: ThreadSubject.make({ threadId }),
              note: askedWith ?? "",
              since: actedAt,
              ...following,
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
          }),
        list: (startedBy, asked) =>
          Effect.gen(function* () {
            const { threadRows, reviewRows } = yield* rowsOf(startedBy)

            const listed = yield* threads
              .watch()
              .pipe(Stream.runHead, Effect.map(Option.getOrThrow))

            const byId = new Map(listed.map((thread) => [thread.id, thread]))

            const startedThreads = yield* Effect.forEach(
              threadRows.flatMap(({ thread_id, asked_with, started_at }) => {
                const thread = byId.get(thread_id)

                return thread === undefined
                  ? []
                  : [{ thread, askedWith: asked_with, startedAt: started_at }]
              }),
              (started) =>
                standings
                  .isSettled(started.thread.id)
                  .pipe(Effect.map((settled) => ({ ...started, settled }))),
              { concurrency: "unbounded" },
            )

            const startedReviews = yield* Effect.forEach(
              reviewRows,
              (row) =>
                reviewNow(row).pipe(
                  Effect.map(({ job }) => {
                    const review = StartedAgentReview.make({
                      pullRequest: pullRequestOf(row),
                      state: reviewStates[job.status],
                      askedWith: row.asked_with,
                      startedAt: row.started_at,
                    })

                    return {
                      review,
                      startedAt: review.startedAt,
                      settled: review.state !== "running",
                    }
                  }),
                ),
              { concurrency: "unbounded" },
            )

            const { shown, moreSettled } = pageOf([...startedThreads, ...startedReviews], asked)

            const [ends, waiting, pullRequests] = yield* Effect.all(
              [
                transcripts.lastEnds(
                  shown.flatMap((started) => ("thread" in started ? [started.thread.id] : [])),
                ),
                transcripts.waitingNow,
                threadPullRequests.watch().pipe(Stream.runHead, Effect.map(Option.getOrThrow)),
              ],
              { concurrency: "unbounded" },
            )

            const items = shown.map((started) => {
              if ("review" in started) return started.review

              const { thread, askedWith, startedAt } = started

              return StartedThread.make({
                thread,
                pullRequests: pullRequests.flatMap(({ threadId, ref, state }) =>
                  threadId === thread.id ? [{ pullRequest: ref, state: state._tag }] : [],
                ),
                state: threadState(ends.get(thread.id), waiting.has(thread.id)),
                askedWith,
                startedAt,
              })
            })

            return { items, moreSettled }
          }),
      })
    }),
  )
}
