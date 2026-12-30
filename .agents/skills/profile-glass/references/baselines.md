# Baselines

`baseline` measures the built app's startup and a fixed set of workloads the same way every time and writes one summary; `compare` prints two summaries side by side. Measure before and after a change on the same machine, back to back:

```sh
node $P baseline --out before            # on the base commit; builds what changed unless --no-build
node $P baseline --out after             # on the change
node $P compare .verify/baselines/before.json .verify/baselines/after.json
```

It starts its own `--demo` run at `--scale threads=500,turns=40,files=150,heavy=2` (keys given with `--scale` replace those defaults and the rest stay; `compare` warns when two scales differ), then stops it. The first launch prepares a fresh home. The summary records it separately in `firstLaunch`. Its `commandMs` runs from starting the launch helper through successful exit, including any rebuild unless you passed `--no-build`, demo preparation and waiting for the painted Dashboard; baseline then runs `seeded` before it relaunches. The other three timings start at Electron spawn. Dashboard content can render while hidden. If Chromium never reports first contentful paint, that metric is omitted. Check `baseline.log` for snapshot reuse and overlapping setup times. Compare shows each first launch separately because one sample cannot establish a trend. Then it relaunches Glass `--launches` times (default 8) on the same data. Each launch records its startup, waits until the renderer has gone two seconds without a long task, runs two unmeasured rounds of the workloads (a view's first visits in a renderer load its code and data and run slower; the second is measured and dropped, so every kept round starts from the same state), and then records `--repeats` rounds (default 2) of every workload. A full baseline takes about twelve minutes. Spreading the rounds over launches matters: repeats inside one renderer agree with each other but can sit 15% off another launch's.

| Workload       | Action, then the marker it waits for                                            |
| -------------- | ------------------------------------------------------------------------------- |
| `startup`      | Electron's spawn, then a Dashboard To-do, which needs the backend               |
| `threads-list` | the Threads rail, then a seeded `scale/` Thread in the list                     |
| `open-thread`  | the newest seeded Thread, then its transcript                                   |
| `open-heavy-thread` | a Thread whose Turns each hold 36 steps of text and tool calls, then its transcript |
| `switch-thread` | back to the first of two such Threads, both still mounted, then its transcript |
| `pr-changes`   | Changes on "Wide change across 150 files", opened on Overview, then a diff line |

Startup gives `windowMs` (spawn to the renderer's navigation start), `firstPaintMs` (to its first contentful paint; the main process shows the window on `ready-to-show`, which fires on that paint) and `contentMs` (to the frame showing the marker). The other workloads give `readyMs`, from the click to the first painted frame showing the marker, checked once a frame, and `mainThreadMs`, the main thread's busy time from just before the click through the settle. Work that runs after the marker paints, such as rendering the rest of a transcript, shows only in `mainThreadMs`. After the clicks that lead up to it, the measured one waits until the renderer has gone half a second without a long task. Each sample settles for two seconds and collects garbage before measuring `heapMiB` and `domNodes`. The baseline includes `rendererRssMiB` and, on Windows, `rendererCommitMiB` when those counters are available. The click workloads also add `estimatedLaterJsonKiB`, the estimated JSON size in KiB of subscription values after the first during the window. SQL counts, the slowest RPC and stalls aren't kept, because background refreshes landing in a window make them noise; use `trace` for those. After each sample the workload puts back what Glass remembers (the PR goes back to Overview and the list), so every round starts alike. A run fails rather than measures when a marker never shows or already shows before its click, which means the fake data or the UI moved; fix the marker in `.agents/skills/profile-glass/scripts/baseline.ts`.

The summary in `.verify/baselines/<out>.json` holds the commit, whether the tree was dirty, the scale, the counts, and every sample of every metric. `compare` prints each side's median, the change, and each side's spread: the middle half of its samples as a share of its median. It marks `*` only where the change is at least 10% and the two sides' middle halves don't overlap. Where either side's spread is over 15% it prints `noisy` instead of judging, and `baseline` itself warns when its timings spread that wide. Where either side has fewer than three samples it prints `few`. The rule lives in `.agents/skills/profile-glass/scripts/verdict.ts`.

What it can see depends on the machine being quiet. On a quiet machine, startup and `threads-list` timings spread 2–4%, and two back-to-back startups' medians agreed within 2%, so a change of 10% or more in them shows. `open-thread` hasn't had a quiet run since its second warm-up round was added; before that, its first measured round read about 190ms against 105ms after. `pr-changes.readyMs` is one or two frames (17–40ms), so it can't see a change under a frame. Under outside load, such as another Glass, a build or a test suite, timings spread 20–45% and medians moved up to 50% between back-to-back runs. Load comes and goes within minutes, so a quiet `before` and a busy `after` disagree; `compare` then says `noisy`. Run both when nothing else loads the machine, and rerun any side that warned. Summaries stay out of git: their numbers hold for one machine under one load.

To add a measurement, add a `Measurement` to `MEASUREMENTS` in `.agents/skills/profile-glass/scripts/baseline.ts`: it starts as the measured action does and returns a function that, after the settle, gives its named numbers.

## Development startup

`baseline` measures the built app. `dev-baseline` measures `pnpm dev:fake` itself (`scripts/dev.ts --fake --background`, run without pnpm), with its window kept invisible:

```sh
node $P dev-baseline --out before            # --rounds 3 by default; --scale applies to everyday only
node $P dev-baseline --out after
node $P compare .verify/baselines/before.json .verify/baselines/after.json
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
- **Agent setup**: `servicesMs` above; for `switch`, also `permissionRequestMs`, from the backend connecting to Claude Code's Permission request reaching `WatchNeedsYou`.
- **Rendering**: `electronMs` (when Electron starts) and `windowMs`, from there to the visible window: the backend's boot inside Electron, the renderer and the Dashboard's paint.
- For `reset` only: `quitMs`, until the old window has quit, and `retireMs`, from there to the new demo services starting. The launcher removes the old demo home in the background, so `retireMs` doesn't include that removal.

`.verify/baselines/<name>.json` records `launcher: "dev"`, the full commit SHA, whether the tree was dirty, the scale, the platform, every sample with its cache state and phases, and `metrics` keyed `<transition>.<metric>` for `compare`. The cache state says whether the dev build manifests and a demo snapshot existed; the launcher still checks them against the sources. `dev-baseline.log` beside the run holds every launcher line with its time. A run fails rather than drops a metric when a phase its transition always has is missing, which means a launcher line was reworded; fix the pattern in `.agents/skills/profile-glass/scripts/devStartup.ts`.

It refuses to start while any process from this checkout runs, since `dev:fake` shares the checkout's dev builds. Each `cold` deletes `apps/*/dist-dev`. Every launch points `TEMP` at `.verify/<name>/tmp`, so demo homes and snapshots stay out of the shared temp folder, and removes it at the end. The demo services hand Glass only their own isolated environment and local fakes. A round takes several minutes, most of it the cold build; the same quiet-machine rules as `baseline` apply.
