---
name: profile-glass
description: Diagnose Glass performance problems, measure renderer or process memory, trace backend and agent host work, compare startup and interaction benchmarks, or interpret the Bench CI verdict.
---

# Profile Glass

Name the action, the observable end state and the metric you need.

Two commands do the work, both run from the repo root. `glass-profile.ts` measures; `glass-verify.ts` launches, drives and stops Glass. The guides call them `$P` and `$V`:

```sh
P=.agents/skills/profile-glass/scripts/glass-profile.ts
V=.agents/skills/verify-glass/scripts/glass-verify.ts
```

In PowerShell, write `$P = "..."` and `$V = "..."`. Run `node $P help` for the options.

## Choose a measurement

| Question | Guide |
| --- | --- |
| Which process or view retains memory after leaving it? | [Memory sampling and sweeps](references/memory.md) |
| Which objects hold the renderer's memory? | [Heap snapshots](references/memory.md#what-holds-the-memory) |
| What is using memory in the `pnpm dev` window Kevin has open? | [Attaching to it](references/memory.md#the-window-kevin-has-open) |
| Which SQL queries, RPCs, event loop stalls or subscription updates accompany the action? | [Backend and agent host traces](references/tracing.md) |
| How long until the result paints, and what kept the main thread busy? | [Renderer profiles](references/renderer.md) |
| Did a change affect startup, opening Threads or viewing PR changes? | [Built app baselines](references/baselines.md) |
| Which phase slowed down a cold start, reset or warm start of `dev:fake`? | [Development startup](references/baselines.md#development-startup) |
| What did the PR benchmark measure and how did it reach its verdict? | [CI benchmarks](references/ci-benchmarks.md) |

## Investigate a live workload

Use one isolated run with local fakes. Follow the selected guide's launch instructions if it supplies them. Otherwise choose a [launch mode](../verify-glass/references/launch-options.md) for your data. For example, start a repeatable Thread workload with the commands below. Never pipe `launch` on Windows.

```sh
node $V launch --demo --scale threads=500,turns=40,busy=3
node $V seeded
node $V doctor
```

Save the run ID and pass `--run <id>` in both shells if multiple runs exist. Wait for seeding to finish before recording. Start `memory`, `trace` or `profile` in one shell and drive the workload in another. Follow the selected guide for the exact steps.

Use `js-click` for measured actions. Accessibility lookups from `click` and `type` can distort timings or stall the renderer. Choose an `--until` marker that appears only after the click. For data loads, report the frame showing that marker.

Always run `node $V stop --run <id>` for manual launches, including partial failures. Check that the backend port closed. Keep the relevant files from `.verify/<id>/evidence/`. Never kill Electron by name. See [troubleshooting](../verify-glass/references/troubleshooting.md) if cleanup fails.

## Compare revisions

`baseline`, `dev-baseline` and `bench` manage their own launches. Keep the machine quiet and the workload and scale consistent. A cold `dev-baseline` clears this checkout's `apps/*/dist-dev` and requires other processes from the checkout to exit first.

Report the revisions, scale, metric, sample count, spread and evidence paths. Treat noisy or undersampled results as inconclusive. Use a targeted trace or profile to investigate the cause of a measured change.
