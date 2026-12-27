# Every Thread runs in an agent host, on this device or in a Sandbox

**Decision.** Every Thread runs inside an agent host: a small Node server, built from Glass's own code,
that drives the Agent harness, keeps a journal of numbered events and serves Effect RPC over WebSocket.
The backend saves those events as the transcript of record.

**Why.** Glass needs the same structured transcript, Permission requests, Steer and reconnection in both
places. With one host, local and Sandbox Threads differ only in where it runs.

Each harness is driven through the protocol its maker keeps in step with it: Claude Code through the
Claude Agent SDK, pi through `--mode rpc`, Codex through `codex app-server`. pi has no Permission requests, so the host
gives it an extension that holds each tool call until the host answers. The extension guards what the
agent asks for, not the user's own pi extensions, which run with the user's full access.

## Rejected

- **Local Threads inside the backend, with a separate remote path**: two ways to drive a Thread, two sets
  of reconnect behaviour and two fakes.
- **A hosted agents service for Sandboxes**: no Permission requests, images or model changes, and a
  private contract that changes often.
- **Streaming over a Sandbox SDK's command runner**: loses output produced while disconnected.
- **Raw `claude -p` stream-json**: the SDK already wraps permissions, questions and interrupts.
- **pi-durable for the Global chat**: experimental in November 2026, a second runtime and transcript, and
  it bypasses the user's own `pi` logins.

## Revisit when

- A harness offers its own remote protocol covering Permission requests, Steer and reconnecting.
- pi-durable stops being experimental, or users lose enough Global chat Turns on quit to complain.
- The Claude Agent SDK falls behind the CLI.
