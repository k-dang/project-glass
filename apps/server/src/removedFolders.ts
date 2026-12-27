import {
  Array as Arr,
  type Cause,
  Effect,
  FileSystem,
  Predicate,
  Result,
  Schedule,
  Scope,
} from "effect"
import { lstat, readdir } from "node:fs/promises"
import { join } from "node:path"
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

const deleteRemoved = (path: string) =>
  deleteFolder(path).pipe(Effect.catch((cause) => warn("Couldn't delete a removed folder", cause)))

export const folderRemover = Effect.fnUntraced(function* (leftovers: ReadonlyArray<string>) {
  const fs = yield* FileSystem.FileSystem
  const scope = yield* Scope.Scope

  const deleteInBackground = (directory: string) =>
    fs.readDirectory(directory).pipe(
      Effect.orElseSucceed(Arr.empty<string>),
      Effect.flatMap(
        Effect.forEach((name) => deleteRemoved(join(directory, name)), {
          concurrency: 1,
          discard: true,
        }),
      ),
      (deleting) => deletingLock.exclusive(deletingKey, deleting),
      Effect.forkIn(scope),
    )

  yield* Effect.forEach(leftovers, deleteInBackground, { concurrency: 1, discard: true })

  return Effect.fnUntraced(function* (folder: string, directory: string, name: string) {
    yield* fs.makeDirectory(directory, { recursive: true })

    // WARNING: Windows refuses to move a folder a program is using, though it may still delete it.
    yield* fs.rename(folder, join(directory, name)).pipe(
      Effect.retry({
        while: ({ reason }) => !Predicate.isTagged(reason, "NotFound"),
        schedule: Schedule.spaced("100 millis"),
        times: 20,
      }),
      Effect.catch(() => deleteFolder(folder)),
    )

    yield* deleteInBackground(directory)
  })
})
