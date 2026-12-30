import {
  awaitedBy,
  type Decision,
  type DecisionQuestion,
  Issue,
  IssueDone,
  IssueInProgress,
  IssueNeedsYou,
  IssueStanding,
  type PlannedIssue,
  type LeadSaidStanding,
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

export const leftByMerge = (
  issues: ReadonlyArray<Issue>,
  merged: { readonly issue: Issue; readonly pullRequest: PullRequestRef },
): ReadonlyArray<number> => {
  const ofLead = issues.filter(({ leadId }) => leadId === merged.issue.leadId)

  const carries = ({ pullRequests }: Issue) =>
    pullRequests.some((ref) => sameReference(ref, merged.pullRequest))

  const finished = new Set(
    ofLead.flatMap((issue) =>
      carries(issue) && Predicate.isTagged(issue.standing, "Done") ? [issue.number] : [],
    ),
  )

  return ofLead.flatMap((issue) =>
    issue.number !== merged.issue.number &&
    Predicate.isTagged(issue.standing, "InProgress") &&
    (carries(issue) ||
      (issue.standing.waitsFor !== undefined && finished.has(issue.standing.waitsFor)))
      ? [issue.number]
      : [],
  )
}

const changedIn = (
  questions: ReadonlyArray<DecisionQuestion>,
  before: ReadonlyArray<DecisionQuestion>,
) =>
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
      standing: LeadSaidStanding,
    ) => Effect.Effect<Issue, ThreadError>
    readonly present: (
      leadId: string,
      number: number,
      plan: { readonly threadId: string; readonly doc: string; readonly plan: Decision },
    ) => Effect.Effect<PlannedIssue, ThreadError>
    readonly answered: (
      leadId: string,
      number: number,
      askedAt: DateTime.Utc,
    ) => Effect.Effect<string | null, ThreadError>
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

      const checkWait = Effect.fnUntraced(function* (
        leadId: string,
        number: number,
        waitsFor: number,
      ) {
        const found = yield* find(leadId, waitsFor)

        if (Predicate.isTagged(found.standing, "Done"))
          yield* new ThreadError({
            message: `Issue ${waitsFor} is already Done, so Issue ${number} has nothing to wait for. Go on with it.`,
          })

        const reopened = (yield* SubscriptionRef.get(issues)).map((issue) =>
          issue.leadId === leadId && issue.number === number
            ? issueWith(issue, { standing: IssueInProgress.make({}) })
            : issue,
        )

        let next: Issue | undefined = found

        while (next !== undefined && next.number !== number) next = awaitedBy(next, reopened)

        if (next !== undefined)
          yield* new ThreadError({
            message: `Issue ${number} can't wait for Issue ${waitsFor}, because that would have it wait for itself.`,
          })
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
              const now = yield* DateTime.now

              const { ready, waitsFor } = Predicate.isTagged(standing, "InProgress") ? standing : {}

              if (waitsFor !== undefined) yield* checkWait(leadId, number, waitsFor)

              return issueWith(found, {
                pullRequests: Arr.dedupeWith(
                  [...found.pullRequests, ...(ready === undefined ? [] : [ready.pullRequest])],
                  sameReference,
                ),
                standing: Predicate.isTagged(standing, "NeedsYou")
                  ? IssueNeedsYou.make({
                      threadId: leadId,
                      decision: standing.decision,
                      askedAt: now,
                    })
                  : standing,
                changedAt: now,
              })
            }),
            save: persist,
            apply: publish,
          })
        }),
        present: Effect.fn("Issues.present")(function* (leadId, number, { threadId, doc, plan }) {
          return yield* issuesLock.step({
            check: Effect.gen(function* () {
              const found = yield* find(leadId, number)

              if (Predicate.isTagged(found.standing, "Done"))
                return yield* new ThreadError({ message: `Issue ${number} is already Done.` })

              const earlier = Predicate.isTagged(found.standing, "NeedsYou") ? found.standing : null

              if (earlier !== null && earlier.threadId !== threadId)
                return yield* new ThreadError({
                  message: `Issue ${number} already waits on the user for something else, so it can't ask about this plan too. Tell the Lead in your reply.`,
                })

              const now = yield* DateTime.now

              const asked = IssueNeedsYou.make({
                threadId,
                planDoc: doc,
                decision: plan,
                askedAt: now,
                ...(earlier !== null && {
                  changed: changedIn(plan.questions, earlier.decision.questions),
                }),
              })

              return { asked, issue: issueWith(found, { standing: asked, changedAt: now }) }
            }),
            save: ({ issue }) => persist(issue),
            apply: ({ asked }, issue) =>
              publish(issue).pipe(Effect.as({ number, title: issue.title, asked })),
          })
        }),
        answered: Effect.fn("Issues.answered")(function* (leadId, number, askedAt) {
          return yield* issuesLock.step({
            check: Effect.gen(function* () {
              const found = yield* find(leadId, number)

              if (
                !Predicate.isTagged(found.standing, "NeedsYou") ||
                !DateTime.Equivalence(found.standing.askedAt, askedAt)
              )
                return { planWriter: null, updates: [] }

              return {
                planWriter: found.standing.planDoc === undefined ? null : found.standing.threadId,
                updates: [
                  issueWith(found, {
                    standing: IssueInProgress.make({}),
                    changedAt: yield* DateTime.now,
                  }),
                ],
              }
            }),
            save: ({ updates }) => persistAll(updates),
            apply: ({ planWriter, updates }) => publishAll(updates).pipe(Effect.as(planWriter)),
          })
        }),
        followPullRequests: Effect.fn("Issues.followPullRequests")(function* (found) {
          yield* issuesLock.step({
            check: Effect.gen(function* () {
              const changedAt = yield* DateTime.now

              return (yield* SubscriptionRef.get(issues)).flatMap((issue) => {
                const ofIssue = found.filter(
                  ({ leadId, number, pullRequest }) =>
                    leadId === issue.leadId &&
                    (number === issue.number ||
                      issue.pullRequests.some((ref) => sameReference(ref, pullRequest))),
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
