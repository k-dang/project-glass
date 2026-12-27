# Every Thread runs in an agent host, on this device or in a Sandbox

Threads run on this device and in Sandboxes, and Glass must render a structured transcript, answer
Permission requests, Steer, and survive dropped connections for both. So every Thread runs inside an
agent host: a small Node server built from Glass's own code that drives Claude Code through the
Claude Agent SDK (pointed at the user's installed `claude`), pi through `pi --mode rpc` and Codex
through `codex app-server`, keeps a journal of numbered events, and serves Effect RPC over
WebSocket. The backend starts a host as a child process for local Threads; in a Sandbox, its
provider starts the same host (ADR 0011). The backend persists every event in SQLite as the
transcript of record and, after a dropped connection, asks the host for the events after the last
one it saved. Local and Sandbox Threads differ only in where the host runs. [How Threads
run](../architecture/agent-threads.md) shows the parts.

The backend stays in its `utilityProcess` (ADR 0001): Threads run off-machine, and outlive the app
(ADR 0016), through the host rather than by promoting the backend to a daemon.

Building Claude Code Threads confirmed the SDK over driving `claude` stream-json directly: the
SDK is the stream-json control protocol, already written and kept in step with the CLI. Glass pins
its version and asks for Claude Code's own system prompt. A Thread names no settings sources, so the
SDK loads the user, project, and local settings as the CLI does; an Agent review's Thread asks for
none.

pi has no Permission requests of its own. The host gives pi an extension that holds every tool call
until the host answers, so the host applies the Permission mode, a change takes effect without
restarting pi, and a call the host can't rule on is blocked. The extension's requests carry a token
that only it and the host know, so the user's own extensions can't pass for it, and their dialogs
stay Questions. A tool counts as read-only, or as Glass's own, by where pi says it came from, since
an extension can register any name. Accept edits covers only files in the Thread's folder, as
Codex's does. The extension guards what the agent asks for, not the user's own extensions, which run
inside pi with the user's full access.

## Considered options

- **Threads inside the backend, with a separate remote path**: no second process locally, but
  two ways of driving a Thread, two sets of reconnect behaviour, and two fakes.
- **A hosted agents service's threads for Sandboxes**: no provisioning in Glass, but no Permission
  requests, images, or model changes, and its contract is private and changes often.
- **Streaming over a sandbox SDK's command runner with a FIFO**: no server to ship, but output
  produced while disconnected is lost and the shell plumbing is fragile.
- **Raw `claude -p` stream-json**: agent tasks use the CLI because they need one completion (ADR
  0004); Threads need permission callbacks, questions, interrupts, and model and Permission
  mode changes, which the SDK already wraps.
- **pi-durable for the Global chat**: an in-process agent harness that saves each step, so a restart could
  resume a Turn. It was experimental in November 2026, would give the Global chat a second runtime and
  transcript beside every other Thread's, and calls models directly instead of through the user's own
  `pi` and its logins (ADR 0004).

## Revisit when

- An Agent harness offers its own remote protocol that covers Permission requests, Steer, and
  reconnecting, which could replace the host for that harness.
- pi-durable stops being experimental, or users lose enough Global chat Turns on quit to complain.
- The SDK falls behind the CLI, or hides something Glass needs from the control protocol.
