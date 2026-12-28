import {
  Array as Arr,
  type Cause,
  Data,
  Effect,
  FileSystem,
  Predicate,
  Result,
  Schedule,
  Scope,
} from "effect"
import { SqlClient } from "effect/sql"
import { randomUUID } from "node:crypto"
import { lstat, readdir } from "node:fs/promises"
import { join, parse } from "node:path"
import { warn } from "./diagnosticLog"
import { removeFolder as removeWithRetries } from "./removeFolder"
import { WriteLock } from "./writeLock"

const deletingLock = WriteLock.keyed("removedFolders.deleting")

const deletingKey = "removed"

const DELETES_AT_ONCE = 2

const remove = (path: string) => Effect.tryPromise(() => removeWithRetries(path, 10))

// WARNING: rm on a full folder queues every file at once, which stalls the backend's other file work, and Electron's rmSync empties what a junction points at.
const deleteTree = (folder: string): Effect.Effect<void, Cause.UnknownError> =>
  Effect.gen(function* () {
    const entries = yield* Effect.tryPromise(() => readdir(folder, { withFileTypes: true }))

    const [folders, files] = Arr.partition(entries, (entry) => {
      const path = join(folder, entry.name)

      return entry.isDirectory() ? Result.succeed(path) : Result.fail(path)
    })

    yield* Effect.forEach(files, remove, { concurrency: DELETES_AT_ONCE, discard: true })
    yield* Effect.forEach(folders, deleteTree, { concurrency: 1, discard: true })
    yield* remove(folder)
  })

const deleteFolder = Effect.fnUntraced(function* (folder: string) {
  const isFolder = yield* Effect.tryPromise(() => lstat(folder)).pipe(
    Effect.map((stats) => stats.isDirectory()),
    Effect.orElseSucceed(() => false),
  )

  yield* isFolder ? deleteTree(folder) : remove(folder)
})

export class DriveUnreachable extends Data.TaggedError("DriveUnreachable")<{
  readonly root: string
  readonly cause: unknown
}> {}

export class FolderInUse extends Data.TaggedError("FolderInUse")<{
  readonly folder: string
  readonly cause: unknown
}> {}

const isBusy = ({ cause }: Cause.UnknownError) =>
  Predicate.hasProperty(cause, "code") && cause.code === "EBUSY"

export const requireDrive = (fs: FileSystem.FileSystem, path: string) => {
  const { root } = parse(path)

  return fs.access(root).pipe(Effect.mapError((cause) => new DriveUnreachable({ root, cause })))
}

export const folderRemover = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const sql = yield* SqlClient.SqlClient
  const scope = yield* Scope.Scope

  const deleteSaved = (path: string) =>
    requireDrive(fs, path).pipe(
      Effect.andThen(deleteFolder(path)),
      Effect.andThen(sql`DELETE FROM removed_folder WHERE path = ${path}`),
      Effect.catch((cause) => warn("Couldn't delete a removed folder", cause)),
    )

  const deleteInBackground = (paths: ReadonlyArray<string>) =>
    Effect.forEach(paths, deleteSaved, { concurrency: 1, discard: true }).pipe(
      (deleting) => deletingLock.exclusive(deletingKey, deleting),
      Effect.forkIn(scope),
    )

  yield* sql<{ path: string }>`SELECT path FROM removed_folder`.pipe(
    Effect.flatMap((saved) => deleteInBackground(saved.map(({ path }) => path))),
    Effect.catch((cause) => warn("Couldn't read the removed folders", cause)),
  )

  return Effect.fnUntraced(function* (folder: string) {
    const removed = `${folder}.removed-${randomUUID().slice(0, 8)}`

    yield* requireDrive(fs, folder)
    yield* sql`INSERT INTO removed_folder (path) VALUES (${removed})`

    yield* fs.rename(folder, removed).pipe(
      Effect.retry({
        while: ({ reason }) => !Predicate.isTagged(reason, "NotFound"),
        schedule: Schedule.spaced("100 millis"),
        times: 20,
      }),
      Effect.catch(() =>
        deleteFolder(folder).pipe(
          Effect.mapError((failure) =>
            isBusy(failure) ? new FolderInUse({ folder, cause: failure.cause }) : failure,
          ),
        ),
      ),
    )

    yield* deleteInBackground([removed])
  })
})
