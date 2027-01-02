import { ChangedFile } from "@glass/contracts"
import {
  Array as Arr,
  Cache,
  Context,
  Duration,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Option,
  Schema,
} from "effect"
import { createHash } from "node:crypto"
import { devNull } from "node:os"
import { join } from "node:path"
import { cachedFileSearch, filesIn } from "./fileSearch"
import type { ThreadBranch } from "./agentHost/protocol"
import { diffOptions, readDiff } from "./gitDiff"
import { Git, isOutsideGit, renameBranch } from "./git"

class ChangesFailed extends Schema.TaggedError<ChangesFailed>()("ChangesFailed", {
  cause: Schema.Unknown,
}) {}

const failed = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.mapError((cause) => new ChangesFailed({ cause })))

const encodeFiles = Schema.encodeSync(Schema.Array(ChangedFile))

export const changesId = (files: ReadonlyArray<ChangedFile>) =>
  createHash("sha256")
    .update(JSON.stringify(encodeFiles(files)))
    .digest("hex")

const DETACHED = /^(HEAD|origin\/.*|[0-9a-f]{7,40})$|[~^:]|@\{/

const visitedBranches = (reflog: string) =>
  Arr.dedupe(
    reflog.split("\n").flatMap((entry) => {
      const moved = /^checkout: moving from (\S+) to (\S+)$/.exec(entry)
      const renamed = /^Branch: renamed \S+ to refs\/heads\/(\S+)$/.exec(entry)

      return [...(moved?.slice(1) ?? []), ...(renamed?.slice(1) ?? [])]
    }),
  )
    .filter((name) => !DETACHED.test(name))
    .toSorted()

export class Changes extends Context.Service<
  Changes,
  {
    readonly since: (
      folder: string,
      baseRef: string,
      env?: Record<string, string>,
    ) => Effect.Effect<ReadonlyArray<ChangedFile>, ChangesFailed>
    readonly uncommitted: (folder: string) => Effect.Effect<boolean, ChangesFailed>
    readonly branch: (folder: string) => Effect.Effect<string | null, ChangesFailed>
    readonly readBranch: (folder: string) => Effect.Effect<ThreadBranch, ChangesFailed>
    readonly useBranch: (
      folder: string,
      from: string,
      branch: string,
    ) => Effect.Effect<string | null, ChangesFailed>
    readonly searchFiles: (
      folder: string,
      query: string,
    ) => Effect.Effect<ReadonlyArray<string>, ChangesFailed>
  }
>()("@glass/server/Changes") {
  static readonly layer = Layer.effect(
    Changes,
    Effect.gen(function* () {
      const git = yield* Git
      const fs = yield* FileSystem.FileSystem

      const currentBranch = (folder: string) =>
        git.run(folder, ["branch", "--show-current"]).pipe(
          Effect.map((branch) => (branch === "" ? null : branch)),
          failed,
        )

      const indexPaths = yield* Cache.makeWith(
        (folder: string) =>
          git.run(folder, ["rev-parse", "--path-format=absolute", "--git-path", "index"]),
        {
          capacity: 1024,
          timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
        },
      )

      const copyIndex = Effect.fnUntraced(function* (index: string, destination: string) {
        if (!(yield* fs.exists(index))) return

        const { mtime } = yield* fs.stat(index)
        yield* fs.copyFile(index, destination)

        if (Option.isSome(mtime)) yield* fs.utimes(destination, mtime.value, mtime.value)
      })

      const commitOf = (folder: string, ref: string, env: Record<string, string>) =>
        git.run(folder, ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`], env)

      const diffWorkingTree = Effect.fnUntraced(function* (
        folder: string,
        baseRef: string,
        env: Record<string, string>,
      ) {
        const base = yield* commitOf(folder, baseRef, env)

        const [index, scratch] = yield* Effect.all(
          [Cache.get(indexPaths, folder), fs.makeTempDirectoryScoped()],
          { concurrency: "unbounded" },
        )

        const scratchIndex = { ...env, GIT_INDEX_FILE: join(scratch, "index") }

        yield* copyIndex(index, scratchIndex.GIT_INDEX_FILE)
        yield* git.run(folder, ["-c", `core.hooksPath=${devNull}`, "add", "--all"], scratchIndex)

        return yield* git.runUntrimmed(
          folder,
          ["diff", "--cached", "--merge-base", base, ...diffOptions, "--"],
          scratchIndex,
        )
      }, Effect.scoped)

      return Changes.of({
        since: (folder, baseRef, env = {}) =>
          diffWorkingTree(folder, baseRef, env).pipe(
            Effect.flatMap((output) => Effect.fromResult(readDiff(output))),
            failed,
          ),
        uncommitted: (folder) =>
          git
            .run(folder, [
              "--no-optional-locks",
              "status",
              "--porcelain",
              "--untracked-files=normal",
            ])
            .pipe(
              Effect.map((status) => status !== ""),
              failed,
            ),
        branch: currentBranch,
        readBranch: (folder) =>
          Effect.all(
            {
              branch: currentBranch(folder),
              visited: git
                .run(folder, ["log", "--walk-reflogs", "--format=%gs", "HEAD", "--"])
                .pipe(Effect.map(visitedBranches), failed),
            },
            { concurrency: "unbounded" },
          ).pipe(Effect.uninterruptible),
        useBranch: (folder, from, branch) =>
          currentBranch(folder).pipe(
            Effect.flatMap((current) =>
              current === from
                ? renameBranch(git, folder, from, branch).pipe(Effect.as(branch))
                : Effect.succeed(current),
            ),
            failed,
          ),
        searchFiles: yield* cachedFileSearch((folder: string) =>
          git
            .runUntrimmed(folder, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"])
            .pipe(
              Effect.map((listed) => [
                ...new Set(listed.split("\0").filter((path) => path !== "")),
              ]),
              Effect.catchIf(isOutsideGit, () => filesIn(folder)),
              failed,
            ),
        ),
      })
    }),
  )
}
