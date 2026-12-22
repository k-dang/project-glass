import {
  Issue,
  IssueDone,
  IssueInProgress,
  IssueStanding,
  type PullRequestRef,
  type IssueReview,
  referenceKey,
  sameReference,
  type Thread,
  ThreadError,
} from "@glass/contracts"
import {
  Array as Arr,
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
import { SqlClient, type Statement } from "effect/sql"
import { storedOr } from "./storedOr"
import { WriteLock } from "./writeLock"

const StoredPullRequests = Schema.fromJsonString(Issue.fields.pullRequests)

const StoredIssue = Schema.Struct({
  ...Issue.fields,
  standing: Schema.fromJsonString(IssueStanding),
  pullRequests: StoredPullRequests,
})

const decodeStored = Schema.decodeUnknownEffect(Schema.Array(StoredIssue))

const encodeStanding = Schema.encodeSync(Schema.fromJsonString(IssueStanding))

const encodePullRequests = Schema.encodeSync(StoredPullRequests)

const issueWith = (issue: Issue, change: Partial<typeof Issue.Type>) =>
  // oxlint-disable-next-line typescript/no-misused-spread -- The fields go straight back into Issue.
  new Issue({ ...issue, ...change })

const issuesLock = WriteLock.single("Issues.write")

const underIssues = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.andThen(issuesLock.held, effect)

const stored = storedOr(() => new ThreadError({ message: "Couldn't save the Issue. Try again." }))

export const askedMerge = (standing: IssueStanding): PullRequestRef | undefined =>
  Predicate.isTagged(standing, "NeedsYou")
    ? standing.merge?.pullRequest
    : Predicate.isTagged(standing, "InProgress")
      ? standing.review?.pullRequest
      : undefined

export interface PendingReview {
  readonly issue: Issue
  readonly review: IssueReview
}

export interface IssuePullRequest extends Pick<Issue, "leadId" | "number"> {
  readonly pullRequest: PullRequestRef
}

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
    readonly pendingReviews: Effect.Effect<ReadonlyArray<PendingReview>>
    readonly requestReview: (issue: Issue, merge: IssueReview) => Effect.Effect<void, ThreadError>
    readonly deliverReviews: (
      reviews: ReadonlyArray<PendingReview>,
      send: (record: Effect.Effect<void, ThreadError>) => Effect.Effect<boolean, ThreadError>,
    ) => Effect.Effect<void, ThreadError>
    readonly completeMerged: (
      merged: ReadonlyArray<PullRequestRef>,
    ) => Effect.Effect<void, ThreadError>
    readonly keepPullRequests: (
      found: ReadonlyArray<IssuePullRequest>,
    ) => Effect.Effect<void, ThreadError>
    readonly forNewThread: (
      starter: Thread | null,
      issue: number | null,
    ) => Effect.Effect<number | null, ThreadError>
    readonly removeOf: (
      leadId: string,
      remove: (deleteRows: Statement.Statement<unknown>) => Effect.Effect<void, ThreadError>,
    ) => Effect.Effect<void, ThreadError>
  }
>()("@glass/server/Issues") {
  static readonly layer = Layer.effect(
    Issues,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient

      const rows = yield* sql`
        SELECT lead_id AS leadId, number, title, description, standing,
          pull_requests AS pullRequests, changed_at AS changedAt
        FROM issue
      `.pipe(
        Effect.flatMap(decodeStored),
        Effect.map((found) => found.map((row) => new Issue(row))),
        Effect.orDie,
      )

      const issues = yield* SubscriptionRef.make<ReadonlyArray<Issue>>(rows)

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
            pull_requests: encodePullRequests(issue.pullRequests),
            changed_at: changedAt,
          })}
          ON CONFLICT (lead_id, number) DO UPDATE SET title = excluded.title,
            description = excluded.description, standing = excluded.standing,
            pull_requests = excluded.pull_requests, changed_at = excluded.changed_at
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

      const persistAll = (updates: ReadonlyArray<Issue>) =>
        underIssues(
          updates.length === 0
            ? Effect.void
            : sql
                .withTransaction(
                  Effect.forEach(updates, writeRow, { concurrency: 1, discard: true }),
                )
                .pipe(stored("save an Issue")),
        )

      const publishAll = (updates: ReadonlyArray<Issue>) =>
        underIssues(updates.length === 0 ? Effect.void : mirror(updates))

      const persist = (issue: Issue) => persistAll([issue]).pipe(Effect.as(issue))

      const publish = (issue: Issue) => publishAll([issue]).pipe(Effect.as(issue))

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

      const pendingReviews = SubscriptionRef.get(issues).pipe(
        Effect.map((all) =>
          all.flatMap((issue) => {
            const { standing } = issue

            return Predicate.isTagged(standing, "InProgress") && standing.review?.pending
              ? [{ issue, review: standing.review }]
              : []
          }),
        ),
      )

      const requestReview = (issue: Issue, merge: IssueReview) =>
        issuesLock.step({
          check: Effect.gen(function* () {
            const current = yield* lookup(issue.leadId, issue.number)

            if (current?.standing !== issue.standing) return undefined

            return issueWith(current, {
              standing: IssueInProgress.make({ review: { ...merge, pending: true } }),
              changedAt: yield* DateTime.now,
            })
          }),
          save: (next) => (next === undefined ? Effect.void : persist(next)),
          apply: (next) => (next === undefined ? Effect.void : Effect.asVoid(publish(next))),
        })

      return Issues.of({
        pendingReviews,
        requestReview,
        deliverReviews: (reviews, send) => {
          if (reviews.length === 0) return Effect.asVoid(send(Effect.void))

          return issuesLock.step({
            check: SubscriptionRef.get(issues).pipe(
              Effect.map((current) =>
                reviews.flatMap(({ issue, review }) => {
                  if (!current.includes(issue)) return []

                  return [
                    issueWith(issue, {
                      standing: IssueInProgress.make({
                        review: { ...review, pending: false },
                      }),
                    }),
                  ]
                }),
              ),
            ),
            save: (updates) =>
              updates.length !== reviews.length
                ? Effect.succeed(false)
                : send(
                    Effect.forEach(updates, writeRow, { concurrency: 1, discard: true }).pipe(
                      stored("save an Issue"),
                    ),
                  ),
            apply: (updates, sent) => (sent ? mirror(updates) : Effect.void),
          })
        },
        watch: () => SubscriptionRef.changes(issues),
        lookup,
        find,
        file: Effect.fn("Issues.file")(function* (leadId, { title, description }) {
          return yield* issuesLock.step({
            check: Effect.gen(function* () {
              return new Issue({
                leadId,
                number: yield* nextNumber(leadId),
                title,
                description,
                standing: IssueInProgress.make({}),
                pullRequests: [],
                changedAt: yield* DateTime.now,
              })
            }),
            save: persist,
            apply: publish,
          })
        }),
        describe: Effect.fn("Issues.describe")(function* (leadId, number, { title, description }) {
          return yield* issuesLock.step({
            check: Effect.gen(function* () {
              if (title === undefined && description === undefined)
                return yield* new ThreadError({ message: "Pass a title or a description." })

              const found = yield* find(leadId, number)

              return issueWith(found, {
                title: title ?? found.title,
                description: description ?? found.description,
                changedAt: yield* DateTime.now,
              })
            }),
            save: persist,
            apply: publish,
          })
        }),
        stand: Effect.fn("Issues.stand")(function* (leadId, number, standing) {
          return yield* issuesLock.step({
            check: Effect.gen(function* () {
              const found = yield* find(leadId, number)

              return issueWith(found, { standing, changedAt: yield* DateTime.now })
            }),
            save: persist,
            apply: publish,
          })
        }),
        completeMerged: Effect.fn("Issues.completeMerged")(function* (merged) {
          yield* issuesLock.step({
            check: Effect.gen(function* () {
              const keys = new Set(merged.map(referenceKey))
              const changedAt = yield* DateTime.now

              return (yield* SubscriptionRef.get(issues)).flatMap((issue) => {
                const asked = askedMerge(issue.standing)

                if (asked === undefined || !keys.has(referenceKey(asked))) return []

                return [issueWith(issue, { standing: IssueDone.make({}), changedAt })]
              })
            }),
            save: persistAll,
            apply: publishAll,
          })
        }),
        keepPullRequests: Effect.fn("Issues.keepPullRequests")(function* (found) {
          yield* issuesLock.step({
            check: SubscriptionRef.get(issues).pipe(
              Effect.map((current) =>
                current.flatMap((issue) => {
                  const ofIssue = found.flatMap(({ leadId, number, pullRequest }) =>
                    leadId === issue.leadId && number === issue.number ? [pullRequest] : [],
                  )

                  const pullRequests = Arr.dedupeWith(
                    [...issue.pullRequests, ...ofIssue],
                    sameReference,
                  )

                  return pullRequests.length === issue.pullRequests.length
                    ? []
                    : [issueWith(issue, { pullRequests })]
                }),
              ),
            ),
            save: persistAll,
            apply: publishAll,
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
          issuesLock.step({
            check: Effect.void,
            save: () => underIssues(remove(sql`DELETE FROM issue WHERE lead_id = ${leadId}`)),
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
