# Agent reviews explore the checkout with an unconfined shell

**Decision.** Agent reviews and their Follow-ups get a shell, and only the base and head commits instead
of the diff. The agent finds the change with git.

**Why.** Inlining the diff overflowed the model's context on large PRs, retrying never helped, and it
decided for the agent what to read.

## Accepted costs

- **A hostile PR can steer a review into running any command as the user**, with their credentials and
  network, including on Review queue reviews the user hasn't opened. The prompt asks the agent to stay in the
  checkout and change nothing; nothing enforces it.

## Rejected

- **A diff budget that drops the largest files**: those are the ones a large PR's review most needs.
- **A read-only git tool**: a custom tool per Agent harness, and nothing else within reach.
- **A sandboxed shell**: a sandbox profile for Glass to own per platform, and pi has none of its own.

## Revisit when

- A PR in the Review queue steers a review into running something harmful.
- pi or Claude Code can confine a shell to a directory.
- Tours fail on large PRs often enough to need a shell too.
