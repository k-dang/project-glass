import { Clock, Duration, Effect, FileSystem, Option } from "effect"
import { createHash } from "node:crypto"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { writeDataFile } from "../dataFiles"

export const piFilesFolder = join(tmpdir(), "glass-pi")

const KEPT_UNUSED_FOR = Duration.days(7)

export const storedFile = Effect.fnUntraced(function* (
  folder: string,
  name: string,
  contents: string,
) {
  const fs = yield* FileSystem.FileSystem
  const path = join(folder, `${createHash("sha256").update(contents).digest("hex")}-${name}`)

  // WARNING: Windows refuses to rename over a file another process holds open, such as one an antivirus is scanning; a file already there has the same contents.
  yield* writeDataFile(fs, path, contents).pipe(
    Effect.catch((error) =>
      fs.exists(path).pipe(Effect.flatMap((stored) => (stored ? Effect.void : Effect.fail(error)))),
    ),
  )

  return path
})

export const removeUnusedFiles = Effect.fnUntraced(function* (folder: string) {
  const fs = yield* FileSystem.FileSystem
  const unusedSince = (yield* Clock.currentTimeMillis) - Duration.toMillis(KEPT_UNUSED_FOR)

  yield* Effect.forEach(
    yield* fs.readDirectory(folder).pipe(Effect.orElseSucceed(() => [])),
    (name) =>
      fs.stat(join(folder, name)).pipe(
        Effect.flatMap(({ mtime }) =>
          Option.exists(mtime, (time) => time.getTime() < unusedSince)
            ? fs.remove(join(folder, name), { force: true })
            : Effect.void,
        ),
        Effect.ignore,
      ),
    { concurrency: "unbounded", discard: true },
  )
})
