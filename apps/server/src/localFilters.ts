import { Array as Arr, Effect, FileSystem, Option } from "effect"
import { join } from "node:path"
import { type Git, withoutFetching } from "./git"

// WARNING: git-lfs splits the config into lines without regard to quoting, so any name or value that contains "lfs.extension." can define a command for the user's global LFS filter to run.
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

// WARNING: `git add` runs `git status` inside each nested repository in the index, which runs that repository's own filters, so read their configs too.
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

    // WARNING: The index's paths start at the working tree, which core.worktree can put outside this folder.
    const top = yield* inFolder("rev-parse", "--show-toplevel")

    for (const path of nested) {
      const repository = join(top, path)

      if (yield* fs.exists(join(repository, ".git"))) folders.add(yield* fs.realPath(repository))
    }
  }

  return Option.none()
})
