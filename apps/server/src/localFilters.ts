import { Array as Arr, Effect, FileSystem, Option } from "effect"
import { join } from "node:path"
import { type Git, withoutFetching } from "./git"

const filterIn = (config: string) => {
  for (const [scope, entry = ""] of Arr.chunksOf(config.split("\0"), 2)) {
    if (scope !== "local" && scope !== "worktree") continue

    const [name = ""] = entry.split("\n")

    if (/^filter\..*\.(?:clean|smudge|process)$/s.test(name) || /lfs\.extension\./i.test(entry))
      return Option.some(name)
  }

  return Option.none()
}

const nestedIn = (index: string) =>
  index
    .split("\0")
    .flatMap((entry) => (entry.startsWith("160000 ") ? [entry.slice(entry.indexOf("\t") + 1)] : []))

export const localFilterOf = Effect.fnUntraced(function* (git: Git["Service"], root: string) {
  const fs = yield* FileSystem.FileSystem
  const folders = new Set([root])

  for (const folder of folders) {
    const inFolder = (...args: ReadonlyArray<string>) =>
      git.run(folder, ["--git-dir=.git", ...args], withoutFetching)

    const [config, index] = yield* Effect.all(
      [
        inFolder("config", "--list", "--includes", "--show-scope", "-z"),
        inFolder("ls-files", "--stage", "--full-name", "-z", "--", ":/"),
      ],
      { concurrency: "unbounded" },
    )

    const name = filterIn(config)

    if (Option.isSome(name)) return Option.some({ folder, name: name.value })

    const nested = nestedIn(index)

    if (nested.length === 0) continue

    const top = yield* inFolder("rev-parse", "--show-toplevel")

    for (const path of nested) {
      const repository = join(top, path)

      if (yield* fs.exists(join(repository, ".git"))) folders.add(yield* fs.realPath(repository))
    }
  }

  return Option.none()
})
