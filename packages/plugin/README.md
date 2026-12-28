# @glass/plugin

The types a Plugin implements to add a kind of Sandbox to Glass
([why Plugins](../../docs/adr/0008-sandboxes-come-from-provider-plugins.md)). The contract lives in
[`src/index.ts`](src/index.ts) and uses Promises and `AbortSignal`, so a Plugin needs no Effect.

![How Glass runs Threads locally and in Sandboxes made by provider Plugins](agent-host.svg)

Every Thread runs in an agent host: a small Node server, built from Glass's own code, that
drives Claude Code, pi or Codex, keeps a journal of numbered events, and serves RPC over WebSocket.
Local Threads start it as a child process. For a Sandbox Thread, the provider makes the Sandbox in
the steps below, and its `startHost` copies in and starts the host bundle Glass hands it, with the
token, port, and address in its environment.
Glass then reaches the host through `target` and keeps the transcript in SQLite, resuming from the
last saved event after a dropped connection. After a Glass upgrade that changes how Glass talks to
the host, Glass calls `startHost` again to replace the one the Sandbox still runs.

## Making a Sandbox

A Sandbox that Glass hasn't saved, or whose creation is cancelled midway, can be left running with
nothing to delete it. So a provider makes one in three steps, and Glass saves its `state` between the
first two:

1. `prepare` checks logins and names the Sandbox. **It must not allocate anything**, because Glass can
   cancel it and has nothing saved to delete a Sandbox by. The types can't catch this mistake.
2. `allocate` makes the Sandbox. Glass never cancels it, and waits for it even when the user removes
   the Thread, so keep it to the one call that can't be cancelled safely.
3. The function `allocate` resolves to does the rest, such as cloning the repository. Glass can cancel
   it.

When step 2 or 3 fails or is cancelled, or Glass was killed during one and starts again, it calls
`remove` with the saved `state`. `allocate` may never have made that Sandbox, so `remove` then throws
`glass.sandboxGone()`.

## Writing one

To write one, start from [`examples/fake-sandboxes`](../../examples/fake-sandboxes), see real
ones in [`examples/vercel-sandboxes`](../../examples/vercel-sandboxes),
[`examples/upstash-boxes`](../../examples/upstash-boxes), and
[`examples/docker-sandboxes`](../../examples/docker-sandboxes), or paste
[`examples/sandbox-provider-prompt.md`](../../examples/sandbox-provider-prompt.md) into your coding
agent.
