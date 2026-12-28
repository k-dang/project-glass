import { Effect, FileSystem, type PlatformError } from "effect"
import { dirname } from "node:path"
import { isInside } from "../src/agentHost/FolderFiles"
import { fileSystemFailure, wrappedFileSystem } from "./wrappedFileSystem"

const isDriveRoot = (path: string) => dirname(path) === path

export const networkLinks = (links: ReadonlyMap<string, string | null> = new Map()) => {
  const opened: Array<string> = []

  const isRemote = (path: string) =>
    /^[\\/]{2}/.test(path) ||
    [...links.keys()].some((link) => path === link || isInside(link, path))

  const guarded =
    <Args extends ReadonlyArray<unknown>, A>(
      method: string,
      open: (path: string, ...args: Args) => Effect.Effect<A, PlatformError.PlatformError>,
      refuses = isRemote,
    ) =>
    (path: string, ...args: Args) =>
      Effect.suspend(() => {
        if (!refuses(path)) return open(path, ...args)

        opened.push(path)

        return fileSystemFailure(method, "NotFound")
      })

  const guardedFileSystem = wrappedFileSystem((disk) => {
    const lstat = guarded("lstat", disk.lstat)
    const readLink = guarded("readLink", disk.readLink)

    return FileSystem.makeNoop({
      stat: guarded("stat", disk.stat),
      lstat: (path) =>
        links.has(path)
          ? Effect.map(disk.lstat(dirname(path)), (info) => ({ ...info, type: "SymbolicLink" }))
          : lstat(path),
      exists: guarded("exists", disk.exists),
      realPath: guarded("realPath", disk.realPath),
      readDirectory: guarded(
        "readDirectory",
        disk.readDirectory,
        (path) => isRemote(path) || isDriveRoot(path),
      ),
      readFile: guarded("readFile", disk.readFile),
      readFileString: guarded("readFileString", disk.readFileString),
      readLink: (path) => {
        const target = links.get(path)

        if (target === undefined) return readLink(path)

        return target === null ? fileSystemFailure("readLink", "NotFound") : Effect.succeed(target)
      },
    })
  })

  return { opened, guardedFileSystem }
}
