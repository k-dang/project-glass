import {
  type Decision,
  type DecisionQuestion,
  isStartedByLead,
  LeadQuestion,
  type PresentedPlan,
  type Thread,
  ThreadError,
  type ThreadNotFound,
} from "@glass/contracts"
import { DateTime, Effect, Equal, Schema, SubscriptionRef } from "effect"
import type { SqlClient } from "effect/sql"
import type { Stored } from "./storedOr"
import { type ThreadRow, threadWith } from "./threadRows"
import type { Held, SingleWriteLock } from "./writeLock"

export const NOT_UNDER_A_LEAD =
  "Only a Thread that a Lead started can present a plan, and you aren't one."

const encodeQuestion = Schema.encodeSync(Schema.fromJsonString(LeadQuestion))

export const questionColumn = (question: LeadQuestion | null) => ({
  question: question === null ? null : encodeQuestion(question),
})

const changedIn = (
  questions: ReadonlyArray<DecisionQuestion>,
  before: ReadonlyArray<DecisionQuestion>,
) =>
  questions.flatMap((question) =>
    before.some((earlier) => Equal.equals(earlier, question)) ? [] : [question.ask],
  )

export const leadQuestions = (services: {
  readonly sql: SqlClient.SqlClient
  readonly lock: SingleWriteLock<"ThreadRows">
  readonly rows: SubscriptionRef.SubscriptionRef<ReadonlyArray<ThreadRow>>
  readonly find: (threadId: string) => Effect.Effect<ThreadRow, ThreadNotFound>
  readonly findStartedBy: (
    lead: Thread,
    threadId: string,
    refusal: string,
  ) => Effect.Effect<ThreadRow, ThreadNotFound | ThreadError>
  readonly replace: (thread: Thread) => Effect.Effect<void, never, Held<"ThreadRows">>
  readonly stored: Stored<ThreadError>
}) => {
  const { sql, lock, rows, find, findStartedBy, replace, stored } = services

  const save = <A extends LeadQuestion | null>(
    id: string,
    found: Effect.Effect<ThreadRow, ThreadNotFound | ThreadError>,
    next: (thread: Thread) => Effect.Effect<A, ThreadError>,
  ) =>
    lock.step({
      check: found.pipe(
        Effect.flatMap(({ thread }) =>
          next(thread).pipe(Effect.map((question) => ({ thread, question }))),
        ),
      ),
      save: ({ question }) =>
        sql`UPDATE thread SET ${sql.update(questionColumn(question))} WHERE id = ${id}`.pipe(
          stored("save a Lead's question"),
        ),
      apply: ({ thread, question }) =>
        replace(threadWith(thread, { question })).pipe(Effect.as(question)),
    })

  const ask = Effect.fn("Threads.ask")((lead: Thread, id: string, decision: Decision | null) =>
    save(
      id,
      id === lead.id
        ? find(id)
        : findStartedBy(
            lead,
            id,
            "You didn't start that Thread, so you can't ask the user about it. Leave threadId out to ask about no Thread.",
          ),
      () =>
        decision === null
          ? Effect.succeed(null)
          : Effect.map(DateTime.now, (askedAt) => ({ decision, askedAt })),
    ).pipe(Effect.asVoid),
  )

  const presentPlan = Effect.fn("Threads.presentPlan")(
    (id: string, { doc, plan }: { readonly doc: string; readonly plan: Decision }) =>
      save(
        id,
        find(id),
        Effect.fnUntraced(function* (thread) {
          const all = (yield* SubscriptionRef.get(rows)).map((row) => row.thread)

          if (!isStartedByLead(thread, all))
            return yield* new ThreadError({ message: NOT_UNDER_A_LEAD })

          const earlier = thread.question

          if (earlier !== null && earlier.planDoc === undefined)
            return yield* new ThreadError({
              message:
                "Your Lead already asks the user something else about this Thread, so you can't ask about this plan too. Tell the Lead in your reply.",
            })

          return {
            planDoc: doc,
            decision: plan,
            askedAt: yield* DateTime.now,
            ...(earlier !== null && {
              changed: changedIn(plan.questions, earlier.decision.questions),
            }),
          }
        }),
      ).pipe(Effect.map((asked): PresentedPlan => ({ threadId: id, asked }))),
  )

  const withdraw = Effect.fn("Threads.withdrawQuestion")((id: string, asked: LeadQuestion) =>
    save(id, find(id), ({ question }) =>
      Effect.succeed(
        question !== null && !DateTime.Equivalence(question.askedAt, asked.askedAt)
          ? question
          : null,
      ),
    ).pipe(Effect.map((question) => question === null)),
  )

  return { ask, presentPlan, withdraw }
}
