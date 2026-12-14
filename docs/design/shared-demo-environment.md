# One demo environment for Glass

Open a populated Dashboard with `pnpm dev:fake`. Reproduce it in a separate built instance with
`node .agents/skills/verify-glass/scripts/glass-verify.ts launch --demo`. Gallery uses the same
setup for its captures. All three run the ordinary Glass server.

**Phases 1–3 and 5–7 shipped. Phase 4 has not started.** The everyday demo still creates real
agent sessions and saves a snapshot. Replacing that history with replay is a separate decision.

## Current boundaries

- [The workspace launcher](../../apps/server/test/demoWorkspace.ts) starts a private
  [helper process](../../apps/server/test/serveDemoWorkspace.ts) for each run. It configures
  local GitHub, Git remotes, scripted model providers and disposable settings. Each run owns
  its home, Electron profile, ports, service state, logs and child processes.
- Electron starts the ordinary `bin.mjs`. Glass uses the same React components, RPCs, migrations,
  SQLite worker, [agent host](../adr/0007-threads-run-in-an-agent-host.md), Git, pinned Claude Code
  CLI and bundled pi as a regular launch. The external services supply scripted responses.
  The [glossary](../../GLOSSARY.md) reserves Sandbox for the machine running a remote Thread.
  The demo supplies a local Sandbox provider.
- [Everyday setup](../../apps/server/test/everydayDemo.ts) runs a temporary server on a cache
  miss. It creates history through Glass, waits for completed Turns and closes the server before
  the live app opens the database. The helper also owns the local services for the live app.
- [Snapshot restore](../../apps/server/test/demoSnapshot.ts) copies files into a new home and
  adjusts paths and times in the database, Git worktrees and session files. The key covers
  server and demo bundles, bundled pi, scale and any Gallery recordings. Even an unrelated
  server change can force a cold seed. This protects against stale migrations and session formats.
- The production import rule keeps demo fixtures out of application code. The demo window hook
  and readiness checks live in test tooling. Changes to Dashboard markup can affect those checks.

## Startup and readiness

Measure from command start until the expected Dashboard is visible and usable. With dependencies
installed, favorable runs on Kevin's machine give these reference budgets for `everyday`.

| Launch                                                        | Reference budget |
| ------------------------------------------------------------- | ---------------: |
| Warm, reusable builds and a matching snapshot in a fresh home |        About 5 s |
| Cold, preparing history from scratch                          |       About 25 s |

These numbers vary with load, build work and the time to the first Claude request. Three later
warm runs took roughly 18–20 s. Report build time, preparation, live Inbox setup and first paint
alongside the total. Overlapping stages cannot be added together. The original 18.8 s cold and
0.98 s warm samples measured preparation alone, excluding the build, Electron and live setup.

[The demo window](../../apps/server/test/demoWindow.cjs) sends the backend endpoint over private
IPC when setup needs it. Live setup and [Dashboard checks](../../apps/server/test/demoHome.ts)
run concurrently. Both must finish before the window opens. A working Turn can stay active.

| Scenario             | What the first window waits for                                                                             |
| -------------------- | ----------------------------------------------------------------------------------------------------------- |
| `everyday` (default) | Live Inbox requests and PR setup complete. The Queue shows Agent review ready and an open To-do is visible. |
| `empty`              | The Dashboard receives its local To-do result. No demo Threads are created.                                 |
| `permission`         | One Claude Code Permission request reaches the Inbox and the Threads badge appears.                         |

Append `--scenario empty` or `--scenario permission` to either launch command. For example,
`launch --demo --scenario empty` opens a fresh first-use workspace in verification.
A relaunch reconnects to the same home and waits for the local To-do result, even when GitHub
is offline or every To-do has been deleted. Reset starts the same scenario in a fresh home.

## Ownership

[Dev](../../scripts/dev.ts) owns Vite and rebuilds. [Verification](../../.agents/skills/verify-glass/scripts/glass-verify.ts)
owns run IDs, private builds, CDP actions, traces and evidence. [Gallery](../../apps/gallery/capture.ts)
owns recording selection, capture order and comparisons. They share scenario and lifecycle code
in `apps/server/test`.

## Delivery sequence

### 1. Measure the actual wait and remove avoidable delays

**Shipped.** Launch diagnostics separate build work, checkout, snapshot lookup, history creation,
live requests and Dashboard readiness. The verification baseline separates fresh launches from
relaunches. A preselected branch name needs no simulated thinking time. Interactive branch naming
still runs through the ordinary agent runner.

### 2. Establish one definition of ready

**Shipped.** The helper publishes its report only after setup succeeds. The launcher waits for
the visible window and holds rebuilds during startup. Gallery waits for the same Dashboard content.
The live setup verifies the failed Claude Turn in the transcript, then checks that failure and both
requests by Thread ID in one Inbox snapshot before releasing the Global chat reply.

### 3. Run the demo on the production backend

**Shipped.** One-shot tasks use the ordinary runner. For the rate-limit Tour, Claude Code and pi
read the middleware from the checkout. The scripted response requires code unique to the PR head.
This exercises the checkout and tool call as well as answer decoding. A scripted reply can prove
that Glass handled the result. It says nothing about the quality of a live model's reasoning.

### 4. Replay everyday history without a second persistence model

**Not started.** Deferred to a separate effort. Gallery already uses recordings for specific
captures under the [recording policy](../adr/0013-tests-replay-recordings-of-real-agent-harnesses.md).
Everyday history still comes from real sessions. The following experiment is the prerequisite
for changing that.

- Split the existing everyday demo into durable history, external repository state and live
  sessions. Use the current demo as the reference. Keep a small typed description of inputs
  and expected outcomes. Avoid a general scenario language.
- Start with one completed pi Thread. Compare two paths in isolated homes. Create the reference
  through the current real session. For the candidate, use recorded host events, the existing
  transcript reducer and production persistence as in
  [replayedThreads.ts](../../apps/server/test/replayedThreads.ts). Reuse production writes
  under `WriteLock.step`. Do not generate database rows from a second copy of domain rules.
- Compare observable transcript, Activity, Inbox, files, branch and checkout. **Continue the
  Thread through the UI after a restart.** Prove the real agent retains earlier context.
  A transcript alone may lack the CLI's session files, host metadata or Git worktree.
- If replay cannot preserve continuation, retain authentic session creation for those Threads.
  Evaluate a small reusable artifact produced by the real CLI only if measurements justify it.
  Require versioned inputs, isolated copies, relocation and a tested invalidation rule before
  reuse. Never fabricate a resumable session or silently start a new conversation.
- Expand only after that proof. Cover follow-ups, images, Notes, Leads, delegated Threads,
  Issues, merge asks and linked PRs. Validate identity and ordering across relationships,
  including the requirement that a linked merged PR opens after its Thread. Use one time
  origin per run and stable relative offsets. Preserve Gallery's recorded transcript coverage.
- Keep scaled data as a distinct performance workload. Check a representative scaled Thread
  against normal production reads. Avoid turning the bulk SQL optimization in
  [demoScale.ts](../../apps/server/test/demoScale.ts) into the default fixture API.

**Decision.** Compare preparation, full launch, first interaction and continuation against real sessions. Retire snapshots only if fresh construction preserves behavior and meets the measured budget.

### 5. Isolate builds and shorten the launch path

**Shipped.** [Dev builds](../../scripts/devBuild.ts) publish complete sets of files from watcher
manifests. Vite starts before the reuse scan and warms the renderer entry. A warm seeded launch
can defer watchers until the window appears. A type-only edit can refresh the saved input hash
without restarting Electron.

The [server build](../../apps/server/vite.config.ts) separates ordinary runtime output in `dist`,
demo helpers in `dist-demo` and test fixtures in `dist-test`. Dev has its own watch and installed
outputs. Verification pins private copies so checkout builds cannot replace a running app's
workers, assets or agent host. Use `doctor` to check freshness.

### 6. Add scenarios and external controls

**Shipped.** Press **Ctrl+Shift+D** (**Cmd+Shift+D** on Mac) in dev to take local GitHub offline,
queue a PR comment, hold model responses or reset. Verification drives the same services through
`fake-github` and `fake-model`. To exercise a real Permission request in a disposable worktree,
open the permission scenario and allow or deny `touch notes.txt` in Inbox.

### 7. Migrate consumers and retire duplicate paths

**Shipped.** Dev, verification and Gallery use the same workspace helper. Verification's
`--demo` selects the local environment. The ordinary server handles every scenario.
The launchers own teardown, including interrupted preparation. Reset discards demo changes
and clears the controls. Dev keeps the watchers running.

## Verification checklist

| Risk                                    | Evidence                                                                                                                                               |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Partial first window                    | First visible frame and immediate accessibility snapshot on cold, warm and empty launches, plus readiness event order                                  |
| History looks correct but cannot resume | Continue an old Thread through the UI after relaunch. Confirm prior context at the local provider and a new persisted Turn                             |
| Fake bypasses Glass                     | Answer a real CLI permission request, stop a working Turn, start a Tour and Agent review, inspect provider traffic and saved results                   |
| Relationships drift                     | Open a Lead, its Issue and delegated Thread, follow a merged PR, check Inbox ordering and Activity                                                     |
| Review action bypasses GitHub           | Submit a review through the UI and confirm the fake GitHub write. Trigger an external comment separately and observe refresh                           |
| Wrong launch mode                       | Run verification with local GitHub, no credentials, backend failure, scaled demo and Gallery. Exercise real providers only with explicit authorization |
| Cross-run interference                  | Concurrent build, relaunch, reset and interrupted startup with separate homes, ports and evidence                                                      |
| Speedup moves the wait                  | Compare full command-to-usable timings and first interaction with phase 1. Report missed targets and remaining cost                                    |

Follow the [verification recipes](../../.agents/skills/verify-glass/features/README.md).
Drive user actions through the window. Capture before and after evidence and verify side effects.
Use event-driven waits. Keep automated tests focused on boundaries that can silently drift,
especially resumability, readiness after relaunch, and isolation. Keep timing comparisons in
benchmarks. Do not require live credentials or new paid recordings for a routine demo launch.
