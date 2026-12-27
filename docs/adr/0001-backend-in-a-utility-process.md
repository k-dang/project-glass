# The backend is its own package, hosted in a utilityProcess

**Decision.** Credentials, GitHub access and persistence live in a backend package behind typed
contracts. Electron hosts it in a `utilityProcess` that serves RPC over WebSocket on loopback, guarded
by a per-launch secret and an origin check. The renderer and the `glass` command are both clients of
that one backend.

**Why.** Agents need Node and long-running work, and a crash there shouldn't take the windows with it.
The backend never imports `electron` and takes its config from the environment, so moving it to a
daemon later is only a hosting change.

## Accepted costs

- `main` supervises a second process, and every renderer call must survive a reconnect.
- Anyone who can read the CLI's credential file has the owner's authority for that launch.
- A reply waiting to be accepted is saved in the renderer, the one exception to backend storage, so
  closing a window while disconnected doesn't lose it.

## Rejected

- **No backend; the renderer calls GitHub**: script injected into the renderer could act with the full
  token.
- **Logic in the main process**: no crash isolation, and a custom IPC transport for Effect RPC.
- **A daemon now**: only agents need to outlive the app, and the agent host does that (ADR 0007, ADR
  0016).
- **A second backend for the CLI**: the same saved work would have two owners, so the CLI asks the user
  to open Glass instead.
