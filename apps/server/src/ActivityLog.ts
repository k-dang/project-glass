import {
  Activity,
  ACTIVITY_CHART_DAYS,
  ActivityDay,
  ActivityLogError,
  ActivityPage,
  LoggedActivity,
  PullRequestRef,
  Revision,
} from "@glass/contracts"
import { Context, DateTime, Effect, Layer, Option, Schema, Stream, SubscriptionRef } from "effect"
import { SqlClient } from "effect/sql"
import { GitHubClient } from "./github/GitHubClient"
import { warn } from "./diagnosticLog"

const encodeActivity = Schema.encodeEffect(Schema.fromJsonString(Activity))

const decodeReferences = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ ref: Schema.fromJsonString(PullRequestRef) })),
)

const encodeReference = Schema.encodeEffect(Schema.fromJsonString(PullRequestRef))

const decodeLook = Schema.decodeUnknownEffect(
  Schema.Struct({
    lookedAt: Schema.DateTimeUtcFromString,
    revision: Schema.fromJsonString(Revision),
    lookedAtThisRevision: Schema.BooleanFromBit,
  }),
)

type Look = Effect.Success<ReturnType<typeof decodeLook>>

const decodeDays = Schema.decodeUnknownEffect(Schema.Array(ActivityDay))

const decodeLogged = Schema.decodeUnknownEffect(
  Schema.Struct({ ...LoggedActivity.fields, activity: Schema.fromJsonString(Activity) }),
)

export class ActivityLog extends Context.Service<
  ActivityLog,
  {
    readonly record: (activity: Activity) => Effect.Effect<void>
    readonly changes: Stream.Stream<number>
    readonly touchedPullRequests: (
      login: string,
    ) => Effect.Effect<ReadonlyArray<PullRequestRef>, ActivityLogError>
    readonly lastLook: (
      login: string,
      pullRequest: PullRequestRef,
      head: string,
    ) => Effect.Effect<Option.Option<Look>, ActivityLogError>
    readonly list: (
      login: string,
      limit: number,
      beforeId?: number,
    ) => Effect.Effect<ActivityPage, ActivityLogError>
    readonly dailyCounts: (
      login: string,
      now: DateTime.Utc,
    ) => Effect.Effect<ReadonlyArray<ActivityDay>, ActivityLogError>
  }
>()("@glass/server/ActivityLog") {
  static readonly layer = Layer.effect(
    ActivityLog,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const github = yield* GitHubClient
      const writes = yield* SubscriptionRef.make(0)

      const record = Effect.fn("ActivityLog.record")(
        function* (activity: Activity) {
          const occurredAt = DateTime.formatIso(yield* DateTime.now)
          const login = (yield* github.knownViewer).login
          const payload = yield* encodeActivity(activity)

          yield* sql`INSERT INTO activity ${sql.insert({
            kind: activity._tag,
            payload,
            occurred_at: occurredAt,
            login,
          })}`
        },
        Effect.catch((cause) => warn("Couldn't record an Activity", cause)),
        Effect.ensuring(SubscriptionRef.update(writes, (count) => count + 1)),
      )

      const touchedPullRequests = Effect.fn("ActivityLog.touchedPullRequests")(
        function* (viewer: string) {
          const rows = yield* sql`
            SELECT DISTINCT json_extract(payload, '$.pullRequest.ref') AS ref
            FROM activity
            WHERE lower(login) = lower(${viewer})
              AND json_extract(payload, '$.pullRequest.ref') IS NOT NULL
          `

          const references = yield* decodeReferences(rows)

          return references.map(({ ref }) => ref)
        },
        Effect.tapError((cause) => warn("Couldn't read the touched PRs", cause)),
        Effect.mapError(
          () =>
            new ActivityLogError({
              message: "Couldn't load the PRs you've touched in Glass. Try again.",
            }),
        ),
      )

      const lastLook = Effect.fn("ActivityLog.lastLook")(
        function* (viewer: string, pullRequest: PullRequestRef, head: string) {
          const ref = yield* encodeReference(pullRequest)

          const revisionHead = sql`json_extract(payload, '$.pullRequest.revision.head')`

          const looks = sql`
            FROM activity
            WHERE lower(login) = lower(${viewer})
              AND json_extract(payload, '$.pullRequest.ref') = ${ref}
              AND kind IN ('FileViewed', 'ReviewSubmitted')
          `

          const rows = yield* sql`
            SELECT
              occurred_at AS lookedAt,
              json_extract(payload, '$.pullRequest.revision') AS revision,
              EXISTS (SELECT 1 ${looks} AND ${revisionHead} = ${head}) AS lookedAtThisRevision
            ${looks} AND ${revisionHead} <> ${head}
            ORDER BY id DESC
            LIMIT 1
          `

          const [row] = rows

          return row === undefined ? Option.none() : Option.some(yield* decodeLook(row))
        },
        Effect.tapError((cause) => warn("Couldn't read when you last looked at a PR", cause)),
        Effect.mapError(
          () =>
            new ActivityLogError({
              message: "Couldn't load when you last looked at this PR. Try again.",
            }),
        ),
      )

      const list = Effect.fn("ActivityLog.list")(
        function* (viewer: string, limit: number, beforeId?: number) {
          const rows = yield* sql<{ readonly id: number }>`
            SELECT id, occurred_at AS occurredAt, payload AS activity
            FROM activity
            WHERE lower(login) = lower(${viewer})
            ${beforeId === undefined ? sql`` : sql`AND id < ${beforeId}`}
            ORDER BY id DESC
            LIMIT ${limit + 1}
          `

          const scanned = rows.slice(0, limit)

          const logged = yield* Effect.forEach(
            scanned,
            (row) =>
              decodeLogged(row).pipe(
                Effect.map((decoded) => Option.some(new LoggedActivity(decoded))),
                Effect.catch((cause) =>
                  warn("Skipped an unreadable Activity", cause).pipe(Effect.as(Option.none())),
                ),
              ),
            { concurrency: 1 },
          )

          return new ActivityPage({
            activities: logged.flatMap(Option.toArray),
            viewer,
            nextBeforeId: rows.length > limit ? (scanned.at(-1)?.id ?? null) : null,
          })
        },
        Effect.tapError((cause) => warn("Couldn't read the Activity log", cause)),
        Effect.mapError(
          () => new ActivityLogError({ message: "Couldn't load your Activity log. Try again." }),
        ),
      )

      const dailyCounts = Effect.fn("ActivityLog.dailyCounts")(
        function* (viewer: string, now: DateTime.Utc) {
          const today = DateTime.toDate(now)

          const midnight = (offset: number) =>
            new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset)

          const days = Array.from({ length: ACTIVITY_CHART_DAYS }, (_, index) => {
            const offset = index + 1 - ACTIVITY_CHART_DAYS
            const start = midnight(offset)

            return sql`(${start.getTime()}, ${start.toISOString()}, ${midnight(offset + 1).toISOString()})`
          })

          const count = (kind: Activity["_tag"]) => sql`(
            SELECT count(*) FROM activity
            WHERE lower(login) = lower(${viewer}) AND kind = ${kind}
              AND occurred_at >= start AND occurred_at < end
          )`

          const rows = yield* sql`
            WITH days(day, start, end) AS (VALUES ${sql.csv(days)})
            SELECT day,
              ${count("ReviewSubmitted")} AS ReviewSubmitted,
              ${count("ReplySent")} AS ReplySent,
              ${count("ThreadStarted")} AS ThreadStarted,
              ${count("ToDoDone")} AS ToDoDone
            FROM days
            ORDER BY day
          `

          return yield* decodeDays(rows)
        },
        Effect.tapError((cause) => warn("Couldn't read daily Activity counts", cause)),
        Effect.mapError(
          () => new ActivityLogError({ message: "Couldn't load your Activity. Try again." }),
        ),
      )

      return ActivityLog.of({
        record,
        changes: SubscriptionRef.changes(writes),
        touchedPullRequests,
        lastLook,
        list,
        dailyCounts,
      })
    }),
  )
}
