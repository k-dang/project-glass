# A local Thread works in a worktree of the user's own clone

**Decision.** A local Thread works on a new branch, in a worktree of a clone the user links, using the
user's own git config and credentials. A folder without git has no worktrees, so a Thread there works in
the folder itself.

**Why.** A Thread's commits belong where the user can push them and keep working. Agent tasks never commit,
so they use Glass's cached clones instead (ADR 0005).

A new worktree has no installed dependencies, so a Local checkout can name a Setup command that the first
Turn waits for.

## Accepted costs

- Nothing keeps two Threads in one folder without git apart, and they have no Changes.
- The Setup command can run again after a quit or a Stop, so it must be safe to run twice.
- Deleting an installed worktree is slow, so removal moves the folder aside and deletes it in the
  background.

## Rejected

- **Worktrees of Glass's cached clones**: the branch would live where the user doesn't work.
- **A setup command in the repository**: Glass would run whatever a branch says.
- **Starting the agent while setup runs**: it finds a half-installed worktree and installs again.
- **Copying a folder without git for each Thread**: the user would bring the work back by hand.
- **Running `git init` in it**: alters a folder the user only asked an agent to work in.

## Revisit when

- Threads need to run without the user linking a clone.
