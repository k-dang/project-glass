# Base against head in CI

The `Bench` workflow (`.github/workflows/bench.yml`) runs on a pull request with the `perf` label, and when dispatched on main, where it measures main against itself. It builds the merge base and the head in two checkouts on one runner and runs:

```sh
node $P bench --base <checkout> --head <checkout> --out <folder>    # both already built
```

`bench` runs `baseline`'s workloads on both checkouts at once, one launch at a time: base, head, base, head, with the other side's Glass quit. Then it does the same with `dev-baseline`'s `warm` start, after one uncounted start per side with no dev builds. Both sides share saved demos, and the workflow caches them between runs; only uncounted first launches ever seed one. It measures 6 built launches of 2 rounds and 3 warm starts per side, and leaves out `estimatedLaterJsonKiB`, whose spans cost 1.5 seconds a sample. With fewer than 6 launches, replays of CI's own samples called `startup` regressed when nothing had changed. It judges the metrics marked `judged` in `SCENARIOS` (`.agents/skills/profile-glass/scripts/benchResult.ts`) with `judge` in `.agents/skills/profile-glass/scripts/verdict.ts`, the same function and thresholds as `compare`, so `compare <folder>/base-built.json <folder>/head-built.json` reaches the same verdicts.

| Result         | When                                                                           | `bench` check |
| -------------- | ------------------------------------------------------------------------------ | ------------- |
| `regress`      | a judged metric regressed                                                      | failure       |
| `inconclusive` | none regressed, but one is `noisy` or `few`; or the run failed. Not proven     | neutral       |
| `improve`      | a judged metric improved, and the rest are neutral or improved                 | success       |
| `neutral`      | every judged metric is neutral                                                 | success       |

`pr-changes.readyMs` is reported but not judged: it lasts only one or two display frames, so a single frame moves it past any threshold. A run that fails (a marker never showed, Glass didn't start, or measuring ran past its limit in `.agents/skills/profile-glass/scripts/bench.ts`) also fails the workflow's `measure` job, and the artifact holds both sides' logs. Don't rerun a noisy run until it passes.

The merge base's `bench` measures both sides, so a pull request can't change how it is measured. A pull request that changes the harness is measured by its own, and `harnessFrom` in `bench-result.json` says `head`. The harness is the `scripts` folders of `profile-glass` and `verify-glass`, the workflow, and the build and demo launch files the scripts import (the list is in the workflow). The seeded demo data and `scripts/dev.ts` come from each side's checkout, because they are part of what it measures.
