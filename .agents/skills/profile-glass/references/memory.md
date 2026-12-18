# Memory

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

Measure a workload, not an idle window: what matters is what it adds and what it keeps afterwards. The repeatable one is the fake's 150-file PR (see [Changed files](../../verify-glass/features/changed-files.md)). `memory` runs in the foreground for the whole sample window, so drive from a second shell:

```sh
node $V launch --github fake            # follow octo-org/glass; open "Wide change across 150 files"
node $V memory --samples 80 --out baseline   # shell 1
node $V js-click --selector '[role="tab"]' --text Changes   # shell 2, then scroll --by 9000 to the last file
```

Sampling is read-only, but it attaches a debugger to the window's target, which fails while DevTools is open on that window.
