import {
  type CheckedClaim,
  type Image,
  NoReport,
  picturesOf,
  Report,
  type ReportInput,
  ReportWritten,
  ThreadError,
  type ThreadNotFound,
  ThreadReport,
} from "@glass/contracts"
import { Context, DateTime, Effect, Layer, Option, Schema, Stream, SubscriptionRef } from "effect"
import { SqlClient, type SqlError } from "effect/sql"
import { randomUUID } from "node:crypto"
import type { ThreadHead } from "./agentHost/protocol"
import { Threads } from "./Threads"

export class ReportRefused extends Schema.TaggedError<ReportRefused>()("ReportRefused", {
  message: Schema.String,
}) {}

export const standingOf = (
  report: Report | undefined,
  head: ThreadHead | null,
): ThreadReport | null => {
  if (report !== undefined)
    return ReportWritten.make({
      report,
      outdated: head !== null && head.commit !== report.commit,
    })

  return head?.changed === true ? NoReport.make({}) : null
}

const UNATTACHED_KEPT = 20

const pictureIds = (checked: ReadonlyArray<CheckedClaim>) =>
  checked.flatMap((claim) => picturesOf(claim).map(({ id }) => id))

const sameStandings = Schema.toEquivalence(Schema.ReadonlyMap(Schema.String, ThreadReport))

const sameStanding = Schema.toEquivalence(Schema.NullOr(ThreadReport))

const ReportJson = Schema.fromJsonString(Report)

const decodeReports = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ thread_id: Schema.String, report: ReportJson })),
)

const decodeIds = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ id: Schema.String })))

const decodePictures = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ png: Schema.Uint8Array })),
)

const encodeReport = Schema.encodeEffect(ReportJson)

const storageFailure = (cause: SqlError.SqlError | Schema.SchemaError) =>
  Effect.logWarning("Couldn't read or save a Report", cause).pipe(
    Effect.andThen(
      Effect.fail(new ThreadError({ message: "Couldn't read or save the Report. Try again." })),
    ),
  )

export class Reports extends Context.Service<
  Reports,
  {
    readonly keepPicture: (threadId: string, png: Uint8Array) => Effect.Effect<string, ThreadError>
    readonly write: (
      threadId: string,
      input: ReportInput,
    ) => Effect.Effect<
      { readonly report: Report; readonly replaced: boolean },
      ReportRefused | ThreadNotFound | ThreadError
    >
    readonly picture: (id: string) => Effect.Effect<Image, ThreadError>
    readonly watch: () => Stream.Stream<ReadonlyMap<string, ThreadReport>>
    readonly watchThread: (threadId: string) => Stream.Stream<ThreadReport | null>
    readonly standing: (threadId: string) => Effect.Effect<ThreadReport | null>
  }
>()("@glass/server/Reports") {
  static readonly layer = Layer.effect(
    Reports,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const threads = yield* Threads

      const loaded = yield* sql`SELECT thread_id, report FROM thread_report`.pipe(
        Effect.flatMap(decodeReports),
        Effect.orDie,
      )

      const reports = yield* SubscriptionRef.make<ReadonlyMap<string, Report>>(
        new Map(loaded.map(({ thread_id, report }) => [thread_id, report])),
      )

      yield* threads.heads().pipe(
        Stream.runForEach((heads) =>
          SubscriptionRef.update(reports, (all) =>
            [...all.keys()].every((threadId) => heads.has(threadId))
              ? all
              : new Map([...all].filter(([threadId]) => heads.has(threadId))),
          ),
        ),
        Effect.forkScoped,
      )

      const standings = Stream.zipLatest(SubscriptionRef.changes(reports), threads.heads()).pipe(
        Stream.map(
          ([written, heads]) =>
            new Map(
              [...heads].flatMap(([threadId, head]) => {
                const standing = standingOf(written.get(threadId), head)

                return standing === null ? [] : [[threadId, standing] as const]
              }),
            ),
        ),
        Stream.changesWith(sameStandings),
      )

      const write = Effect.fn("Reports.write")(function* (threadId: string, input: ReportInput) {
        const listed = yield* threads.watch().pipe(Stream.runHead)

        if (
          Option.getOrElse(listed, () => []).find(({ id }) => id === threadId)?.forReview === true
        )
          return yield* new ReportRefused({
            message: "A review Thread writes no Report: it reviews a PR and changes no files.",
          })

        const attached = pictureIds(input.checked)

        const head = yield* threads.followBranch(threadId)

        if (Option.isNone(head))
          return yield* new ReportRefused({
            message: "Glass couldn't reach your Thread's folder to read its branch. Try again.",
          })

        const report = new Report({
          ...input,
          commit: head.value.commit,
          writtenAt: yield* DateTime.now,
        })

        const encoded = yield* encodeReport(report).pipe(Effect.orDie)

        yield* Effect.gen(function* () {
          const keptPictures = new Set(
            (yield* sql`SELECT id FROM thread_picture WHERE thread_id = ${threadId}`.pipe(
              Effect.flatMap(decodeIds),
            )).map(({ id }) => id),
          )

          const unknown = attached.filter((id) => !keptPictures.has(id))

          if (unknown.length > 0)
            yield* new ReportRefused({
              message: `Glass keeps no picture of yours with the id ${unknown.join(", ")}. Attach only ids from the last ${UNATTACHED_KEPT} pictures screenshot_browser returned since your last Report, or ones that Report attached.`,
            })

          yield* sql`
            INSERT INTO thread_report ${sql.insert({ thread_id: threadId, report: encoded })}
            ON CONFLICT (thread_id) DO UPDATE SET report = excluded.report
          `
          yield* attached.length === 0
            ? sql`DELETE FROM thread_picture WHERE thread_id = ${threadId}`
            : sql`
                DELETE FROM thread_picture
                WHERE thread_id = ${threadId} AND id NOT IN ${sql.in(attached)}
              `
        }).pipe(
          sql.withTransaction,
          Effect.catchTags({ SqlError: storageFailure, SchemaError: storageFailure }),
        )

        const replaced = yield* SubscriptionRef.modify(reports, (all) => [
          all.has(threadId),
          new Map(all).set(threadId, report),
        ])

        return { report, replaced }
      })

      const readBranch = (threadId: string) =>
        threads
          .refreshBranch(threadId)
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Couldn't read a Thread's branch", cause),
            ),
          )

      return Reports.of({
        keepPicture: Effect.fn("Reports.keepPicture")(function* (threadId, png) {
          const id = randomUUID()

          yield* Effect.gen(function* () {
            const [saved] = yield* sql`
              SELECT thread_id, report FROM thread_report WHERE thread_id = ${threadId}
            `.pipe(Effect.flatMap(decodeReports))

            const attached = new Set(saved === undefined ? [] : pictureIds(saved.report.checked))

            yield* sql`
              INSERT INTO thread_picture ${sql.insert({ id, thread_id: threadId, png })}
            `

            const kept = yield* sql`
              SELECT id FROM thread_picture WHERE thread_id = ${threadId} ORDER BY rowid DESC
            `.pipe(Effect.flatMap(decodeIds))

            const dropped = kept
              .filter((picture) => !attached.has(picture.id))
              .slice(UNATTACHED_KEPT)
              .map((picture) => picture.id)

            if (dropped.length > 0)
              yield* sql`DELETE FROM thread_picture WHERE id IN ${sql.in(dropped)}`
          }).pipe(
            sql.withTransaction,
            Effect.catchTags({ SqlError: storageFailure, SchemaError: storageFailure }),
          )

          return id
        }),
        write,
        picture: Effect.fn("Reports.picture")(function* (id) {
          const [found] = yield* sql`SELECT png FROM thread_picture WHERE id = ${id}`.pipe(
            Effect.flatMap(decodePictures),
            Effect.catchTags({ SqlError: storageFailure, SchemaError: storageFailure }),
          )

          if (found === undefined)
            return yield* new ThreadError({ message: "Glass no longer keeps that picture." })

          return {
            mediaType: "image/png" as const,
            data: Buffer.from(found.png).toString("base64"),
          }
        }),
        watch: () => standings,
        watchThread: (threadId) =>
          Stream.merge(standings, Stream.fromEffect(readBranch(threadId)).pipe(Stream.drain)).pipe(
            Stream.map((all) => all.get(threadId) ?? null),
            Stream.changesWith(sameStanding),
          ),
        standing: (threadId) =>
          standings.pipe(
            Stream.runHead,
            Effect.map((all) => Option.getOrUndefined(all)?.get(threadId) ?? null),
          ),
      })
    }),
  )
}
