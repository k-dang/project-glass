import {
  awaitedBy,
  type Decision,
  type DecisionQuestion,
  isClosed,
  LeadThread,
  LeadThreadClosed,
  LeadThreadNeedsYou,
  LeadThreadOpen,
  LeadThreadStanding,
  type LeadSaidStanding,
  type PresentedPlan,
  readyAt,
  ThreadError,
  type ThreadPullRequest,
} from "@glass/contracts"
import {
  Context,
  DateTime,
  Effect,
  Equal,
  Layer,
  Predicate,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect"
import { SqlClient, type Statement } from "effect/sql"
import { NewId } from "./NewId"
import { storedOr } from "./storedOr"
import { WriteLock } from "./writeLock"

const StoredLeadThread = Schema.Struct({
  ...LeadThread.fields,
  unstarted: Schema.fromJsonString(LeadThread.fields.unstarted),
  standing: Schema.fromJsonString(LeadThreadStanding),
})

const decodeStored = Schema.decodeUnknownEffect(Schema.Array(StoredLeadThread))

const encodeStored = Schema.encodeSync(StoredLeadThread)

const leadThreadWith = (one: LeadThread, change: Partial<typeof LeadThread.Type>) =>
  // oxlint-disable-next-line typescript/no-misused-spread -- The fields go straight back into LeadThread.
  new LeadThread({ ...one, ...change })

const leadThreadsLock = WriteLock.single("LeadThreads.write")

const underLock = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.andThen(leadThreadsLock.held, effect)

const stored = storedOr(
  () => new ThreadError({ message: "Couldn't save what a Lead's Thread is for. Try again." }),
)

export const freedBy = (
  all: ReadonlyArray<LeadThread>,
  threadId: string,
): ReadonlyArray<{ readonly id: string; readonly name: string }> =>
  all.some((one) => one.id === threadId && !isClosed(one))
    ? []
    : all.flatMap(({ id, unstarted, standing }) =>
        unstarted?.waitsFor === threadId && Predicate.isTagged(standing, "Open")
          ? [{ id, name: unstarted.name }]
          : [],
      )

const changedIn = (
  questions: ReadonlyArray<DecisionQuestion>,
  before: ReadonlyArray<DecisionQuestion>,
) =>
  questions.flatMap((question) =>
    before.some((earlier) => Equal.equals(earlier, question)) ? [] : [question.ask],
  )

type UnstartedThread = LeadThread & {
  readonly unstarted: NonNullable<LeadThread["unstarted"]>
}

const isUnstarted = (one: LeadThread): one is UnstartedThread => one.unstarted !== null

export interface SavedForLater {
  readonly id: string | null
  readonly name: string
  readonly task: string
  readonly waitsFor: string | null
}

export class LeadThreads extends Context.Service<
  LeadThreads,
  {
    readonly watch: () => Stream.Stream<ReadonlyArray<LeadThread>>
    readonly lookup: (id: string) => Effect.Effect<LeadThread | undefined>
    readonly findUnstarted: (
      leadId: string,
      id: string,
    ) => Effect.Effect<UnstartedThread, ThreadError>
    readonly save: (leadId: string, later: SavedForLater) => Effect.Effect<LeadThread, ThreadError>
    readonly starting: <A, E>(
      leadId: string,
      thread: { readonly id: string; readonly saved: boolean },
      insert: (saveRow: Statement.Statement<unknown>) => Effect.Effect<A, E>,
    ) => Effect.Effect<A, E | ThreadError>
    readonly stand: (
      leadId: string,
      id: string,
      standing: LeadSaidStanding,
    ) => Effect.Effect<LeadThread, ThreadError>
    readonly askedForWork: (id: string) => Effect.Effect<void, ThreadError>
    readonly present: (
      id: string,
      plan: { readonly doc: string; readonly plan: Decision },
    ) => Effect.Effect<PresentedPlan, ThreadError>
    readonly answered: (
      id: string,
      askedAt: DateTime.Utc,
    ) => Effect.Effect<{ readonly approvedPlan: boolean }, ThreadError>
    readonly followPullRequests: (
      found: ReadonlyArray<ThreadPullRequest>,
    ) => Effect.Effect<void, ThreadError>
    readonly removeOf: (
      threadId: string,
      remove: (deleteRows: Statement.Statement<unknown>) => Effect.Effect<void, ThreadError>,
    ) => Effect.Effect<void, ThreadError>
  }
>()("@glass/server/LeadThreads") {
  static readonly layer = Layer.effect(
    LeadThreads,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const newId = yield* NewId

      const rows = yield* sql`
        SELECT id, lead_id AS leadId, unstarted, standing, changed_at AS changedAt
        FROM lead_thread
      `.pipe(
        Effect.flatMap(decodeStored),
        Effect.map((found) => found.map((row) => new LeadThread(row))),
        Effect.orDie,
      )

      const all = yield* SubscriptionRef.make<ReadonlyArray<LeadThread>>(rows)

      const lookup = (id: string) =>
        SubscriptionRef.get(all).pipe(Effect.map((current) => current.find((one) => one.id === id)))

      const find = Effect.fnUntraced(function* (leadId: string, id: string) {
        const found = yield* lookup(id)

        if (found?.leadId !== leadId)
          return yield* new ThreadError({
            message: `You have no Thread "${id}". A Lead reaches only the Threads it saved or started itself.`,
          })

        return found
      })

      const findUnstarted = Effect.fnUntraced(function* (leadId: string, id: string) {
        const found = yield* find(leadId, id)

        if (!isUnstarted(found))
          return yield* new ThreadError({
            message: `Thread "${id}" has already started. Send it a message instead.`,
          })

        return found
      })

      const checkWait = Effect.fnUntraced(function* (
        leadId: string,
        id: string | null,
        waitsFor: string,
      ) {
        const awaited = yield* find(leadId, waitsFor)

        if (isClosed(awaited))
          yield* new ThreadError({
            message: `Thread "${waitsFor}" is already finished, so there is nothing to wait for. Start the Thread now.`,
          })

        const current = yield* SubscriptionRef.get(all)
        let next: LeadThread | undefined = awaited

        while (next !== undefined && next.id !== id) next = awaitedBy(next, current)

        if (next !== undefined)
          yield* new ThreadError({
            message: `This Thread can't wait for "${waitsFor}", because it would then wait for itself.`,
          })
      })

      const writeRow = (one: LeadThread) => {
        const { id, leadId, unstarted, standing, changedAt } = encodeStored(one)

        return sql`
          INSERT INTO lead_thread ${sql.insert({
            id,
            lead_id: leadId,
            unstarted,
            standing,
            changed_at: changedAt,
          })}
          ON CONFLICT (id) DO UPDATE SET unstarted = excluded.unstarted,
            standing = excluded.standing, changed_at = excluded.changed_at
        `
      }

      const persistAll = (updates: ReadonlyArray<LeadThread>) =>
        underLock(
          updates.length === 0
            ? Effect.void
            : sql
                .withTransaction(
                  Effect.forEach(updates, writeRow, { concurrency: 1, discard: true }),
                )
                .pipe(stored("save a Lead's Thread")),
        )

      const publishAll = (updates: ReadonlyArray<LeadThread>) =>
        underLock(
          updates.length === 0
            ? Effect.void
            : SubscriptionRef.update(all, (current) => [
                ...updates,
                ...current.filter(({ id }) => !updates.some((one) => one.id === id)),
              ]),
        )

      const removeRow = (threadId: string) =>
        underLock(
          SubscriptionRef.update(all, (current) =>
            current.filter(({ id, leadId }) => id !== threadId && leadId !== threadId),
          ),
        )

      const change = <E>(check: Effect.Effect<ReadonlyArray<LeadThread>, E>) =>
        leadThreadsLock.step({ check, save: persistAll, apply: publishAll })

      return LeadThreads.of({
        watch: () => SubscriptionRef.changes(all),
        lookup,
        findUnstarted,
        save: Effect.fn("LeadThreads.save")(function* (leadId, { id, name, task, waitsFor }) {
          return yield* leadThreadsLock.step({
            check: Effect.gen(function* () {
              const earlier = id === null ? null : yield* findUnstarted(leadId, id)

              if (waitsFor !== null) yield* checkWait(leadId, id, waitsFor)

              return new LeadThread({
                id: earlier?.id ?? newId(name),
                leadId,
                unstarted: { name, task, waitsFor },
                standing: earlier?.standing ?? LeadThreadOpen.make({}),
                changedAt: yield* DateTime.now,
              })
            }),
            save: (one) => persistAll([one]),
            apply: (one) => publishAll([one]).pipe(Effect.as(one)),
          })
        }),
        starting: (leadId, { id, saved }, insert) =>
          leadThreadsLock.step({
            check: Effect.gen(function* () {
              if (saved) yield* findUnstarted(leadId, id)

              return new LeadThread({
                id,
                leadId,
                unstarted: null,
                standing: LeadThreadOpen.make({}),
                changedAt: yield* DateTime.now,
              })
            }),
            save: (one) => underLock(insert(writeRow(one))),
            apply: (one, inserted) => publishAll([one]).pipe(Effect.as(inserted)),
          }),
        stand: Effect.fn("LeadThreads.stand")(function* (leadId, id, standing) {
          return yield* leadThreadsLock.step({
            check: Effect.gen(function* () {
              const found = yield* find(leadId, id)

              const changedAt = yield* DateTime.now

              const one = leadThreadWith(found, {
                standing: Predicate.isTagged(standing, "NeedsYou")
                  ? LeadThreadNeedsYou.make({ decision: standing.decision, askedAt: changedAt })
                  : standing,
                changedAt,
              })

              return { one, dropped: one.unstarted !== null && isClosed(one) }
            }),
            save: ({ one, dropped }) =>
              dropped
                ? underLock(
                    sql`DELETE FROM lead_thread WHERE id = ${one.id}`.pipe(
                      stored("drop an unstarted Thread"),
                    ),
                  )
                : persistAll([one]),
            apply: ({ one, dropped }) =>
              (dropped ? removeRow(one.id) : publishAll([one])).pipe(Effect.as(one)),
          })
        }),
        askedForWork: Effect.fn("LeadThreads.askedForWork")(function* (id) {
          yield* change(
            Effect.gen(function* () {
              const found = yield* lookup(id)

              const goesOn =
                found !== undefined &&
                (isClosed(found) ||
                  (Predicate.isTagged(found.standing, "Open") && found.standing.ready))

              return goesOn
                ? [
                    leadThreadWith(found, {
                      standing: LeadThreadOpen.make({}),
                      changedAt: yield* DateTime.now,
                    }),
                  ]
                : []
            }),
          )
        }),
        present: Effect.fn("LeadThreads.present")(function* (id, { doc, plan }) {
          return yield* leadThreadsLock.step({
            check: Effect.gen(function* () {
              const found = yield* lookup(id)

              if (found === undefined)
                return yield* new ThreadError({ message: "No Lead started this Thread." })

              if (isClosed(found))
                return yield* new ThreadError({ message: "Your Lead already closed this Thread." })

              const earlier = Predicate.isTagged(found.standing, "NeedsYou") ? found.standing : null

              if (earlier !== null && earlier.planDoc === undefined)
                return yield* new ThreadError({
                  message:
                    "Your Lead already asks the user something else about this Thread, so you can't ask about this plan too. Tell the Lead in your reply.",
                })

              const askedAt = yield* DateTime.now

              const asked = LeadThreadNeedsYou.make({
                planDoc: doc,
                decision: plan,
                askedAt,
                ...(earlier !== null && {
                  changed: changedIn(plan.questions, earlier.decision.questions),
                }),
              })

              return { asked, one: leadThreadWith(found, { standing: asked, changedAt: askedAt }) }
            }),
            save: ({ one }) => persistAll([one]),
            apply: ({ asked, one }) =>
              publishAll([one]).pipe(Effect.as({ threadId: one.id, asked })),
          })
        }),
        answered: Effect.fn("LeadThreads.answered")(function* (id, askedAt) {
          return yield* leadThreadsLock.step({
            check: Effect.gen(function* () {
              const found = yield* lookup(id)

              if (
                found === undefined ||
                !Predicate.isTagged(found.standing, "NeedsYou") ||
                !DateTime.Equivalence(found.standing.askedAt, askedAt)
              )
                return { approvedPlan: false, updates: [] }

              const approvedPlan = found.standing.planDoc !== undefined

              return {
                approvedPlan,
                updates: [
                  leadThreadWith(found, {
                    standing: approvedPlan ? LeadThreadClosed.make({}) : LeadThreadOpen.make({}),
                    changedAt: yield* DateTime.now,
                  }),
                ],
              }
            }),
            save: ({ updates }) => persistAll(updates),
            apply: ({ approvedPlan, updates }) =>
              publishAll(updates).pipe(Effect.as({ approvedPlan })),
          })
        }),
        followPullRequests: Effect.fn("LeadThreads.followPullRequests")(function* (found) {
          yield* change(
            Effect.gen(function* () {
              const changedAt = yield* DateTime.now

              return (yield* SubscriptionRef.get(all)).flatMap((one) => {
                const its = found.filter(({ threadId }) => threadId === one.id)

                const merged = its.some(
                  ({ ref, state }) =>
                    Predicate.isTagged(state, "Merged") &&
                    readyAt(one.standing, ref, state.head) !== undefined,
                )

                if (!merged) return []

                const goesOn = its.some(({ state }) => Predicate.isTagged(state, "Open"))
                const standing = goesOn ? LeadThreadOpen.make({}) : LeadThreadClosed.make({})

                return [leadThreadWith(one, { standing, changedAt })]
              })
            }),
          )
        }),
        removeOf: (threadId, remove) =>
          leadThreadsLock.step({
            check: Effect.void,
            save: () =>
              underLock(
                remove(
                  sql`DELETE FROM lead_thread WHERE id = ${threadId} OR lead_id = ${threadId}`,
                ),
              ),
            apply: () => removeRow(threadId),
          }),
      })
    }),
  )
}
