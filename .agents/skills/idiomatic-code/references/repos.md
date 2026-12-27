# Reference repositories

Use the target's versioned source for its API contract. For examples, start with the group that matches the audit's question, or both when it spans them.

## Language and framework

How code uses its language, libraries and Effect:

- `anomalyco/opencode`
- `pingdotgg/t3code`
- `Effect-TS/effect`
- `UsefulSoftwareCo/executor`
- `alchemy-run/alchemy`

## Meta harness

How an app runs and supervises other coding agents, whatever its stack: agent adapters, session and turn lifecycle, permission requests, worktrees, remote hosts, reconnecting, and presenting agent work:

- `dcramer/meh` (Rust)
- `githubnext/superego`
- `pingdotgg/t3code`
- `infinitary-labs/infinitary-apps`
- `stablyai/orca`

Compare designs here, not syntax: the behavior each app guarantees, who owns the state, and what happens on failure. A pattern applies when this project has the same requirement, even if the reference uses another language. Judge compatibility against this project's design decisions and the agent versions it drives; library source is needed only where the recommended change uses a library API.

## Scope

Honor user-specified replacements, additions, and limits. Resolve short names and ask only if ambiguity would change the audit. Within that scope, bring in another maintained consumer only to fill a specific gap. Explain the gap and why the example applies.
