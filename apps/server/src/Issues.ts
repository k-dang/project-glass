import {
  Issue,
  IssueDone,
  IssueInProgress,
  IssueNeedsYou,
  IssueStanding,
  planAsked,
  type PlannedIssue,
  type PlanQuestion,
  type PresentedPlan,
  type PullRequestRef,
  readyAt,
  sameReference,
  type Thread,
  ThreadError,
  type ThreadPullRequestState,
} from "@glass/contracts"
import {
  Array as Arr,
  Context,
  DateTime,
  Effect,
  Equal,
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

export interface IssuePullRequest extends Pick<Issue, "leadId" | "number"> {
  readonly pullRequest: PullRequestRef
  readonly state: ThreadPullRequestState
}

const finishedBy =
  ({ standing }: Issue) =>
  ({ pullRequest, state }: IssuePullRequest) =>
    Predicate.isTagged(state, "Merged") &&
    readyAt(standing, pullRequest, state.head)?.mergeFinishesIssue === true

const changedIn = (questions: ReadonlyArray<PlanQuestion>, before: ReadonlyArray<PlanQuestion>) =>
  questions.flatMap((question) =>
    before.some((earlier) => Equal.equals(earlier, question)) ? [] : [question.ask],
  )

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
    readonly present: (
      leadId: string,
      number: number,
      plan: Pick<PresentedPlan, "threadId" | "doc" | "plan">,
    ) => Effect.Effect<PlannedIssue, ThreadError>
    readonly answered: (
      leadId: string,
      number: number,
      askedAt: DateTime.Utc,
    ) => Effect.Effect<PresentedPlan | null, ThreadError>
    readonly followPullRequests: (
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

      return Issues.of({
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
        present: Effect.fn("Issues.present")(function* (leadId, number, written) {
          return yield* issuesLock.step({
            check: Effect.gen(function* () {
              const found = yield* find(leadId, number)

              if (Predicate.isTagged(found.standing, "Done"))
                return yield* new ThreadError({ message: `Issue ${number} is already Done.` })

              const earlier = planAsked(found.standing)

              if (
                Predicate.isTagged(found.standing, "NeedsYou") &&
                earlier?.threadId !== written.threadId
              )
                return yield* new ThreadError({
                  message: `Issue ${number} already waits on the user for something else, so it can't ask about this plan too. Tell the Lead in your reply.`,
                })

              const now = yield* DateTime.now

              const presented: PresentedPlan = {
                ...written,
                presentedAt: now,
                ...(earlier !== null && {
                  changed: changedIn(written.plan.questions, earlier.plan.questions),
                }),
              }

              return {
                presented,
                issue: issueWith(found, {
                  standing: IssueNeedsYou.make({ what: written.plan.answer, presented }),
                  changedAt: now,
                }),
              }
            }),
            save: ({ issue }) => persist(issue),
            apply: ({ presented }, issue) =>
              publish(issue).pipe(Effect.as({ number, title: issue.title, presented })),
          })
        }),
        answered: Effect.fn("Issues.answered")(function* (leadId, number, askedAt) {
          return yield* issuesLock.step({
            check: Effect.gen(function* () {
              const found = yield* find(leadId, number)

              if (
                !Predicate.isTagged(found.standing, "NeedsYou") ||
                !DateTime.Equivalence(found.changedAt, askedAt)
              )
                return { plan: null, updates: [] }

              return {
                plan: planAsked(found.standing),
                updates: [
                  issueWith(found, {
                    standing: IssueInProgress.make({}),
                    changedAt: yield* DateTime.now,
                  }),
                ],
              }
            }),
            save: ({ updates }) => persistAll(updates),
            apply: ({ plan, updates }) => publishAll(updates).pipe(Effect.as(plan)),
          })
        }),
        followPullRequests: Effect.fn("Issues.followPullRequests")(function* (found) {
          yield* issuesLock.step({
            check: Effect.gen(function* () {
              const changedAt = yield* DateTime.now

              return (yield* SubscriptionRef.get(issues)).flatMap((issue) => {
                const ofIssue = found.filter(
                  ({ leadId, number }) => leadId === issue.leadId && number === issue.number,
                )

                const pullRequests = Arr.dedupeWith(
                  [...issue.pullRequests, ...ofIssue.map(({ pullRequest }) => pullRequest)],
                  sameReference,
                )

                if (ofIssue.some(finishedBy(issue)))
                  return [
                    issueWith(issue, { pullRequests, standing: IssueDone.make({}), changedAt }),
                  ]

                return pullRequests.length === issue.pullRequests.length
                  ? []
                  : [issueWith(issue, { pullRequests })]
              })
            }),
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
