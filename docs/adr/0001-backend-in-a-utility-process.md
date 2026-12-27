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

One exception to backend storage is an ordinary Thread reply awaiting acceptance. The renderer
commits it to IndexedDB scoped to the Glass home before clearing the composer, so closing a window
during a disconnect preserves the intent to send. The next window retries with the same message ID.
The backend records that ID alongside the Turn or Queued message and remembers it even after a
cancellation. Steer stays live because replay could redirect a different Turn.

The `glass` command is a second owner client. It connects to the running backend over the same
typed RPCs as the renderer. Commands use the current Glass session, including its GitHub login,
linked checkouts and live Threads. Starting a second backend would give the same saved work two
owners. The CLI therefore asks the user to open Glass when it cannot connect.

## Considered options

- **No backend** (renderer calls GitHub, main injects the token): least code, but agents need Node,
  and script injected into the renderer could act with the full token.
- **Logic in the main process**: no isolation, and a custom IPC transport for Effect RPC.
- **Independent server or daemon now**: deferred. Because the backend never imports `electron`
  and takes its config from the environment, promoting it is a hosting change. The CLI only needs access while
  Glass is running. Agents outlive the app and run off-machine in the agent host instead (ADR 0007,
  ADR 0016).

## Consequences

The windows outlive a backend crash, but `main` now supervises a second process and restarts it with
a new secret, on the same port while that port is free, and the renderer holds one RPC socket that
can die under it, so every call runs through a runtime that retries and asks `main` for the current
secret each time it reconnects. `main` restarts a backend that stops after half a second, then one
second, then two, and gives up when the run after those stops too; a run that lasted a minute starts the count
over. `main` appends structured backend diagnostics to the log file (ADR 0014).

`main` and the backend talk over the `utilityProcess` message channel, which no other process can
reach. The backend sends diagnostics and its readiness signal over that channel. `main` never probes
the port, so a process that takes it while the backend is down never sees a secret. `main` stops the backend by
asking over the same channel, because a signal on Windows ends the process before its shutdown runs,
and kills it only when it hasn't exited 10 seconds later.

On launch the backend atomically publishes its PID, loopback port, instance ID and a separate
random bearer credential in `.project-glass/cli.json` under the Glass home. It removes its own
record on shutdown. A crash can leave one behind. The CLI checks the PID before connecting and
verifies the instance ID over the authenticated socket before sending a command. Losing the socket
fails the command because replaying a write could run it twice.

The bearer works only on `/rpc` without a browser Origin. Anyone who can read the file has the
owner's authority for that launch, including local processes running as the user. The renderer
keeps its own secret and origin check. Outside agents keep their separate MCP access.
