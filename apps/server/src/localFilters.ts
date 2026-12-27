import { Array as Arr, Effect, FileSystem, Option } from "effect"
import { join } from "node:path"
import { type Git, withoutFetching } from "./git"

const filterIn = (config: string) =>
  Arr.findFirst(
    Arr.chunksOf(config.split("\0"), 2),
    ([scope, name = ""]) =>
      (scope === "local" || scope === "worktree") &&
      /^(?:filter|lfs\.extension)\..*\.(?:clean|smudge|process)$/s.test(name),
  ).pipe(Option.map(([, name = ""]) => name))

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
        inFolder("config", "--list", "--includes", "--show-scope", "--name-only", "-z"),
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
