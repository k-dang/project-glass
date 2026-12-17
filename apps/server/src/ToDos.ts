import {
  type Activity,
  ActivityToDo,
  type Image,
  ImageMediaType,
  type ToDoImageSize,
  type ToDoImageUpload,
  ToDo,
  ToDoAdded,
  ToDoDone,
  ToDoError,
  ToDoImage,
} from "@glass/contracts"
import {
  Context,
  DateTime,
  Effect,
  FileSystem,
  Layer,
  Result,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect"
import { Base64 } from "effect/encoding"
import { SqlClient, type SqlError } from "effect/sql"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { ActivityLog } from "./ActivityLog"
import { ServerConfig } from "./ServerConfig"
import { storedOr } from "./storedOr"
import { WriteLock } from "./writeLock"
import { annotateUnit } from "./wideEvents"

const REMOVES_AT_ONCE = 4

const decodeRows = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      id: Schema.Int,
      title: Schema.String,
      notes: Schema.String,
      done: Schema.BooleanFromBit,
      images: Schema.fromJsonString(Schema.Array(ToDoImage)),
    }),
  ),
)

const decodeChanged = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ id: Schema.Int, title: Schema.String })),
)

const decodeNames = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ file_name: Schema.String })),
)

const decodeImageRow = Schema.decodeUnknownEffect(
  Schema.Struct({
    file_name: Schema.String,
    media_type: Schema.String,
    thumbnail_type: Schema.String,
  }),
)

const decodeMediaType = Schema.decodeUnknownEffect(ImageMediaType)

const saveFailed = () => new ToDoError({ message: "Couldn't save your to-do. Try again." })

const saved = storedOr(saveFailed)

const loaded = storedOr(() => new ToDoError({ message: "Couldn't load your to-dos. Try again." }))

const openFailed = () => new ToDoError({ message: "Couldn't open that image. Try again." })

const opened = storedOr(openFailed)

const writes = WriteLock.keyed("ToDos")

const decodeBytes = (encoded: string) => {
  const decoded = Base64.decode(encoded)

  return Result.isFailure(decoded) ? Effect.fail(saveFailed()) : Effect.succeed(decoded.success)
}

type Save = Effect.Effect<{ id: number; savedImages: number }, ToDoError>

type ToDoList = Effect.Effect<ReadonlyArray<ToDo>, ToDoError>

export const LinkedCompletion = Schema.Struct({
  threadId: Schema.String,
  completedAt: Schema.DateTimeUtc,
})

export type LinkedCompletion = typeof LinkedCompletion.Type

export class ToDos extends Context.Service<
  ToDos,
  {
    readonly list: () => ToDoList
    readonly watch: () => Stream.Stream<ReadonlyArray<ToDo>, ToDoError>
    readonly add: (title: string, notes: string, images: ReadonlyArray<ToDoImageUpload>) => Save
    readonly edit: (id: number, title: string, notes: string) => Effect.Effect<void, ToDoError>
    readonly setDone: (id: number, done: boolean) => Effect.Effect<void, ToDoError>
    readonly remove: (id: number) => Effect.Effect<void, ToDoError>
    readonly attach: (id: number, images: ReadonlyArray<ToDoImageUpload>) => Save
    readonly removeImage: (id: number) => Effect.Effect<void, ToDoError>
    readonly readImage: (id: number, size: ToDoImageSize) => Effect.Effect<Image, ToDoError>
    readonly linkThread: (
      threadId: string,
      toDoIds: ReadonlyArray<number>,
    ) => Effect.Effect<void, SqlError.SqlError>
    readonly unlinkThread: (threadId: string) => Effect.Effect<void, SqlError.SqlError>
    readonly completeLinked: (
      completions: ReadonlyArray<LinkedCompletion>,
    ) => Effect.Effect<void, ToDoError>
  }
>()("@glass/server/ToDos") {
  static readonly layer = Layer.effect(
    ToDos,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const activityLog = yield* ActivityLog
      const fs = yield* FileSystem.FileSystem
      const { dataDirectory } = yield* ServerConfig
      const directory = join(dataDirectory, "to-do-images")
      const now = DateTime.now.pipe(Effect.map(DateTime.formatIso))
      const imagePath = (fileName: string) => join(directory, fileName)
      const thumbnailPath = (fileName: string) => join(directory, `${fileName}.thumb`)

      const read = Effect.gen(function* () {
        const rows = yield* sql`
          SELECT
            id,
            title,
            notes,
            completed_at IS NOT NULL AS done,
            COALESCE(
              (
                SELECT json_group_array(
                  json_object('id', image.id, 'mediaType', image.media_type)
                )
                FROM (
                  SELECT id, media_type
                  FROM to_do_image
                  WHERE to_do_id = to_do.id
                  ORDER BY id
                ) AS image
              ),
              '[]'
            ) AS images
          FROM to_do
          ORDER BY done, completed_at DESC, id
        `

        return (yield* decodeRows(rows)).map((row) => new ToDo(row))
      })

      const list = read.pipe(loaded("load the to-dos"))

      const changes = yield* SubscriptionRef.make(0)
      const publish = SubscriptionRef.update(changes, (version) => version + 1)

      const commit = <A, E>(save: Effect.Effect<A, E>) =>
        writes.step("list", {
          check: Effect.void,
          save: () => save,
          apply: (_, result) => publish.pipe(Effect.as(result)),
        })

      const change = <E>(statement: Effect.Effect<unknown, E>) =>
        commit(statement.pipe(saved("save a to-do"), Effect.asVoid))

      const record = <E, R>(
        statement: Effect.Effect<ReadonlyArray<unknown>, E, R>,
        activity: (toDo: ActivityToDo) => Activity,
      ) =>
        statement.pipe(
          Effect.flatMap(decodeChanged),
          saved("save a to-do"),
          Effect.tap(
            Effect.forEach((changed) => activityLog.record(activity(new ActivityToDo(changed))), {
              concurrency: 1,
            }),
          ),
        )

      const deletePaths = (paths: ReadonlyArray<string>) =>
        Effect.forEach(paths, (path) => fs.remove(path, { force: true }).pipe(Effect.ignore), {
          concurrency: REMOVES_AT_ONCE,
          discard: true,
        })

      const writeBytes = (path: string, bytes: Uint8Array, written: Array<string>) =>
        Effect.gen(function* () {
          yield* fs.makeDirectory(directory, { recursive: true })
          const temporary = `${path}.${randomUUID()}.tmp`
          written.push(temporary)
          yield* fs.writeFile(temporary, bytes, { mode: 0o600 })
          yield* fs.rename(temporary, path)
          written.push(path)
        }).pipe(Effect.uninterruptible)

      const storeImage = Effect.fnUntraced(function* (id: number, image: ToDoImageUpload) {
        const bytes = yield* decodeBytes(image.data)
        const thumbnail = yield* decodeBytes(image.thumbnail)
        const fileName = randomUUID()
        const written: Array<string> = []
        const createdAt = yield* now

        yield* Effect.gen(function* () {
          yield* writeBytes(imagePath(fileName), bytes, written)
          yield* writeBytes(thumbnailPath(fileName), thumbnail, written)
          yield* sql`
            INSERT INTO to_do_image ${sql.insert({
              to_do_id: id,
              file_name: fileName,
              media_type: image.mediaType,
              thumbnail_type: image.thumbnailMediaType,
              created_at: createdAt,
            })}
          `
        }).pipe(
          Effect.onError(() => deletePaths(written)),
          saved("save a to-do image"),
        )
      })

      const saveImages = Effect.fnUntraced(function* (
        id: number,
        images: ReadonlyArray<ToDoImageUpload>,
      ) {
        let savedImages = 0

        for (const image of images) {
          if (Result.isFailure(yield* Effect.result(storeImage(id, image)))) break
          savedImages++
        }

        return { id, savedImages }
      })

      const forgetImages = (names: ReadonlyArray<string>) =>
        deletePaths(names.flatMap((name) => [imagePath(name), thumbnailPath(name)]))

      const sweepImages = fs.readDirectory(directory).pipe(
        Effect.orElseSucceed(() => []),
        Effect.flatMap((names) =>
          Effect.gen(function* () {
            const rows = yield* decodeNames(yield* sql`SELECT file_name FROM to_do_image`)
            const live = new Set(rows.flatMap(({ file_name }) => [file_name, `${file_name}.thumb`]))

            yield* deletePaths(
              names.filter((name) => !live.has(name)).map((name) => imagePath(name)),
            )
          }),
        ),
        Effect.ignore,
      )

      yield* sweepImages

      return ToDos.of({
        list: Effect.fn("ToDos.list")(() => list),
        watch: () => SubscriptionRef.changes(changes).pipe(Stream.mapEffect(() => list)),
        add: Effect.fn("ToDos.add")(function* (title, notes, images) {
          return yield* commit(
            Effect.gen(function* () {
              const createdAt = yield* now

              const [created] = yield* record(
                sql`INSERT INTO to_do ${sql.insert({ title, notes, created_at: createdAt })} RETURNING id, title`,
                (toDo) => ToDoAdded.make({ toDo }),
              )

              if (created === undefined) return yield* saveFailed()

              return yield* saveImages(created.id, images)
            }),
          )
        }),
        edit: Effect.fn("ToDos.edit")((id, title, notes) =>
          change(sql`UPDATE to_do SET ${sql.update({ title, notes })} WHERE id = ${id}`),
        ),
        setDone: Effect.fn("ToDos.setDone")(function* (id, done) {
          if (!done)
            return yield* change(sql`UPDATE to_do SET completed_at = NULL WHERE id = ${id}`)

          const completedAt = yield* now

          return yield* commit(
            record(
              sql.withTransaction(
                Effect.gen(function* () {
                  const finished = yield* sql`
                  UPDATE to_do SET completed_at = ${completedAt}
                  WHERE id = ${id} AND completed_at IS NULL
                  RETURNING id, title
                `

                  yield* sql`DELETE FROM thread_to_do WHERE to_do_id = ${id}`

                  return finished
                }),
              ),
              (toDo) => ToDoDone.make({ toDo }),
            ).pipe(Effect.asVoid),
          )
        }),
        remove: Effect.fn("ToDos.remove")((id) =>
          change(
            Effect.gen(function* () {
              const names = yield* sql.withTransaction(
                Effect.gen(function* () {
                  const rows = yield* decodeNames(
                    yield* sql`SELECT file_name FROM to_do_image WHERE to_do_id = ${id}`,
                  )

                  yield* sql`DELETE FROM to_do_image WHERE to_do_id = ${id}`
                  yield* sql`DELETE FROM thread_to_do WHERE to_do_id = ${id}`
                  yield* sql`DELETE FROM to_do WHERE id = ${id}`

                  return rows
                }),
              )

              yield* forgetImages(names.map(({ file_name }) => file_name))
            }),
          ),
        ),
        attach: Effect.fn("ToDos.attach")(function* (id, images) {
          return yield* commit(
            Effect.gen(function* () {
              const found = yield* sql`SELECT id FROM to_do WHERE id = ${id}`.pipe(
                saved("find a to-do"),
              )

              if (found.length === 0) return yield* saveFailed()

              return yield* saveImages(id, images)
            }),
          )
        }),
        removeImage: Effect.fn("ToDos.removeImage")((id) =>
          change(
            Effect.gen(function* () {
              const names = yield* sql.withTransaction(
                Effect.gen(function* () {
                  const rows = yield* decodeNames(
                    yield* sql`SELECT file_name FROM to_do_image WHERE id = ${id}`,
                  )

                  yield* sql`DELETE FROM to_do_image WHERE id = ${id}`

                  return rows
                }),
              )

              yield* forgetImages(names.map(({ file_name }) => file_name))
            }),
          ),
        ),
        readImage: Effect.fn("ToDos.readImage")(function* (id, size) {
          const rows = yield* sql<{
            file_name: string
            media_type: string
            thumbnail_type: string
          }>`
            SELECT file_name, media_type, thumbnail_type FROM to_do_image WHERE id = ${id}
          `

          const row = rows[0]

          if (row === undefined) return yield* Effect.fail(openFailed())

          const image = yield* decodeImageRow(row)
          const path = size === "full" ? imagePath(image.file_name) : thumbnailPath(image.file_name)

          const bytes = yield* fs.readFile(path)

          const mediaType = yield* decodeMediaType(
            size === "full" ? image.media_type : image.thumbnail_type,
          )

          return { mediaType, data: Base64.encode(bytes) }
        }, opened("open a to-do image")),
        linkThread: Effect.fn("ToDos.linkThread")(function* (threadId, toDoIds) {
          const linkedAt = yield* now

          yield* sql`
            INSERT INTO thread_to_do (thread_id, to_do_id, linked_at)
            SELECT ${threadId}, id, ${linkedAt} FROM to_do
            WHERE completed_at IS NULL AND ${sql.in("id", toDoIds)}
          `
        }),
        unlinkThread: Effect.fn("ToDos.unlinkThread")(function* (threadId) {
          yield* sql`DELETE FROM thread_to_do WHERE thread_id = ${threadId}`
        }),
        completeLinked: Effect.fn("ToDos.completeLinked")(function* (completions) {
          const done = yield* record(
            sql.withTransaction(
              Effect.forEach(
                completions,
                ({ threadId, completedAt }) => {
                  const at = DateTime.formatIso(completedAt)

                  return sql`
                  UPDATE to_do SET completed_at = ${at}
                  WHERE completed_at IS NULL AND id IN (
                    SELECT to_do_id FROM thread_to_do
                    WHERE thread_id = ${threadId} AND linked_at < ${at}
                  )
                  RETURNING id, title
                `.pipe(
                    Effect.tap(
                      () => sql`
                      DELETE FROM thread_to_do
                      WHERE thread_id = ${threadId} AND linked_at < ${at}
                    `,
                    ),
                  )
                },
                { concurrency: 1 },
              ).pipe(Effect.map((rows) => rows.flat())),
            ),
            (toDo) => ToDoDone.make({ toDo }),
          )

          yield* annotateUnit({ to_dos_done: done.length })

          if (done.length > 0) yield* publish
        }),
      })
    }),
  )
}
