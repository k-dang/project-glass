# Agent tasks work in a checkout of the PR from Glass's own cached clones

**Decision.** Every Tour, Ask and Agent review gets a checkout of the Revision's head, made from a
blobless clone Glass keeps per repository and fetched with the Connection's token. Tours and Ask get
read-only file tools; Agent reviews get a shell.

**Why.** With only the diff, an agent misses callers, surrounding code and untouched tests, and can't show
what the system did before. Glass's own clones work whenever Glass does, whatever the user's git setup.

## Accepted costs

- **pi's read tools aren't confined to the checkout.** A hostile PR could steer a Tour to read a file such
  as `~/.ssh/config`, which would reach the model provider and the screen. With no shell or network the
  agent has no other way out. Claude Code and Codex are confined, and a version that can't be runs no task.
- Each task takes longer and needs a fetch, and the clones have no size limit.

## Rejected

- **Diff only**: how Tours first ran; unchanged context was guesswork.
- **Changed files' full contents in the prompt**: still can't reach callers in other files.
- **The user's own clones**: adds refs and worktrees where the user works.
- **A commit tarball per run**: hundreds of megabytes for the largest repositories.
- **Falling back to diff only when a runner can't be confined**: quietly gives a weaker answer.

## Revisit when

- pi can confine its read tools.
- Tours on the Review queue get too slow or costly, or the clones too large.
