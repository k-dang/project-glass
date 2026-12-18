---
name: verify-glass
description: Launch the Glass Electron desktop app in an isolated instance, drive its window over the Chrome DevTools Protocol (accessibility-tree clicks, text waits, screenshots), and capture evidence. Use to prove a Glass change works the way a user sees it, to reproduce a Glass bug end to end, or to check the standalone backend's HTTP surface.
---

# Verify Glass

Glass is an Electron app (`apps/desktop`) whose window loads its built React renderer (`apps/desktop/dist/renderer`) from `glass://app/index.html` and talks to an Effect backend (`apps/server`) that the main process runs in a `utilityProcess` on a random `127.0.0.1` port. All driving goes through one helper:

```sh
node .agents/skills/verify-glass/scripts/glass-verify.ts <command>   # `help` lists commands
```

Read [`features/README.md`](features/README.md) before driving; each feature file there is the recipe.

## Launch

Run from the repo root. First time in a checkout: `mise trust && mise install && pnpm install`.

```sh
V=.agents/skills/verify-glass/scripts/glass-verify.ts
node $V launch                                  # fake GitHub, Claude Code and pi off; no model charges
node $V launch --real-agents                    # your Claude Code and pi; may incur charges
node $V launch --github fake --fake-mode 401    # fake GitHub: ok | 401 | 500 | down | busy-500
node $V launch --no-credentials                 # no token env vars, gh hidden from PATH
node $V launch --github fake --fail-backend-start  # the backend exits as it starts
node $V launch --demo                           # pnpm dev:fake's workspace with its live Threads started
                                                # Claude Code runs the pinned claude on a fake Anthropic API
                                                # Codex runs your installed codex on a fake Responses API
node $V launch --demo --scenario empty          # ordinary server, fresh workspace, local providers
node $V launch --demo --scenario permission     # one waiting Claude Code Permission request, after seeded
node $V launch --demo --scale threads=500,turns=40,busy=3   # the everyday demo size; see Performance
node $V seeded                                  # wait for a demo's live Threads; prints "Demo ready in …"
```

`launch` rebuilds only the apps (server, desktop) whose sources, config or installed packages changed since `launch` last built them, or whose build output something else has changed since. `--no-build` skips that and uses the checkout's build as it is. It then starts Electron with `--remote-debugging-port`, its own `--user-data-dir`, and the end-to-end tests' `apps/desktop/e2e/background.cjs` preload, and returns once the window is at `glass://app/index.html` and the backend answers `/health`. Demo launches wait for the Dashboard to render its first local To-dos result, including an empty list; a fresh everyday launch also waits for its Agent review and To-dos. A demo launch returns before its live Threads are seeded: the everyday Inbox requests, the Threads that keep working, the merged PRs and the `busy` Threads, or the permission scenario's request. `seeded` waits until they are, prints the seeding report (everyday's reads "Demo ready in <n> ms from backend connection (…)"), and exits 1 with the seeding error if seeding failed; a failure before the Dashboard paints fails `launch` instead. Run it before relying on that content; `doctor` shows whether seeding is done. Relaunch reuses the same services and home and waits for the renderer to reconnect without requiring the original items. A working Thread may still be active, so `wait` for the UI content you need. It prints `Ready: run <id> ...`; pass `--run <id>` to name the run.

The window stays invisible for the whole run, so launches never cover or take focus from your other windows: it is transparent, never activated, ignores the real mouse, and keeps drawing when covered, so wheel scrolls and frame timings still work. Look at it through `screenshot`. On Linux it stays hidden instead, and draws slowly.

The default demo scenario is `everyday`. Choose `empty` for a first-use workspace with no seeded Threads, Leads or Queue. Try `https://github.com/octo-org/hello-world/pull/1` in Reviews. Choose `permission` to open Inbox with one Claude Code Thread waiting to run `touch notes.txt`. All three run the ordinary backend with a separate local GitHub and scripted providers. `relaunch` preserves the workspace and services. `stop` removes both. Only everyday supports scale. Omit GitHub, credential and real-agent overrides for all three.

After a demo launch is ready, use `node $V fake-github down --run <id>` to drop local GitHub
requests and `fake-github ok` to reconnect. Click **Try again** in Glass. Check the failed request
and successful retry in `.verify/<id>/evidence/services.log`. Demos support `ok` and `down` for connectivity.
Use `fake-github comment` to queue a comment on **Rate-limit the public API** for the next online
GraphQL request. Reload the PR to see it. See [Submitting a Review](./features/submit-review.md).
Use `fake-model hold` before a Turn and wait for "Holding a model response" in that log.
`fake-model release` lets pending Claude Code, pi and Codex replies finish. The hold also affects naming Threads.
Both controls survive relaunch. Check them with `doctor`. Dev exposes the same controls in the
**Demo** menu in its left rail. Dev opens `everyday` without live Threads; its **Start live Threads** control runs the setup a demo launch runs.

Use `relaunch` to keep edits, permission decisions and controls. Use `reset --run <id>` to
discard them and reopen the original demo scenario and scale with the existing build. Evidence
stays under the same run ID. Each reset archives the Electron and backend logs under
`evidence/before-reset-<launch timestamp>/`. To change scenarios, launch a separate run.

Each run is isolated under `.verify/<id>/` (gitignored): its own Electron profile, its own `GLASS_HOME` (so the backend log and data files go to the run, not `~/.project-glass`), its own ports. Several runs can live side by side; then every command needs `--run <id>`.

GitHub defaults to fake. Explicit `--github real` selects live GitHub. With fake GitHub, the backend's `GLASS_GITHUB_API_URL` points at the shared fake in `apps/server/test/fakeGitHub.ts`. It answers `GET /user` as `octocat` (`ok`), HTTP 401, HTTP 500, or a dropped connection (`down`), and `GH_TOKEN` is a dummy. In `ok` mode it also answers the PR list reads (the full read of open PRs, the catch-up search, and checks) with five Needs review PRs (#97–#101, with Passing, Failing, Running, and Unavailable checks), two My PRs (one a draft), and one Reviewing PR per followed repository; a repository named `quiet` has none and one named `busy` supplies 134 Needs review PRs alongside My PRs and Reviewing. `busy-500` answers like `ok` except that every PR list read of the `busy` repository fails with HTTP 500. Listed PRs open into a PR workspace with a one-file diff; `octo-org/glass#101` is the exception, 150 generated files for scroll and memory runs. The Reviewing PR (#94) carries one saved Draft, and the user's own PR #95 has a Review thread, so Drafts, Replies, and submitting a Review run without real GitHub writes. Tours use the shared fake too. That env var is the backend's real GitHub boundary, so everything from the renderer to the HTTP call is production code. Change its answer mid-run with `node $V fake-github <mode>`.

Verify Tours and Agent reviews with `--demo`: they read a checkout, and only the demo workspace’s local GitHub has a git remote. Otherwise Claude Code and pi are off, to prevent accidental paid calls. See [Tours](features/tours.md) for the recipe. Choose `--real-agents` explicitly to use your normal Pi configuration and Claude Code installation; this may incur model charges.

## Doctor

```sh
node $V doctor
```

Read-only. Checks an Electron process serves the run's CDP port, that port belongs to our Electron (prints its version), the window shows the built renderer and its renderer answers, the backend answers `/health` with the run's secret, the folder picker answers `choose-folder`, the helper-owned fake GitHub and the span receiver are up, and the run's server and desktop builds match the checkout's current sources. For `--demo`, it checks the local services process, reports whether the live Threads are seeded or still seeding (a seeding failure is a `FAIL`), and labels agents as local fakes; local fake model APIs answer the pinned real Claude Code and pi, and your installed Codex. Exit code 1 on any `FAIL`. Run it first whenever anything looks off; a build `FAIL` means the sources changed since launch, or `--no-build` used an out-of-date build: start a fresh run without `--no-build`. Relaunch keeps the existing demo services.

## Drive

| Command                                          | Does                                                                                        |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| `text`                                           | prints `document.body.innerText`                                                            |
| `snapshot <name>`                                | prints the accessibility tree as `role "name"` lines, saves `evidence/<name>.aria.txt`      |
| `screenshot <name>`                              | saves `evidence/<name>.png`                                                                 |
| `click --role <role> --name <name> [--times n]`  | finds the element in the accessibility tree and dispatches a real mouse click at its center; `--times 3` selects the paragraph there |
| `js-click --selector <css> [--text <text>] [--until <text>]` | calls `click()` on the first element matching `<css>` whose text contains `<text>`; leaves accessibility off, for measuring. `--until` waits for text the click brings and prints how long it took |
| `hover --role <role> --name <name>`              | moves the mouse over the element, for a tooltip or a control that only a hover shows         |
| `type --role <role> --name <name> --text <text>` | clicks the element, then replaces its contents with `<text>` as a paste would               |
| `paste-image <file>`                             | pastes an image file into the focused element as a synthetic paste event, leaving the system clipboard alone; exit 1 if nothing there takes it |
| `press --key <key> [--meta] [--shift]`           | presses a key such as `Enter` or `ArrowUp` in the focused element, holding ⌘ with `--meta` and Shift with `--shift` |
| `wait --text <text> [--timeout ms]`              | polls body text and accessible StaticText, including shadow-root diffs (default 15s); exit 1 on timeout                                      |
| `scroll --by <pixels> [--x n] [--y n]`           | turns the wheel over the window, for views that load as you scroll                          |
| `memory [--samples n] [--interval ms] [--gc] [--out n]` | samples renderer, worker, and process memory into `evidence/<out>.jsonl`, then prints deltas |
| `memory --sweep [--dwell n] [--gc] [--out n]`     | visits each rail area, samples it, and prints one row per area                              |
| `trace [--seconds n] [--out n]`                  | records the backend's and agent host's spans for n seconds (default 30) into `evidence/<out>.jsonl`, then reports SQL, RPCs, stalls, and streams |
| `profile [--seconds n] [--out n]`                | records the renderer for n seconds (default 30) into `evidence/<out>.trace.json` and `.cpuprofile`, then reports click-to-frame times, long tasks, and CPU self time |
| `choose-folder <folder>`                         | answers the next "Choose folder…" pick with `<folder>`; see [Linking a Local checkout](#linking-a-local-checkout) |
| `choose-folder --cancel`                         | makes the next "Choose folder…" pick return as a cancelled dialog                           |
| `fake-github <mode>`                             | changes the fake GitHub's answer or queues a demo comment                                   |
| `fake-model <hold or release>`                   | holds or releases demo model responses                                                      |
| `kill-backend`                                   | kills the window's current backend process, as a crash would                                |
| `seeded`                                         | waits until the demo's live Threads are seeded, then prints the seeding report              |
| `reset`                                          | discards demo changes and reopens the same scenario and scale with controls restored; run `seeded` again before using live Threads |
| `close-window`                                   | closes the window, which leaves Glass running in the tray on Windows                        |
| `launch-again`                                   | starts a second copy on the run's data, and waits for it to open the running one's window and exit (Windows) |
| `relaunch`                                       | quits Glass, then opens it again on the same run's data         |
| `quit`                                           | quits Glass but keeps the run, so `relaunch` can reopen it |

`snapshot`, `click` and `type` act on the page open in a [Browser pane](features/browser-pane.md) with `--pane`, and on the Glass window without it.

Target elements by accessible role and name from a `snapshot` (e.g. `--role button --name "Try again"`), never by coordinates. Use `wait`, not `sleep`, after any action that triggers an RPC.

For anything not covered, `node $V doctor` prints the CDP port; `http://127.0.0.1:<port>/json/list` gives the page's WebSocket URL for raw CDP.

## Linking a Local checkout

A Local Thread or Lead runs in a Local checkout: a git work tree whose remote (`origin` first, else any) is a GitHub URL for the repository. Glass links the top level of the work tree holding the chosen folder, so any folder inside this checkout, `.verify/` included, links `k-dang/project-glass` unless it is a clone of its own.

The native folder dialog is outside the window, so every `launch` preloads `scripts/folder-pick.cjs` into Electron's main process, replacing `dialog.showOpenDialog`: each pick takes the answer `choose-folder` set and clears it, and with nothing set returns as a cancelled dialog, so no native dialog opens. Electron logs each pick as `glass-verify: folder pick answered <path>` or `... cancelled`. The answer lives in the run's `state/`, so side-by-side runs keep their own; Glass outside a `launch` has no preload and opens its real dialog. If the preload is never loaded or can't replace the picker, `launch` and `doctor` fail on the folder picker; `electron.log` holds any error the preload hit.

1. Make the clone under `.verify/`. With `--github real`, `git clone` the repository. With fake GitHub, make a bare repository with one commit, then clone it under its GitHub URL: `git clone -c url.<bare repo's absolute path>.insteadOf=https://github.com/<owner>/<repo>.git https://github.com/<owner>/<repo>.git <folder>`. On `--demo`, clone `octo-org/api-gateway`: it is followed but not linked, and a Thread started in it uses local fake providers.
2. Open New Thread or New Lead, open the `Repository` combobox, and snapshot: the repository is missing from its options.
3. `node $V choose-folder <folder>`, then `click --role option --name "Choose folder…"`.
4. `wait --text "<owner>/<repo>"`: the Repository combobox now shows it. A refused folder shows Glass's own `Glass can't use that folder` alert instead.

This proves everything from the click onward: IPC, the renderer, the backend linking the checkout and validating the folder. The native dialog itself, its look and its parent window, is never shown.

## Memory

`memory` samples a live run, writes one JSON line per sample to `evidence/<out>.jsonl`, and prints what moved:

```sh
node $V memory --samples 30 --interval 1000 --out baseline
```

Each line holds the renderer's V8 heap, Blink counters and DOM counts, every worker target's own heap, and every process under the app's main process with its role and memory. The renderer numbers come from CDP (`Performance.getMetrics`, `Runtime.getHeapUsage`, `Memory.getDOMCounters`); worker heaps need `Target.setAutoAttach`, because a worker's V8 isolate is not part of the page's numbers. Process figures come from the OS (`Get-CimInstance Win32_Process`, or `ps`), because CDP cannot see RSS, the GPU process, main, or the backend.

Each process and each role total has `rssBytes` and `commitBytes`. The tables display MiB. RSS counts shared pages once per process, so its sum is an upper bound. Windows reports both the working set and commit charge. The sampler converts [Win32_Process](https://learn.microsoft.com/en-us/windows/win32/cimwin32prov/win32-process) page file usage from KiB. On other platforms, [ps](https://man7.org/linux/man-pages/man1/ps.1.html) supplies RSS in KiB. Commit is unavailable there.

A missing process memory counter is `null`, including in a total that depends on it. A dash indicates a missing reading. The summary omits counters with no readings. Compare the same measure on the same platform.

`--gc` collects garbage before each sample. Without it, `DOM nodes` counts nodes the collector has not reached yet, so leaving a page can look like it kept its DOM; with it, the count is what is actually retained. Prefer `--gc` when comparing areas or judging whether a view released anything.

`--sweep` walks the rail: Dashboard, Reviews, To-dos, Threads, Activity, Settings, then Dashboard again. It settles for two seconds after each click, takes `--dwell` samples labelled with the area, and prints one row per area:

```sh
node $V memory --sweep --dwell 4 --gc --out areas
```

Compare `renderer RSS` or, on Windows, `renderer commit` across rows to isolate UI memory. Each includes all renderer processes. Totals include Electron and its child processes, including the backend. The separate demo services process is outside that tree.

Measure a workload, not an idle window: what matters is what it adds and what it keeps afterwards. The repeatable one is the fake's 150-file PR (see [Changed files](features/changed-files.md)). `memory` runs in the foreground for the whole sample window, so drive from a second shell:

```sh
node $V launch --github fake            # follow octo-org/glass; open "Wide change across 150 files"
node $V memory --samples 80 --out baseline   # shell 1
node $V js-click --selector '[role="tab"]' --text Changes   # shell 2, then scroll --by 9000 to the last file
```

Sampling is read-only, but it attaches a debugger to the window's target, which fails while DevTools is open on that window.

## Performance

Every `launch` starts a local OTLP/HTTP receiver and points the backend at it with the standard `OTEL_*` variables; the backend hands them to the agent host. Every span either process ends lands as a JSON line in `evidence/spans.jsonl`, tagged `glass-backend` or `glass-agent-host` in `service`. `trace` reads those spans for a window while you drive a workload from a second shell, the way `memory` does:

```sh
node $V launch --demo --scale threads=500,turns=40,busy=3
node $V seeded                                   # so seeding stays out of the trace
node $V trace --seconds 20 --out open-thread     # shell 1
node $V js-click --selector 'nav a[aria-label="Threads"]'   # shell 2, then open a Thread
```

`--scale` sets the conditions: the demo helper reads it as `GLASS_FAKE_SCALE` to decide how much data to seed. Its keys are `threads` (Threads seeded in the database), `turns` (ended Turns in each of them), `prs` (extra Needs review PRs in `octo-org/api-gateway`), `busy` (Threads whose agent keeps working until stopped), `settled` (how many of the seeded Threads have a merged PR, so they list as Settled; at most `threads`), and `files` (one more Needs review PR in `octo-org/api-gateway`, "Wide change across <n> files", the same generated files as the fake GitHub's `octo-org/glass#101`). Measure the same workload at two scales to see what grows with the data.

Drive a measured workload with `js-click`, not `click` or `type`. Those find their target in the accessibility tree, which turns on the renderer's accessibility and closes a DevTools session, and that distorts renderer timing and can stall a busy renderer for minutes.

`evidence/<out>.jsonl` holds every span that ended in the window, then one `{"summary": ...}` line. The report has four sections, each saying so when the window recorded nothing:

- **SQL**: statements grouped by query text, in three top-ten tables: by total time, by maximum time, and by call count. better-sqlite3 is synchronous, so a statement's time is time the backend's only JS thread was blocked. High total with a low maximum is a statement run too often; a high maximum is one slow query.
- **RPCs**: the 15 slowest RPCs the backend and agent host handled, across both, with when they started relative to the window. A backend RPC that calls the agent host shows twice, once per service. `Watch` subscriptions are left out, since their span lasts until the window unsubscribes.
- **Stalls**: each `backend.stall` span, the time the backend's event loop was late (`delay_ms`), with the SQL from the same service that overlapped it, longest first. A stall with no SQL beside it is JS work, not the database.
- **Streams**: `stream.value` spans per subscription RPC: how many subscriptions started, the slowest first value (`since_subscribe_ms` of value 0), then the count and estimated total and maximum JSON sizes of later values. `estimated_json_bytes` measures a separate JSON encoding before the RPC schema runs. A dash means at least one size was unavailable, so baseline omits the metric for that sample. Large later values can indicate redundant updates.

Spans reach the receiver within a second of ending, so `trace` waits briefly after the window before reading them. `otlp-receiver.log` in evidence notes any request it could not read.

### Renderer

`profile` measures the renderer's own time the same way: start it, then drive the workload with `js-click` from a second shell. Each `js-click` takes a few seconds to start, so leave the window room.

```sh
node $V js-click --selector 'nav a[aria-label="Dashboard"]'                     # start from elsewhere
node $V profile --seconds 25 --out open-thread                                  # shell 1
node $V js-click --selector 'nav a[aria-label="Threads"]' --until "scale/rate-limiter-499"   # shell 2
node $V js-click --selector 'a[aria-label="scale/session-timeout-500"]' --until "Step 40:"
```

It records a CDP trace of the window with V8's CPU sampler on, saved as `evidence/<out>.trace.json` (open it in DevTools' Performance panel) and the main thread's samples as `evidence/<out>.cpuprofile`. The report has three sections:

- **Clicks**: one row per `js-click` in the window, timed from the click to the first frame presented after the main thread's next commit (`next frame`), and with `--until`, to the first frame presented after the text appeared (`shown frame`). `js-click` leaves a `performance.mark` at the click and when the text appears; the frames come from the trace's `PipelineReporter` events, so a time is accurate to about a frame. `--until` text must not show before the click: `js-click` refuses it, since it would time nothing. Use `shown frame` for anything that loads data first, such as opening a Thread; `next frame` is only the first response.
- **Long tasks**: main-thread tasks over 50ms, longest first, with the time in them spent on style and on layout and the script function with the most self time.
- **CPU**: the main thread's self time by function, then by owner: `app` for `apps/desktop/src`, a package name for its `node_modules`, `native` for DOM and V8 built-ins. Functions are mapped to source through the renderer's source maps. A native function is shown with the script function that called it, so a forced style recalc reads as `getPropertyValue ← <caller>`. `(program)` is the browser's own work outside script (style, layout, paint); the long-task columns split it.

React commit time is not measured: production React reports none, and React's own timing needs its profiling build, which Glass doesn't ship. The `react-dom` owner row is the stand-in. `--until` checks `document.body.textContent` on every DOM mutation until the text shows, which adds a little main-thread time to that click.

## Baselines

`baseline` measures the built app's startup and a fixed set of workloads the same way every time and writes one summary; `compare` prints two summaries side by side. Measure before and after a change on the same machine, back to back:

```sh
node $V baseline --out before            # on the base commit; builds what changed unless --no-build
node $V baseline --out after             # on the change
node $V compare .verify/baselines/before.json .verify/baselines/after.json
```

It starts its own `--demo` run at `--scale threads=500,turns=40,files=150` (keys given with `--scale` replace those defaults and the rest stay; `compare` warns when two scales differ), then stops it. The first launch prepares a fresh home. The summary records it separately in `firstLaunch`. Its `commandMs` runs from starting the launch helper through successful exit, including any rebuild unless you passed `--no-build`, demo preparation and waiting for the painted Dashboard; baseline then runs `seeded` before it relaunches. The other three timings start at Electron spawn. Dashboard content can render while hidden. If Chromium never reports first contentful paint, that metric is omitted. Check `baseline.log` for snapshot reuse and overlapping setup times. Compare shows each first launch separately because one sample cannot establish a trend. Then it relaunches Glass `--launches` times (default 8) on the same data. Each launch records its startup, waits until the renderer has gone two seconds without a long task, runs two unmeasured rounds of the workloads (a view's first visits in a renderer load its code and data and run slower; the second is measured and dropped, so every kept round starts from the same state), and then records `--repeats` rounds (default 2) of every workload. A full baseline takes about six and a half minutes. Spreading the rounds over launches matters: repeats inside one renderer agree with each other but can sit 15% off another launch's.

| Workload       | Action, then the marker it waits for                                            |
| -------------- | ------------------------------------------------------------------------------- |
| `startup`      | Electron's spawn, then a Dashboard To-do, which needs the backend               |
| `threads-list` | the Threads rail, then a seeded `scale/` Thread in the list                     |
| `open-thread`  | the newest seeded Thread, then its transcript                                   |
| `pr-changes`   | Changes on "Wide change across 150 files", opened on Overview, then a diff line |

Startup gives `windowMs` (spawn to the renderer's navigation start), `firstPaintMs` (to its first contentful paint; the main process shows the window on `ready-to-show`, which fires on that paint) and `contentMs` (to the frame showing the marker). The other workloads give `readyMs`, from the click to the first painted frame showing the marker, checked once a frame. Each sample settles for two seconds and collects garbage before measuring `heapMiB` and `domNodes`. The baseline includes `rendererRssMiB` and, on Windows, `rendererCommitMiB` when those counters are available. The click workloads also add `estimatedLaterJsonKiB`, the estimated JSON size in KiB of subscription values after the first during the window. SQL counts, the slowest RPC and stalls aren't kept, because background refreshes landing in a window make them noise; use `trace` for those. After each sample the workload puts back what Glass remembers (the PR goes back to Overview and the list), so every round starts alike. A run fails rather than measures when a marker never shows or already shows before its click, which means the fake data or the UI moved; fix the marker in `scripts/baseline.ts`.

The summary in `.verify/baselines/<out>.json` holds the commit, whether the tree was dirty, the scale, the counts, and every sample of every metric. `compare` prints each side's median, the change, and each side's spread: the middle half of its samples as a share of its median. It marks `*` only where the change is at least 10% and the two sides' middle halves don't overlap. Where either side's spread is over 15% it prints `noisy` instead of judging, and `baseline` itself warns when its timings spread that wide. Where either side has fewer than three samples it prints `few`. The rule lives in `scripts/verdict.ts`.

What it can see depends on the machine being quiet. On a quiet machine, startup and `threads-list` timings spread 2–4%, and two back-to-back startups' medians agreed within 2%, so a change of 10% or more in them shows. `open-thread` hasn't had a quiet run since its second warm-up round was added; before that, its first measured round read about 190ms against 105ms after. `pr-changes.readyMs` is one or two frames (17–40ms), so it can't see a change under a frame. Under outside load, such as another Glass, a build or a test suite, timings spread 20–45% and medians moved up to 50% between back-to-back runs. Load comes and goes within minutes, so a quiet `before` and a busy `after` disagree; `compare` then says `noisy`. Run both when nothing else loads the machine, and rerun any side that warned. Summaries stay out of git: their numbers hold for one machine under one load.

To add a measurement, add a `Measurement` to `MEASUREMENTS` in `scripts/baseline.ts`: it starts as the measured action does and returns a function that, after the settle, gives its named numbers.

### Development startup

`baseline` measures the built app. `dev-baseline` measures `pnpm dev:fake` itself (`scripts/dev.ts --fake --background`, run without pnpm), with its window kept invisible:

```sh
node $V dev-baseline --out before            # --rounds 3 by default; --scale applies to everyday only
node $V dev-baseline --out after
node $V compare .verify/baselines/before.json .verify/baselines/after.json
```

Each round runs five transitions, each a separate sample:

| Transition | Start                                                                   | Caches at start                    |
| ---------- | ----------------------------------------------------------------------- | ---------------------------------- |
| `cold`     | spawning the launcher, everyday                                         | no dev builds, no demo snapshot    |
| `reset`    | asking that same launcher to reset, as **Reset demo…** in the controls does | builds; the snapshot cold just saved |
| `warm`     | spawning the launcher, everyday                                         | builds and snapshot                |
| `switch`   | spawning the launcher, permission                                       | builds                             |
| `return`   | spawning the launcher, everyday again                                   | builds and snapshot                |

Every sample ends at the same boundary, `readyMs`: the demo window becoming visible, which it does once its scenario's Dashboard has painted (the launcher's `Demo window visible` line). `settledMs` runs on to the launcher's `Ready` line. On a warm start the deferred pack watchers may still be rebuilding after it. Phases come from lines the launcher and demo services already print, all on the harness's clock from the sample's start:

- **Builds**: `desktopBuildMs` (Vite and the desktop build available), `serverBuildMs` (the server build ready and the demo services starting). Absent for `reset`, which rebuilds nothing.
- **Preparation**: `preparationMs`, from the demo services starting to their announcing the workspace. It holds `restoreMs` (snapshot restore) or a cold seed with `snapshotSaveMs`, and `servicesMs` (local GitHub, the fake model API and the agent providers starting). Preparation is a part of the launch, never a stand-in for it.
- **Agent setup**: `servicesMs` above; for `switch`, also `permissionRequestMs`, from the backend connecting to Claude Code's Permission request reaching the Inbox.
- **Rendering**: `electronMs` (when Electron starts) and `windowMs`, from there to the visible window: the backend's boot inside Electron, the renderer and the Dashboard's paint.
- For `reset` only: `quitMs`, until the old window has quit, and `retireMs`, from there to the new demo services starting. The launcher removes the old demo home in the background, so `retireMs` doesn't include that removal.

`.verify/baselines/<name>.json` records `launcher: "dev"`, the full commit SHA, whether the tree was dirty, the scale, the platform, every sample with its cache state and phases, and `metrics` keyed `<transition>.<metric>` for `compare`. The cache state says whether the dev build manifests and a demo snapshot existed; the launcher still checks them against the sources. `dev-baseline.log` beside the run holds every launcher line with its time. A run fails rather than drops a metric when a phase its transition always has is missing, which means a launcher line was reworded; fix the pattern in `scripts/devStartup.ts`.

It refuses to start while any process from this checkout runs, since `dev:fake` shares the checkout's dev builds. Each `cold` deletes `apps/*/dist-dev`. Every launch points `TEMP` at `.verify/<name>/tmp`, so demo homes and snapshots stay out of the shared temp folder, and removes it at the end. The demo services hand Glass only their own isolated environment and local fakes. A round takes several minutes, most of it the cold build; the same quiet-machine rules as `baseline` apply.

### Base against head in CI

The `Bench` workflow (`.github/workflows/bench.yml`) runs on a pull request with the `perf` label, and nightly on main, where it measures main against itself. It builds the merge base and the head in two checkouts on one runner and runs:

```sh
node $V bench --base <checkout> --head <checkout> --out <folder>    # both already built
```

`bench` runs `baseline`'s workloads on both checkouts at once, one launch at a time: base, head, base, head, with the other side's Glass quit. Then it does the same with `dev-baseline`'s `warm` start, after one uncounted cold start per side. It measures 6 built launches of 2 rounds and 3 warm starts per side, and leaves out `estimatedLaterJsonKiB`, whose spans cost 1.5 seconds a sample. With fewer than 6 launches, replays of CI's own samples called `startup` regressed when nothing had changed. It judges the five metrics in `SCENARIOS` (`scripts/benchResult.ts`) with `judge` in `scripts/verdict.ts`, the same function and thresholds as `compare`, so `compare <folder>/base-built.json <folder>/head-built.json` reaches the same verdicts.

| Result         | When                                                                           | `bench` check |
| -------------- | ------------------------------------------------------------------------------ | ------------- |
| `regress`      | a judged metric regressed                                                      | failure       |
| `inconclusive` | none regressed, but one is `noisy` or `few`; or the run failed. Not proven     | neutral       |
| `improve`      | a judged metric improved, and the rest are neutral or improved                 | success       |
| `neutral`      | every judged metric is neutral                                                 | success       |

`pr-changes.readyMs` is reported but not judged. A run that fails (a marker never showed, Glass didn't start, or measuring ran past its limit in `scripts/bench.ts`) also fails the workflow's `measure` job, and the artifact holds both sides' logs. Don't rerun a noisy run until it passes.

The merge base's `bench` measures both sides, so a pull request can't change how it is measured. A pull request that changes the harness is measured by its own, and `harnessFrom` in `bench-result.json` says `head`. The harness is `.agents/skills/verify-glass/scripts`, the workflow, and the build and demo launch files the scripts import (the list is in the workflow). The seeded demo data and `scripts/dev.ts` come from each side's checkout, because they are part of what it measures.

## Evidence

Everything lands in `.verify/<id>/evidence/`: your snapshots and screenshots, plus on `stop`, `electron.log` (main-process stdout), `backend.log` (the backend's and Agent host's output), `fake-github.log` (one line per GitHub request with the mode that answered it), and `spans.jsonl` (see [Performance](#performance)).

Proof standards:

- Drive the real user path: clicks on the window, real backend, real RPC. Never call `window.glass` or the backend directly to _cause_ a state.
- Capture the action and the resulting state: a snapshot/screenshot before and after, not only the final screen.
- Verify side effects alongside the UI: `fake-github.log` proves the click reached GitHub; `stop` prints whether the backend port closed.
- Use fake GitHub for isolated verification. Explicit `--github real` selects live GitHub; isolated storage does not isolate GitHub writes.
- A synthetic Tour proves the app, the checkout, saving, and rendering. Report it as synthetic; live authentication and model output quality require a real-provider run.
- Look at every screenshot with the Read tool; layout or copy that looks off is a finding.

## Cleanup

```sh
node $V stop        # or: node $V stop --run <id>
node $V list        # runs that still have live state
node $V ps          # this checkout's node and Electron processes
```

`stop` requests app shutdown with CDP `Browser.close` without waiting for a protocol reply. It waits for the CDP port to close and the Electron process to exit. When the verification preload cannot confirm a normal quit, including during an in-app relaunch, it follows replacement windows until the port stays closed for 2s. After 15s it falls back to killing the tree of whichever process serves that port, and if Glass still runs it fails and keeps the run state. Otherwise it kills the run's fake GitHub, span receiver and Pi provider, reports whether the backend port closed, copies logs into `evidence/`, and deletes `.verify/<id>/state/`. Evidence survives. Never kill `electron.exe` by name: the user may have their own Glass or another Electron app running. Delete `.verify/<id>/` yourself only once the proof is no longer needed.

If `launch` fails midway, still run `stop --run <id>` so a half-started Electron doesn't linger.

`ps` lists every node and Electron process whose command line points into this checkout, from any run, test, gallery capture or `pnpm dev`, and tags a live run's Electron and fake GitHub with its id. Use it to find what holds a folder (`EBUSY`, `EPERM`) rather than listing processes yourself. A tagged process goes with `stop --run <id>`. An agent host that Glass has forgotten stops itself within a minute (`apps/server/src/agentHost/forgotten.ts`).

## Gotchas

- `launch` keeps a private copy of the built app under `state/apps/`. Rebuilding the checkout leaves running sessions alone. `relaunch` keeps that copy. To try new code, start a fresh run.
- Never pipe `launch` (`| tail`, `| grep`): on Windows the detached app and fake GitHub inherit the pipe, so the pipeline never ends even though `launch` returned. Run it bare or redirect to a file.
- Don't drive the user's own Glass window; it has no debug port anyway. Only drive runs `launch` started.
- `--no-credentials` hides every PATH directory containing `gh`; anything else in those directories is hidden from the app too.
- `wait --text` matches text as rendered, so a heading styled in capitals (such as a Tour overview's `WHERE TO LOOK FIRST`) needs the capitals; a region's accessible name (such as `Saved Tour`) isn't text at all, so check it in a `snapshot`.
- On Windows, run the helper from Git Bash or PowerShell with `node`; it does not depend on a shell. In Git Bash, put `MSYS_NO_PATHCONV=1` before a command with `--text` that starts with `/`, such as `/team:architect`, or it becomes a Windows path.
- A `snapshot` doesn't say which radio or switch is on; look at a screenshot.
