# A local Thread works in a worktree of the user's own clone

A local Thread works in a worktree of a Local checkout, a clone the user links, on a new branch
from the base branch fetched through the user's own git config and credentials. A Thread's commits
belong in the user's repository, where they can push them and keep working. Agent tasks do the
opposite and use Glass's cached clones and its token (ADR 0005), as do Threads that only read a
Revision, such as an Agent review's Follow-ups (ADR 0010).
A Lead without a repository has nothing to commit, so it gets a plain folder instead (ADR 0022).

A new worktree has no installed dependencies, so a Local checkout can have a Setup command. Glass
runs it as a plain child process in the worktree, and the Thread's first Turn waits for it. If it
fails or takes over 10 minutes, the Turn starts anyway and the agent is told what went wrong.
Sandbox providers do their own setup.

## Considered options

- **Worktrees of Glass's cached clones (ADR 0005)**: nothing to link, but the Thread's branch
  would live where the user doesn't work, and fetching would need Glass's token instead of the
  user's remotes.
- **A setup command in a file in the repository**: shared with others who clone it, but Glass would run
  whatever a branch says, so it would need a way to trust each version. Glass keeps it with the Local
  checkout instead.
- **Starting the agent while setup runs**: a faster first reply, but the agent meets a half-installed
  worktree and tries to install it itself.

## Consequences

- Stopping the Turn kills the Setup command. After that, or after a quit during setup, the next Turn
  runs it again from the start, so it must be safe to run twice.
- A Thread created before its Local checkout had a Setup command never runs one.
- A worktree with dependencies installed takes a long time to delete. Removing a local Thread
  therefore only moves its folder into `removed` in the data directory, which frees the branch, and
  Glass deletes what is there in the background, one folder at a time. Whatever a quit, a crash or a
  failed delete leaves there is deleted at the next launch or removal, so nothing else records it.
- Windows won't move a folder that a program is using, as a stopping agent does for a moment. Glass
  tries for two seconds, then deletes the folder in place, and the removal fails if that is refused
  too.
- Glass deletes two files at a time, because Node's own `rm` queues every file at once and stalls the
  backend's other file work until it is done.

## Revisit when

- Threads need to run without the user linking a clone.
