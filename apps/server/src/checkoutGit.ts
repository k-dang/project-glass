import { ThreadError } from "@glass/contracts"
import { Effect, Option } from "effect"
import { realpath } from "node:fs/promises"
import { basename, dirname, join, relative } from "node:path"
import { type Git, type GitFailed, previousBranchOf } from "./git"
import { WriteLock } from "./writeLock"
import { warn } from "./diagnosticLog"

const checkoutLock = WriteLock.keyed("checkoutGit.checkout")

export const gitFailure =
  (message: string) =>
  <A, R>(effect: Effect.Effect<A, GitFailed, R>) =>
    effect.pipe(
      Effect.tapError((cause) => warn("Git failed while preparing or removing a worktree", cause)),
      Effect.mapError(() => new ThreadError({ message })),
    )

const isUnregistered = ({ stderr }: GitFailed) => /is not a working tree/.test(stderr)

const notInABranchName = /^[-+]|[\p{Cc} ~^:?*[\\]|\.\.|@\{|(?:^|\/)(?:[./]|$)|\.lock(?:\/|$)|\.$/u

export const isBranchName = (name: string) => !notInABranchName.test(name)

export const baseRefOf = (remote: string | null, baseBranch: string) =>
  remote === null ? `refs/heads/${baseBranch}` : `refs/remotes/${remote}/${baseBranch}`

export const addWorktree = (
  git: Git["Service"],
  { path, remote }: { readonly path: string; readonly remote: string | null },
  baseBranch: string,
  branch: string,
  folder: string,
) =>
  checkoutLock.exclusive(
    path,
    Effect.gen(function* () {
      if (remote !== null)
        yield* git
          .run(path, ["fetch", remote, `refs/heads/${baseBranch}`])
          .pipe(
            gitFailure(
              `Couldn't fetch ${baseBranch} from ${remote}. Check the branch and your connection, then try again.`,
            ),
          )
      yield* git
        .run(path, [
          "-c",
          "checkout.workers=8",
          "worktree",
          "add",
          "--no-track",
          "-b",
          branch,
          folder,
          baseRefOf(remote, baseBranch),
        ])
        .pipe(gitFailure(`Couldn't make a worktree for ${branch}. Try again.`))
    }),
  )

export const discardWorktree = (
  git: Git["Service"],
  path: string,
  folder: string,
  branch: string,
) =>
  checkoutLock.exclusive(
    path,
    git
      .run(path, ["worktree", "remove", "--force", folder])
      .pipe(Effect.andThen(git.run(path, ["update-ref", "-d", `refs/heads/${branch}`]))),
  )

const detachedCommitIn = (worktrees: string, folder: string) => {
  const lines = worktrees
    .split("\n\n")
    .map((worktree) => worktree.split("\n"))
    .find(([path = ""]) => relative(path.replace(/^worktree /, ""), folder) === "")

  return lines?.includes("detached")
    ? lines.find((line) => line.startsWith("HEAD "))?.slice("HEAD ".length)
    : undefined
}

const registeredPathOf = (folder: string) =>
  Effect.tryPromise(() => realpath(dirname(folder))).pipe(
    Effect.map((parent) => join(parent, basename(folder))),
    Effect.orElseSucceed(() => folder),
  )

export const keepDetachedCommit = (
  git: Git["Service"],
  path: string,
  folder: string,
  branch: string | null,
) =>
  checkoutLock.exclusive(
    path,
    Effect.gen(function* () {
      const commit = detachedCommitIn(
        yield* git.run(path, ["worktree", "list", "--porcelain"]),
        yield* registeredPathOf(folder),
      )

      if (commit === undefined) return

      const unheld = yield* git.run(path, [
        "rev-list",
        "--max-count=1",
        "--ignore-missing",
        commit,
        "--not",
        "--branches",
        "--remotes",
        "--tags",
      ])

      if (unheld === "") return

      const from =
        branch ?? Option.getOrElse(yield* previousBranchOf(git, folder), () => basename(folder))

      const name = `${from}-detached`

      const taken = (yield* git.run(path, [
        "for-each-ref",
        "--format=%(refname:strip=2)",
        `refs/heads/${name}*`,
      ])).split("\n")

      let free = name

      for (let number = 2; taken.includes(free); number++) free = `${name}-${number}`

      yield* git.run(path, ["branch", "--no-track", free, commit])
    }),
  )

// WARNING: Once the folders above a worktree are gone too, git on Windows finds it only by the path it saved, which has forward slashes.
const withForwardSlashes = (folder: string) =>
  process.platform === "win32" ? folder.replaceAll("\\", "/") : folder

export const unregisterWorktree = (git: Git["Service"], path: string, folder: string) =>
  checkoutLock.exclusive(
    path,
    git
      .run(path, ["worktree", "remove", "--force", "--force", withForwardSlashes(folder)])
      .pipe(Effect.catchIf(isUnregistered, () => Effect.void)),
  )

export const fetchIntoBareClone = (
  git: Git["Service"],
  clone: string,
  number: number,
  base: string,
  env: Record<string, string>,
) => {
  const ref = `refs/pull/${number}`

  return git
    .isolated(
      [
        "--git-dir",
        clone,
        "fetch",
        "--quiet",
        "--no-tags",
        "origin",
        `+${ref}/head:${ref}/head`,
        `+${base}:${ref}/base`,
      ],
      env,
    )
    .pipe(
      Effect.andThen(
        git.isolated(["--git-dir", clone, "rev-parse", "--verify", `${ref}/head^{commit}`], env),
      ),
    )
}
