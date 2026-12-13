import {
  type CheckedClaim,
  type Image,
  NoReport,
  PictureId,
  Report,
  type ReportInput,
  ReportWritten,
  ThreadError,
  type ThreadNotFound,
  ThreadReport,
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
import type { Mutable } from "effect/Types"
import { SqlClient, type SqlError } from "effect/sql"
import { randomUUID } from "node:crypto"
import type { ThreadHead } from "./agentHost/protocol"
import { Threads } from "./Threads"

export class ReportRefused extends Schema.TaggedError<ReportRefused>()("ReportRefused", {
  message: Schema.String,
}) {}

const withPictureIds = (
  { before, after, ...claim }: ReportInput["checked"][number],
  idOf: (path: string) => PictureId | undefined,
): CheckedClaim => {
  const stored: Mutable<CheckedClaim> = claim
  const beforeId = before === undefined ? undefined : idOf(before)
  const afterId = after === undefined ? undefined : idOf(after)

  if (beforeId !== undefined) stored.before = beforeId

  if (afterId !== undefined) stored.after = afterId

  return stored
}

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

const sameStandings = Schema.toEquivalence(Schema.ReadonlyMap(Schema.String, ThreadReport))

const sameStanding = Schema.toEquivalence(Schema.NullOr(ThreadReport))

const ReportJson = Schema.fromJsonString(Report)

const decodeReports = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ thread_id: Schema.String, report: ReportJson })),
)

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

      const readPicture = (threadId: string, path: string) =>
        threads.file(threadId, path).pipe(
          Effect.flatMap((file) =>
            Predicate.isTagged(file, "ImageFile") && file.mediaType === "image/png"
              ? Effect.succeed(Buffer.from(file.data, "base64"))
              : Effect.fail(
                  new ReportRefused({
                    message: Predicate.isTagged(file, "FileTooLarge")
                      ? `${path} is too large to attach.`
                      : `${path} isn't a PNG picture. Attach PNG files you saved in .glass/.`,
                  }),
                ),
          ),
        )

      const write = Effect.fn("Reports.write")(function* (threadId: string, input: ReportInput) {
        const listed = yield* threads.watch().pipe(Stream.runHead)

        const thread = Option.getOrElse(listed, () => []).find(({ id }) => id === threadId)

        if (thread?.forReview)
          return yield* new ReportRefused({
            message: "A review Thread writes no Report: it reviews a PR and changes no files.",
          })

        const paths = [
          ...new Set(
            input.checked
              .flatMap(({ before, after }) => [before, after])
              .filter(Predicate.isNotUndefined),
          ),
        ]

        const [read, head] = yield* Effect.all(
          [
            Effect.forEach(
              paths,
              (path) =>
                readPicture(threadId, path).pipe(
                  Effect.map((png) => [path, { id: PictureId.make(randomUUID()), png }] as const),
                ),
              { concurrency: 4 },
            ),
            threads.followBranch(threadId),
          ],
          { concurrency: "unbounded" },
        )

        const pictures = new Map(read)

        const idOf = (path: string) => pictures.get(path)?.id

        if (Option.isNone(head))
          return yield* new ReportRefused({
            message: "Glass couldn't reach your Thread's folder to read its branch. Try again.",
          })

        const report = new Report({
          ...input,
          checked: input.checked.map((claim) => withPictureIds(claim, idOf)),
          commit: head.value.commit,
          writtenAt: yield* DateTime.now,
        })

        const encoded = yield* encodeReport(report).pipe(Effect.orDie)

        yield* Effect.gen(function* () {
          yield* sql`
            INSERT INTO thread_report ${sql.insert({ thread_id: threadId, report: encoded })}
            ON CONFLICT (thread_id) DO UPDATE SET report = excluded.report
          `

          if (thread?.startedBy == null)
            yield* sql`DELETE FROM thread_picture WHERE thread_id = ${threadId}`

          if (pictures.size > 0)
            yield* sql`
              INSERT INTO thread_picture ${sql.insert(
                [...pictures.values()].map(({ id, png }) => ({ id, thread_id: threadId, png })),
              )}
            `
        }).pipe(sql.withTransaction, Effect.catchTag("SqlError", storageFailure))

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
