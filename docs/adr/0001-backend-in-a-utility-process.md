# The backend is its own package, hosted in a utilityProcess

Glass will grow from PR review into a work hub with an AI agent UI, which needs local execution and
long-running work, so all credentials, GitHub access, and persistence live in a backend package
behind typed contracts rather than in the renderer or the Electron main process. v1 hosts it in an
Electron `utilityProcess` serving RPC over WebSocket on `127.0.0.1`, guarded by a per-launch secret
and an origin check: crash isolation from the windows without a full server lifecycle.

On Windows, closing the window keeps the Electron app and its backend running behind a tray icon, as
macOS does with no window open, so Leads, PRs and Schedules are still followed. Closing destroys the
window rather than hiding it, which frees the renderer's memory. Unsent messages are saved as the user
types, but a half-written answer to a Question is lost, as it is on quit. Quitting still stops the
backend, and `pnpm dev` quits with its window.

## Considered options

- **No backend** (renderer calls GitHub, main injects the token): least code, but agents need Node,
  and script injected into the renderer could act with the full token.
- **Logic in the main process**: no isolation, and a custom IPC transport for Effect RPC.
- **Independent server or daemon now**: deferred. Because the backend never imports `electron`
  and takes its config from the environment, promoting it is a hosting change. Do it when another
  client appears. Agents outlive the app and run off-machine in the agent host instead (ADR 0007,
  ADR 0016).

## Consequences

The windows outlive a backend crash, but `main` now supervises a second process and restarts it with
a new secret, on the same port while that port is free, and the renderer holds one RPC socket that
can die under it, so every call runs through a runtime that retries and asks `main` for the current
secret each time it reconnects. `main` appends structured backend diagnostics to the log file (ADR 0014).

`main` and the backend talk over the `utilityProcess` message channel, which no other process can
reach. The backend sends diagnostics and its readiness signal over that channel. `main` never probes
the port, so a process that takes it while the backend is down never sees a secret. `main` stops the backend by
asking over the same channel, because a signal on Windows ends the process before its shutdown runs,
and kills it only when it hasn't exited 10 seconds later.
