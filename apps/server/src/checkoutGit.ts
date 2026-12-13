import type { Effect } from "effect"
import type { Git } from "./git"
import { WriteLock } from "./writeLock"

// WARNING: Git fails a worktree add or remove that runs while a fetch or another worktree change touches the same checkout, so every such command runs under one lock per checkout.
const checkoutLock = WriteLock.keyed("checkoutGit.checkout")

export interface LockedCheckout {
  readonly fetch: (remote: string, branch: string) => ReturnType<Git["Service"]["run"]>
  readonly addWorktree: (
    branch: string,
    folder: string,
    start: string,
  ) => ReturnType<Git["Service"]["run"]>
  readonly removeWorktree: (folder: string) => ReturnType<Git["Service"]["run"]>
  readonly pruneWorktrees: ReturnType<Git["Service"]["run"]>
}

export const withLockedCheckout = <A, E, R>(
  git: Git["Service"],
  checkout: string,
  use: (locked: LockedCheckout) => Effect.Effect<A, E, R>,
) =>
  checkoutLock.exclusive(
    checkout,
    use({
      fetch: (remote, branch) => git.run(checkout, ["fetch", remote, branch]),
      addWorktree: (branch, folder, start) =>
        git.run(checkout, ["worktree", "add", "--no-track", "-b", branch, folder, start]),
      removeWorktree: (folder) => git.run(checkout, ["worktree", "remove", "--force", folder]),
      pruneWorktrees: git.run(checkout, ["worktree", "prune"]),
    }),
  )
