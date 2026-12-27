import { InvalidWorktreesFolder } from "@glass/contracts"
import { Effect } from "effect"
import { mkdir, realpath } from "node:fs/promises"
import { isAbsolute, join } from "node:path"
import { warn } from "./diagnosticLog"
import { type SettingsStore, withWorktreesFolder } from "./SettingsStore"

// WARNING: Glass deletes everything in this folder, so its name must never match a folder of the user's.
export const removedIn = (worktreesFolder: string) => join(worktreesFolder, ".glass-removed")

// WARNING: Node calls \folder absolute on Windows, though it lands on whichever drive Glass runs from.
const isFullPath = (path: string) =>
  isAbsolute(path) && (process.platform !== "win32" || /^(?:[a-z]:|[\\/]{2})/i.test(path))

export const usableWorktreesFolder = Effect.fnUntraced(function* (path: string) {
  if (!isFullPath(path))
    return yield* new InvalidWorktreesFolder({
      message: `${path} isn't a full path. Enter one that starts from ${process.platform === "win32" ? "a drive, such as D:\\worktrees" : "/"}.`,
    })

  return yield* Effect.tryPromise(async () => {
    await mkdir(removedIn(path), { recursive: true })

    return await realpath(path)
  }).pipe(
    Effect.tapError((cause) => warn("Couldn't use the worktrees folder", cause)),
    Effect.mapError(
      () =>
        new InvalidWorktreesFolder({
          message: `Glass can't make folders in ${path}. Check that its drive is connected and that you can write there.`,
        }),
    ),
  )
})

export const chooseWorktreesFolder = Effect.fnUntraced(function* (
  settings: SettingsStore["Service"],
  folder: string | null,
) {
  const usable = folder === null ? null : yield* usableWorktreesFolder(folder)
  const updated = yield* settings.update((current) => withWorktreesFolder(current, usable))

  return updated.worktreesFolder
})
