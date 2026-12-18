import { ThreadError } from "@glass/contracts"
import { Effect } from "effect"
import type { Git, GitFailed } from "./git"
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

export const addWorktree = (
  git: Git["Service"],
  { path, remote }: { readonly path: string; readonly remote: string },
  baseBranch: string,
  branch: string,
  folder: string,
) =>
  checkoutLock.exclusive(
    path,
    Effect.gen(function* () {
      yield* git
        .run(path, ["fetch", remote, baseBranch])
        .pipe(
          gitFailure(
            `Couldn't fetch ${baseBranch} from ${remote}. Check the branch and your connection, then try again.`,
          ),
        )
      yield* git
        .run(path, [
          "worktree",
          "add",
          "--no-track",
          "-b",
          branch,
          folder,
          `${remote}/${baseBranch}`,
        ])
        .pipe(gitFailure(`Couldn't make a worktree for ${branch}. Try again.`))
    }),
  )

export const listWorktrees = (git: Git["Service"], path: string) =>
  checkoutLock.exclusive(path, git.run(path, ["worktree", "list", "--porcelain", "-z"]))

export const removeWorktree = (git: Git["Service"], path: string, folder: string, force: boolean) =>
  checkoutLock.exclusive(
    path,
    git.run(path, ["worktree", "remove", ...(force ? ["--force"] : []), folder]),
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

export const pruneWorktrees = (git: Git["Service"], path: string) =>
  checkoutLock.exclusive(path, git.run(path, ["worktree", "prune"]))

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
