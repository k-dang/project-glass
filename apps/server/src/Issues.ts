import { Issue, IssueInProgress, type IssueStanding, ThreadError } from "@glass/contracts"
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
  leadId: Schema.String,
  number: Schema.Int,
  title: Schema.String,
  description: Schema.String,
  standing: Schema.Literals(["InProgress", "NeedsYou", "Done"]),
  needs: Schema.NullOr(Schema.String),
  changedAt: Schema.String,
})

const decodeStored = Schema.decodeUnknownEffect(Schema.Array(StoredIssue))

const decodeIssues = Schema.decodeUnknownEffect(Schema.Array(Issue))

const issueOf = ({ standing, needs, ...stored }: typeof StoredIssue.Type) => ({
  ...stored,
  standing: standing === "NeedsYou" ? { _tag: standing, what: needs ?? "" } : { _tag: standing },
})

const standingColumns = (standing: IssueStanding) => ({
  standing: standing._tag,
  needs: Predicate.isTagged(standing, "NeedsYou") ? standing.what : null,
})

const couldNotSave = (cause: SqlError.SqlError) =>
  Effect.logWarning("Couldn't save an Issue", cause).pipe(
    Effect.andThen(
      Effect.fail(new ThreadError({ message: "Couldn't save the Issue. Try again." })),
    ),
  )

export interface IssueChange {
  readonly title?: string | undefined
  readonly description?: string | undefined
  readonly standing?: IssueStanding | undefined
}

export class Issues extends Context.Service<
  Issues,
  {
    readonly watch: () => Stream.Stream<ReadonlyArray<Issue>>
    readonly find: (leadId: string, number: number) => Effect.Effect<Issue, ThreadError>
    readonly file: (
      leadId: string,
      filed: Pick<Issue, "title" | "description">,
    ) => Effect.Effect<Issue, ThreadError>
    readonly change: (
      leadId: string,
      number: number,
      change: IssueChange,
    ) => Effect.Effect<Issue, ThreadError>
    readonly removeOf: (leadId: string) => Effect.Effect<void, SqlError.SqlError>
  }
>()("@glass/server/Issues") {
  static readonly layer = Layer.effect(
    Issues,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const lock = yield* Semaphore.make(1)

      const stored = yield* sql`
        SELECT lead_id AS leadId, number, title, description, standing, needs,
          changed_at AS changedAt
        FROM issue ORDER BY changed_at DESC
      `.pipe(
        Effect.flatMap(decodeStored),
        Effect.flatMap((rows) => decodeIssues(rows.map(issueOf))),
        Effect.orDie,
      )

      const issues = yield* SubscriptionRef.make<ReadonlyArray<Issue>>(stored)

      const find = Effect.fnUntraced(function* (leadId: string, number: number) {
        const found = (yield* SubscriptionRef.get(issues)).find(
          (issue) => issue.leadId === leadId && issue.number === number,
        )

        if (found === undefined)
          return yield* new ThreadError({
            message: `You have no Issue ${number}. A Lead reaches only the Issues it filed itself.`,
          })

        return found
      })

      const saved = (issue: Issue) =>
        SubscriptionRef.update(issues, (current) => [
          issue,
          ...current.filter(
            ({ leadId, number }) => leadId !== issue.leadId || number !== issue.number,
          ),
        ]).pipe(Effect.as(issue))

      return Issues.of({
        watch: () => SubscriptionRef.changes(issues),
        find,
        file: Effect.fn("Issues.file")(function* (leadId, { title, description }) {
          return yield* lock.withPermits(1)(
            Effect.gen(function* () {
              const number =
                Math.max(
                  0,
                  ...(yield* SubscriptionRef.get(issues)).flatMap((issue) =>
                    issue.leadId === leadId ? [issue.number] : [],
                  ),
                ) + 1

              const issue = new Issue({
                leadId,
                number,
                title,
                description,
                standing: IssueInProgress.make({}),
                changedAt: yield* DateTime.now,
              })

              yield* sql`INSERT INTO issue ${sql.insert({
                lead_id: leadId,
                number,
                title,
                description,
                ...standingColumns(issue.standing),
                changed_at: DateTime.formatIso(issue.changedAt),
              })}`.pipe(Effect.catch(couldNotSave))

              return yield* saved(issue)
            }),
          )
        }),
        change: Effect.fn("Issues.change")(function* (leadId, number, change) {
          return yield* lock.withPermits(1)(
            Effect.gen(function* () {
              const found = yield* find(leadId, number)

              const issue = new Issue({
                leadId,
                number,
                title: change.title ?? found.title,
                description: change.description ?? found.description,
                standing: change.standing ?? found.standing,
                changedAt: yield* DateTime.now,
              })

              const { standing, needs } = standingColumns(issue.standing)

              yield* sql`
                UPDATE issue SET title = ${issue.title}, description = ${issue.description},
                  standing = ${standing}, needs = ${needs},
                  changed_at = ${DateTime.formatIso(issue.changedAt)}
                WHERE lead_id = ${leadId} AND number = ${number}
              `.pipe(Effect.catch(couldNotSave))

              return yield* saved(issue)
            }),
          )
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
