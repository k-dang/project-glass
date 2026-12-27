# Agent runners reuse existing credentials through the Claude Code and pi CLIs

**Decision.** Agent tasks run through the user's installed Claude Code or pi CLI, whichever they chose.
Glass keeps no API keys, checks each answer against the task's schema itself, and never falls back to
the other CLI. Codex runs only Threads, not Agent tasks.

**Why.** There is no authentication to set up, and any model the user's own pi lists works, including
one behind a company gateway. An answer never quietly comes from a model the user didn't choose.

## Rules

- Some endpoint security tools kill processes with arguments over about 1,000 characters, so prompts and
  long schemas stay out of argv.
- pi exits 0 when the provider rejects a request and only warns about an unknown model, so success comes
  from its final message and Glass checks the model first.
- Claude Code refuses an unknown flag before calling the model, so an old version can't run a task
  unrestricted.
- Claude Code's `--bare` can't use the CLI's saved login, so Glass doesn't pass it.

## Rejected

- **pi's SDK in a worker process**: knows only upstream pi's providers, and pi Threads need the installed
  `pi` anyway.

## Revisit when

- Glass must work without either CLI installed.
- A CLI drops restricted tools or its machine-readable result.
