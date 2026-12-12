import {
  Issue,
  IssueDone,
  IssueInProgress,
  IssueStanding,
  type PullRequestRef,
  referenceKey,
  type Thread,
  ThreadError,
} from "@glass/contracts"
import {
  Context,
  DateTime,
  Effect,
  Layer,
  Predicate,
  Schema,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect"
import { SqlClient, type SqlError } from "effect/sql"

const StoredIssue = Schema.Struct({
  ...Issue.fields,
  standing: Schema.fromJsonString(IssueStanding),
})

const decodeStored = Schema.decodeUnknownEffect(Schema.Array(StoredIssue))

const encodeStanding = Schema.encodeSync(Schema.fromJsonString(IssueStanding))

const couldNotSave = (cause: SqlError.SqlError) =>
  Effect.logWarning("Couldn't save an Issue", cause).pipe(
    Effect.andThen(
      Effect.fail(new ThreadError({ message: "Couldn't save the Issue. Try again." })),
    ),
  )

export const askedMerge = (standing: IssueStanding): PullRequestRef | undefined =>
  Predicate.isTagged(standing, "NeedsYou") ? standing.merge?.pullRequest : undefined

export interface IssueWording {
  readonly title?: string | undefined
  readonly description?: string | undefined
}

export class Issues extends Context.Service<
  Issues,
  {
    readonly watch: () => Stream.Stream<ReadonlyArray<Issue>>
    readonly lookup: (leadId: string, number: number) => Effect.Effect<Issue | undefined>
    readonly find: (leadId: string, number: number) => Effect.Effect<Issue, ThreadError>
    readonly file: (
      leadId: string,
      filed: Pick<Issue, "title" | "description">,
    ) => Effect.Effect<Issue, ThreadError>
    readonly describe: (
      leadId: string,
      number: number,
      wording: IssueWording,
    ) => Effect.Effect<Issue, ThreadError>
    readonly stand: (
      leadId: string,
      number: number,
      standing: IssueStanding,
    ) => Effect.Effect<Issue, ThreadError>
    readonly completeMerged: (
      merged: ReadonlyArray<PullRequestRef>,
    ) => Effect.Effect<void, ThreadError>
    readonly forNewThread: (
      starter: Thread | null,
      issue: number | null,
    ) => Effect.Effect<number | null, ThreadError>
    readonly removeOf: (leadId: string) => Effect.Effect<void, SqlError.SqlError>
  }
>()("@glass/server/Issues") {
  static readonly layer = Layer.effect(
    Issues,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const lock = yield* Semaphore.make(1)

      const stored = yield* sql`
        SELECT lead_id AS leadId, number, title, description, standing, changed_at AS changedAt
        FROM issue
      `.pipe(
        Effect.flatMap(decodeStored),
        Effect.map((rows) => rows.map((row) => new Issue(row))),
        Effect.orDie,
      )

      const issues = yield* SubscriptionRef.make<ReadonlyArray<Issue>>(stored)

      const lookup = Effect.fnUntraced(function* (leadId: string, number: number) {
        return (yield* SubscriptionRef.get(issues)).find(
          (issue) => issue.leadId === leadId && issue.number === number,
        )
      })

      const find = Effect.fnUntraced(function* (leadId: string, number: number) {
        const found = yield* lookup(leadId, number)

        if (found === undefined)
          return yield* new ThreadError({
            message: `You have no Issue ${number}. A Lead reaches only the Issues it filed itself.`,
          })

        return found
      })

      const save = Effect.fnUntraced(function* (issue: Issue) {
        const changedAt = DateTime.formatIso(issue.changedAt)
        const standing = encodeStanding(issue.standing)

        yield* sql`
          INSERT INTO issue ${sql.insert({
            lead_id: issue.leadId,
            number: issue.number,
            title: issue.title,
            description: issue.description,
            standing,
            changed_at: changedAt,
          })}
          ON CONFLICT (lead_id, number) DO UPDATE SET title = excluded.title,
            description = excluded.description, standing = excluded.standing,
            changed_at = excluded.changed_at
        `.pipe(Effect.catch(couldNotSave))

        yield* SubscriptionRef.update(issues, (current) => [
          issue,
          ...current.filter(
            ({ leadId, number }) => leadId !== issue.leadId || number !== issue.number,
          ),
        ])

        return issue
      })

      const withStanding = (issue: Issue, standing: IssueStanding, changedAt: DateTime.Utc) =>
        save(
          new Issue({
            leadId: issue.leadId,
            number: issue.number,
            title: issue.title,
            description: issue.description,
            standing,
            changedAt,
          }),
        )

      const nextNumber = (leadId: string) =>
        SubscriptionRef.get(issues).pipe(
          Effect.map(
            (current) =>
              Math.max(
                0,
                ...current.flatMap((issue) => (issue.leadId === leadId ? [issue.number] : [])),
              ) + 1,
          ),
        )

      return Issues.of({
        watch: () => SubscriptionRef.changes(issues),
        lookup,
        find,
        file: Effect.fn("Issues.file")(function* (leadId, { title, description }) {
          return yield* save(
            new Issue({
              leadId,
              number: yield* nextNumber(leadId),
              title,
              description,
              standing: IssueInProgress.make({}),
              changedAt: yield* DateTime.now,
            }),
          )
        }, lock.withPermits(1)),
        describe: Effect.fn("Issues.describe")(function* (leadId, number, { title, description }) {
          if (title === undefined && description === undefined)
            return yield* new ThreadError({ message: "Pass a title or a description." })

          const found = yield* find(leadId, number)

          return yield* save(
            new Issue({
              leadId,
              number,
              title: title ?? found.title,
              description: description ?? found.description,
              standing: found.standing,
              changedAt: yield* DateTime.now,
            }),
          )
        }, lock.withPermits(1)),
        stand: Effect.fn("Issues.stand")(function* (leadId, number, standing) {
          return yield* withStanding(yield* find(leadId, number), standing, yield* DateTime.now)
        }, lock.withPermits(1)),
        completeMerged: Effect.fn("Issues.completeMerged")(function* (merged) {
          const keys = new Set(merged.map(referenceKey))

          const answered = (yield* SubscriptionRef.get(issues)).filter(({ standing }) => {
            const asked = askedMerge(standing)

            return asked !== undefined && keys.has(referenceKey(asked))
          })

          const changedAt = yield* DateTime.now

          yield* Effect.forEach(
            answered,
            (issue) => withStanding(issue, IssueDone.make({}), changedAt),
            { discard: true },
          )
        }, lock.withPermits(1)),
        forNewThread: Effect.fnUntraced(function* (starter, issue) {
          if (starter === null || starter.lead === null) {
            if (issue !== null)
              return yield* new ThreadError({
                message: "Only a Lead creates a Thread for an Issue, so leave the issue out.",
              })

            return null
          }

          if (issue === null)
            return yield* new ThreadError({
              message:
                "Name the Issue this Thread works on. File one with file_issue first if it has none.",
            })

          return (yield* find(starter.id, issue)).number
        }),
        removeOf: Effect.fn("Issues.removeOf")(function* (leadId) {
          yield* sql`DELETE FROM issue WHERE lead_id = ${leadId}`
          yield* SubscriptionRef.update(issues, (current) =>
            current.filter((issue) => issue.leadId !== leadId),
          )
        }),
      })
    }),
  )
}
