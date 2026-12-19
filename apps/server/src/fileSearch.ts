import { MAX_COMPOSER_CHOICES } from "@glass/contracts"
import { Cache, Effect, Exit } from "effect"

const indexFile = (path: string) => {
  const lower = path.toLowerCase()

  return { path, lower, nameAt: Math.max(lower.lastIndexOf("/"), lower.lastIndexOf("\\")) + 1 }
}

const matches = (files: ReadonlyArray<ReturnType<typeof indexFile>>, query: string) => {
  const typed = query.toLowerCase()
  const names: Array<string> = []
  const folders: Array<string> = []

  for (const { path, lower, nameAt } of files) {
    if (lower.includes(typed, nameAt)) {
      names.push(path)

      if (names.length === MAX_COMPOSER_CHOICES) break
    } else if (folders.length < MAX_COMPOSER_CHOICES && lower.includes(typed)) {
      folders.push(path)
    }
  }

  return [...names, ...folders].slice(0, MAX_COMPOSER_CHOICES)
}

export const cachedFileSearch = <Key, E>(
  list: (key: Key) => Effect.Effect<ReadonlyArray<string>, E>,
) =>
  Effect.gen(function* () {
    const indexes = yield* Cache.makeWith(
      (key: Key) => list(key).pipe(Effect.map((paths) => paths.map(indexFile))),
      { capacity: 4, timeToLive: (exit) => (Exit.isSuccess(exit) ? "1 minute" : "5 seconds") },
    )

    return (key: Key, query: string) =>
      Cache.get(indexes, key).pipe(Effect.map((files) => matches(files, query)))
  })
