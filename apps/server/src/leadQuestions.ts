import {
  type Decision,
  type DecisionQuestion,
  isStartedByLead,
  LeadQuestion,
  type PresentedPlan,
  ThreadError,
} from "@glass/contracts"
import { DateTime, Effect, Equal, Schema, SubscriptionRef } from "effect"
import type { SqlClient } from "effect/sql"
import type { Stored } from "./storedOr"
import { type ThreadRow, threadWith } from "./threadRows"
import type { SingleWriteLock } from "./writeLock"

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
  readonly stored: Stored<ThreadError>
}) => {
  const { sql, lock, rows, stored } = services

  const threads = SubscriptionRef.get(rows).pipe(
    Effect.map((current) => current.map(({ thread }) => thread)),
  )

  const save = <A extends LeadQuestion | null>(id: string, check: Effect.Effect<A, ThreadError>) =>
    lock.step({
      check,
      save: (question) =>
        sql`UPDATE thread SET ${sql.update(questionColumn(question))} WHERE id = ${id}`.pipe(
          stored("save a Lead's question"),
        ),
      apply: (question) =>
        lock.held.pipe(
          Effect.andThen(
            SubscriptionRef.update(rows, (current) =>
              current.map((row) =>
                row.thread.id === id
                  ? { ...row, thread: threadWith(row.thread, { question }) }
                  : row,
              ),
            ),
          ),
          Effect.as(question),
        ),
    })

  const ask = Effect.fn("Threads.ask")((leadId: string, id: string, decision: Decision | null) =>
    save(
      id,
      Effect.gen(function* () {
        const found = (yield* threads).find((thread) => thread.id === id)

        if (found === undefined || (id !== leadId && found.startedBy !== leadId))
          return yield* new ThreadError({
            message: `You have no Thread "${id}". A Lead reaches only the Threads it started itself.`,
          })

        return decision === null ? null : { decision, askedAt: yield* DateTime.now }
      }),
    ).pipe(Effect.asVoid),
  )

  const presentPlan = Effect.fn("Threads.presentPlan")(
    (id: string, { doc, plan }: { readonly doc: string; readonly plan: Decision }) =>
      save(
        id,
        Effect.gen(function* () {
          const current = yield* threads
          const found = current.find((thread) => thread.id === id)

          if (found === undefined || !isStartedByLead(found, current))
            return yield* new ThreadError({ message: NOT_UNDER_A_LEAD })

          const earlier = found.question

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
    save(
      id,
      threads.pipe(
        Effect.map((current) => {
          const question = current.find((thread) => thread.id === id)?.question ?? null

          return question !== null && !DateTime.Equivalence(question.askedAt, asked.askedAt)
            ? question
            : null
        }),
      ),
    ).pipe(Effect.map((question) => question === null)),
  )

  return { ask, presentPlan, withdraw }
}
