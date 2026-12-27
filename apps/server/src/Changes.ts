import {
  BinaryFile,
  ChangedFile,
  type ChangeType,
  EmptyFile,
  type FilePatch,
  NoTextChanges,
  PatchTooLarge,
  TextPatch,
} from "@glass/contracts"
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
  Result,
  Schema,
} from "effect"
import { createHash } from "node:crypto"
import { devNull } from "node:os"
import { join } from "node:path"
import { cachedFileSearch, filesIn } from "./fileSearch"
import type { ThreadBranch } from "./agentHost/protocol"
import { englishErrors, Git, isOutsideGit, renameBranch } from "./git"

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

const MAX_PATCH_CHARS = 500_000

const diffOptions = [
  "--no-color",
  "--no-ext-diff",
  "--no-textconv",
  "--no-relative",
  "--submodule=short",
  "--find-renames",
]

interface Summary {
  readonly status: string
  readonly path: string
  readonly previousPath: string | null
  readonly additions: number | null
  readonly deletions: number | null
}

const readSummary = (output: string): Result.Result<ReadonlyArray<Summary>, string> => {
  const fields = output.split("\0")
  const files: Array<Omit<Summary, "additions" | "deletions">> = []
  const counts: Array<Pick<Summary, "additions" | "deletions">> = []
  let next = 0

  while (next < fields.length) {
    const field = fields[next++]

    if (field === undefined || field === "") continue

    if (field.startsWith(":")) {
      const status = field.slice(field.lastIndexOf(" ") + 1)
      const renamed = status.startsWith("R")
      const first = fields[next++]
      const path = renamed ? fields[next++] : first

      if (first === undefined || path === undefined)
        return Result.fail("git's summary ends partway through a file")

      files.push({ status, previousPath: renamed ? first : null, path })
    } else {
      const [added = "", deleted = "", ...name] = field.split("\t")
      const file = files[counts.length]
      const path = name.join("\t")
      const previousPath = path === "" ? fields[next++] : null
      const currentPath = path === "" ? fields[next++] : path

      if (file === undefined || file.previousPath !== previousPath || file.path !== currentPath)
        return Result.fail("git's raw and numstat summaries name different files")

      counts.push({
        additions: added === "-" ? null : Number(added),
        deletions: deleted === "-" ? null : Number(deleted),
      })
    }
  }

  if (files.length !== counts.length)
    return Result.fail("git's raw and numstat summaries name different files")

  return Result.succeed(Arr.zipWith(files, counts, (file, count) => ({ ...file, ...count })))
}

const splitDiff = (output: string) => {
  const patchSeparator = "\0\0"
  const end = output.indexOf(patchSeparator)

  return end === -1
    ? { summary: output, patch: "" }
    : { summary: output.slice(0, end), patch: output.slice(end + patchSeparator.length) }
}

const changeType = (status: string): ChangeType => {
  if (status.startsWith("A")) return "added"

  if (status.startsWith("D")) return "deleted"

  return status.startsWith("R") ? "renamed" : "modified"
}

const filePatch = (summary: Summary, sections: ReadonlyArray<string>): FilePatch => {
  if (summary.additions === null) return BinaryFile.make({})

  const hunks = sections
    .flatMap((section) => {
      const start = section.search(/^@@ /m)

      return start === -1 ? [] : [section.slice(start)]
    })
    .join("")
    .replace(/\n$/, "")

  if (hunks === "")
    return summary.status === "A" || summary.status === "D"
      ? EmptyFile.make({})
      : NoTextChanges.make({})

  return hunks.length > MAX_PATCH_CHARS ? PatchTooLarge.make({}) : TextPatch.make({ hunks })
}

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

const branchOf = (status: string, committed: boolean): Omit<ThreadBranch, "visited"> => {
  const lines = status.split("\n")

  const header = (key: string) =>
    lines.find((line) => line.startsWith(`# branch.${key} `))?.slice(`# branch.${key} `.length)

  const branch = header("head")

  return {
    branch: branch === undefined || branch === "(detached)" ? null : branch,
    commit: header("oid") ?? "",
    changed: committed || lines.some((line) => line !== "" && !line.startsWith("#")),
  }
}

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
    readonly readBranch: (
      folder: string,
      baseRef: string,
    ) => Effect.Effect<ThreadBranch, ChangesFailed>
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

      // WARNING: An agent can name the ref, and git diff would take one such as --output=<file> as an option.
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
          [
            "diff",
            "--cached",
            "--merge-base",
            base,
            ...diffOptions,
            "--raw",
            "--numstat",
            "--patch",
            "-z",
            "--",
          ],
          scratchIndex,
        )
      }, Effect.scoped)

      return Changes.of({
        since: (folder, baseRef, env = {}) =>
          Effect.gen(function* () {
            const { summary, patch } = splitDiff(yield* diffWorkingTree(folder, baseRef, env))

            const files = yield* Effect.fromResult(readSummary(summary))

            const sections = patch
              .split(/^(?=diff --git )/m)
              .filter((chunk) => chunk.startsWith("diff --git "))

            // WARNING: git writes a type change (T), such as a file replaced by a symlink, as two sections: a delete and an add.
            const [used, patches] = Arr.mapAccum(files, 0, (at, { status }) => {
              const end = at + (status.startsWith("T") ? 2 : 1)

              return [end, sections.slice(at, end)]
            })

            if (used !== sections.length)
              return yield* Effect.fail("git's patch and summary name different files")

            return Arr.zipWith(
              files,
              patches,
              (file, fileSections) =>
                new ChangedFile({
                  path: file.path,
                  previousPath: file.previousPath,
                  changeType: changeType(file.status),
                  additions: file.additions ?? 0,
                  deletions: file.deletions ?? 0,
                  patch: filePatch(file, fileSections),
                }),
            )
          }).pipe(failed),
        uncommitted: (folder) =>
          git.run(folder, ["--no-optional-locks", "status", "--porcelain"]).pipe(
            Effect.map((status) => status !== ""),
            failed,
          ),
        branch: currentBranch,
        readBranch: (folder, baseRef) =>
          Effect.all(
            [
              git.run(folder, ["--no-optional-locks", "status", "--porcelain=v2", "--branch"]),
              git
                .run(folder, [
                  "diff",
                  "--name-only",
                  "--no-renames",
                  "--merge-base",
                  baseRef,
                  "HEAD",
                ])
                .pipe(
                  Effect.map((files) => files !== ""),
                  Effect.orElseSucceed(() => false),
                ),
              git
                .run(folder, ["log", "--walk-reflogs", "--format=%gs", "HEAD", "--"])
                .pipe(Effect.map(visitedBranches)),
            ],
            { concurrency: "unbounded" },
          ).pipe(
            Effect.map(([status, committed, visited]) => ({
              ...branchOf(status, committed),
              visited,
            })),
            failed,
            // WARNING: Interrupting Git on Windows can kill whichever process reused its ID.
            Effect.uninterruptible,
          ),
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
            .runUntrimmed(
              folder,
              ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
              englishErrors,
            )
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
