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
  Option,
  Predicate,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect"
import { SqlClient, type SqlError } from "effect/sql"
import { WriteLock } from "./writeLock"

const StoredIssue = Schema.Struct({
  ...Issue.fields,
  standing: Schema.fromJsonString(IssueStanding),
})

const decodeStored = Schema.decodeUnknownEffect(Schema.Array(StoredIssue))

const encodeStanding = Schema.encodeSync(Schema.fromJsonString(IssueStanding))

const issuesLock = WriteLock.keyed("Issues.write")

const issuesKey = "issues"

const underIssues = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.andThen(issuesLock.held, effect)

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
    readonly removeOf: (
      leadId: string,
      remove: (
        deleteRows: Effect.Effect<void, SqlError.SqlError>,
      ) => Effect.Effect<void, ThreadError>,
    ) => Effect.Effect<void, ThreadError>
  }
>()("@glass/server/Issues") {
  static readonly layer = Layer.effect(
    Issues,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient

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

      const writeRow = (issue: Issue) => {
        const changedAt = DateTime.formatIso(issue.changedAt)
        const standing = encodeStanding(issue.standing)

        return sql`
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
        `
      }

      const mirror = (updates: ReadonlyArray<Issue>) =>
        SubscriptionRef.update(issues, (current) =>
          updates.reduce(
            (all, issue) => [
              issue,
              ...all.filter(
                ({ leadId, number }) => leadId !== issue.leadId || number !== issue.number,
              ),
            ],
            current,
          ),
        )

      const persist = (issue: Issue) =>
        underIssues(writeRow(issue).pipe(Effect.catch(couldNotSave), Effect.as(issue)))

      const publish = (issue: Issue) => underIssues(mirror([issue]).pipe(Effect.as(issue)))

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
          return yield* issuesLock.step(issuesKey, {
            check: Effect.gen(function* () {
              return new Issue({
                leadId,
                number: yield* nextNumber(leadId),
                title,
                description,
                standing: IssueInProgress.make({}),
                changedAt: yield* DateTime.now,
              })
            }),
            save: persist,
            apply: publish,
          })
        }),
        describe: Effect.fn("Issues.describe")(function* (leadId, number, { title, description }) {
          return yield* issuesLock.step(issuesKey, {
            check: Effect.gen(function* () {
              if (title === undefined && description === undefined)
                return yield* new ThreadError({ message: "Pass a title or a description." })

              const found = yield* find(leadId, number)

              return new Issue({
                leadId,
                number,
                title: title ?? found.title,
                description: description ?? found.description,
                standing: found.standing,
                changedAt: yield* DateTime.now,
              })
            }),
            save: persist,
            apply: publish,
          })
        }),
        stand: Effect.fn("Issues.stand")(function* (leadId, number, standing) {
          return yield* issuesLock.step(issuesKey, {
            check: Effect.gen(function* () {
              const found = yield* find(leadId, number)

              return new Issue({
                leadId: found.leadId,
                number: found.number,
                title: found.title,
                description: found.description,
                standing,
                changedAt: yield* DateTime.now,
              })
            }),
            save: persist,
            apply: publish,
          })
        }),
        completeMerged: Effect.fn("Issues.completeMerged")(function* (merged) {
          yield* issuesLock.step(issuesKey, {
            check: Effect.gen(function* () {
              const keys = new Set(merged.map(referenceKey))
              const changedAt = yield* DateTime.now

              return (yield* SubscriptionRef.get(issues)).flatMap((issue) => {
                const asked = askedMerge(issue.standing)

                if (asked === undefined || !keys.has(referenceKey(asked))) return []

                return [
                  new Issue({
                    leadId: issue.leadId,
                    number: issue.number,
                    title: issue.title,
                    description: issue.description,
                    standing: IssueDone.make({}),
                    changedAt,
                  }),
                ]
              })
            }),
            save: (updates) =>
              updates.length === 0
                ? underIssues(Effect.succeed(updates))
                : underIssues(
                    sql
                      .withTransaction(Effect.forEach(updates, writeRow, { discard: true }))
                      .pipe(Effect.catch(couldNotSave), Effect.as(updates)),
                  ),
            apply: (updates) =>
              updates.length === 0 ? underIssues(Effect.void) : underIssues(mirror(updates)),
          })
        }),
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
        removeOf: (leadId, remove) =>
          issuesLock.step(issuesKey, {
            check: Effect.void,
            save: () =>
              underIssues(
                remove(sql`DELETE FROM issue WHERE lead_id = ${leadId}`.pipe(Effect.asVoid)),
              ),
            apply: () =>
              underIssues(
                SubscriptionRef.updateSome(issues, (current) => {
                  const remaining = current.filter((issue) => issue.leadId !== leadId)

                  return remaining.length === current.length
                    ? Option.none()
                    : Option.some(remaining)
                }),
              ),
          }),
      })
    }),
  )
}
