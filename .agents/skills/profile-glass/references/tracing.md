# Backend and agent host traces

Every `launch` starts a local OTLP/HTTP receiver and points the backend at it with the standard `OTEL_*` variables; the backend hands them to the agent host. Every span either process ends lands as a JSON line in `evidence/spans.jsonl`, tagged `glass-backend` or `glass-agent-host` in `service`. `trace` reads those spans for a window while you drive a workload from a second shell, the way `memory` does:

```sh
node $V launch --demo --scale threads=500,turns=40,busy=3
node $V seeded                                   # so seeding stays out of the trace
node $V trace --seconds 20 --out open-thread     # shell 1
node $V js-click --selector 'nav a[aria-label="Threads"]'   # shell 2, then open a Thread
```

`--scale` sets the conditions: the demo helper reads it as `GLASS_FAKE_SCALE` to decide how much data to seed. Its keys are `threads` (Threads seeded in the database), `turns` (ended Turns in each of them), `prs` (extra Needs review PRs in `octo-org/api-gateway`), `busy` (Threads whose agent keeps working until stopped), `settled` (how many of the seeded Threads have a merged PR, so they list as Settled; at most `threads`), `heavy` (Threads named `heavy/transcript-<n>`, each with `turns` Turns of 36 steps of text and tool calls), and `files` (one more Needs review PR in `octo-org/api-gateway`, "Wide change across <n> files", the same generated files as the fake GitHub's `octo-org/glass#101`). Measure the same workload at two scales to see what grows with the data.

Drive a measured workload with `js-click`, not `click` or `type`. Those find their target in the accessibility tree, which turns on the renderer's accessibility and closes a DevTools session, and that distorts renderer timing and can stall a busy renderer for minutes.

`evidence/<out>.jsonl` holds every span that ended in the window, then one `{"summary": ...}` line. The report has four sections, each saying so when the window recorded nothing:

- **SQL**: statements grouped by query text, in three top-ten tables: by total time, by maximum time, and by call count. node:sqlite is synchronous, so a statement's time is time the backend's only JS thread was blocked. High total with a low maximum is a statement run too often; a high maximum is one slow query.
- **RPCs**: the 15 slowest RPCs the backend and agent host handled, across both, with when they started relative to the window. A backend RPC that calls the agent host shows twice, once per service. `Watch` subscriptions are left out, since their span lasts until the window unsubscribes.
- **Stalls**: each `backend.stall` span, the time the backend's event loop was late (`delay_ms`), with the SQL from the same service that overlapped it, longest first. A stall with no SQL beside it is JS work, not the database.
- **Streams**: `stream.value` spans per subscription RPC: how many subscriptions started, the slowest first value (`since_subscribe_ms` of value 0), then the count and estimated total and maximum JSON sizes of later values. `estimated_json_bytes` measures a separate JSON encoding before the RPC schema runs. A dash means at least one size was unavailable, so baseline omits the metric for that sample. Large later values can indicate redundant updates.

Spans reach the receiver within a second of ending, so `trace` waits briefly after the window before reading them. `otlp-receiver.log` in evidence notes any request it could not read.
