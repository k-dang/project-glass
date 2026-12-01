---
name: verify-thread-removal
description: Model-check how Glass removes a Thread, resumes a removal at its next start, and lets you retry one that failed (thread.removing; removalAfter, begin, tearDown, finish and settle in threadRemoval; the remove of LocalPlacement, Sandboxes and reviewHosting). Use when a change touches threadRemoval, Threads.remove, how Threads loads removing Threads, stopOnHost, a ThreadHosting remove, or the dispatch check in ThreadTurns.
---

# Verify how Glass removes a Thread

Removing a Thread first saves `removing = 1` on its row, and the Thread leaves the Threads Glass lists. Glass then stops its Turn on the host, deletes its worktree or Sandbox, deletes its transcript and other rows in one transaction, stops its Turn again, and deletes the row. Every step can run again, so a removal that fails shows under "Couldn't remove" until you retry it, and one Glass was stopped in the middle of runs again at its next start, once the local agent host is reattached. [`removalAfter`](../../../apps/server/src/threadRemoval.ts) is the transition function: from not removing or Failed to Removing, then to removed or Failed. [`model/ThreadRemoval.tla`](model/ThreadRemoval.tla) models one Thread, local or in a Sandbox, with a Turn delivered around its removal, failures at each step, an unreachable Sandbox, and Glass quitting between any two steps.

## The rules

| Rule | In plain words | Harm if broken |
| --- | --- | --- |
| `NeverBackHalfRemoved` | Glass lists a Thread only while it has its whole worktree or Sandbox and its transcript. | You send a message to a Thread whose worktree is half deleted. |
| `NoOrphanedHosting` | Once a Thread's row is gone, so is its worktree or Sandbox. | A worktree or a paid Sandbox stays behind with nothing in Glass to remove it. |
| `RemovalNeverStuck` | While Glass runs, a saved removal is running or listed as failed for you to retry. | A Thread disappears from Glass, but its worktree, Sandbox and rows stay. |
| `NoTurnOnRemovedThread` | A Turn on a removed Thread's host is one its delivery is about to stop. | An agent keeps working for a Thread you removed. |
| `RemovalFinishes` | A saved removal ends with the row deleted, if you retry each failure. | The same as `RemovalNeverStuck`. |

## Run

```sh
node tools/tla/tlc.ts .agents/skills/verify-thread-removal/model/ThreadRemoval.tla --mutants
```

Expect `Result: ok`: every rule holds, the finding below still breaks, and every mutant is caught. [`tools/tla/README.md`](../../../tools/tla/README.md) explains the output. Read a counterexample, or chart the model, with the `/statechart` skill.

## Coverage

Synced with the code at commit `e4c9305f7c2bfd9cc3eb5f63811970697f6d3f65`. Before you trust a result, run `git diff e4c9305f -- <files below>`. If a covered function changed, compare it with its actions first.

| Model | Code |
| --- | --- |
| `YouRemove`, `YouRetry` | `begin`, `removalAfter` and `remove` in `apps/server/src/threadRemoval.ts` |
| `FirstStop`, `SecondStop`, `Reaches` | `stopOnHost` in `apps/server/src/reviewHosting.ts`, called from `tearDown` in `threadRemoval.ts`; `connectedHost` of `LocalPlacement` (`host.running`) and of the Sandbox placement (the followed host) |
| `RemoveHosting` | `remove` in `apps/server/src/LocalPlacement.ts` (delete the folder, then `git worktree prune`), in the Sandbox placement of `apps/server/src/Sandboxes.ts` (`deleteSandbox`, then the record), and in `reviewThreadHosting` |
| `DeleteTurnRows`, `DeleteRow` | `forget` (one transaction, passed in by `apps/server/src/Threads.ts`), then `DELETE FROM thread` in `tearDown` |
| `StepFails` | `finish` settling `Fail` with the step's message (`removalFailure`) |
| `ClaimTurn`, `SendTurn`, `HostAccepts`, `CheckStillRunning` | `claim` (`find`) in `Threads.ts`; `deliver` and `dispatch` in `apps/server/src/ThreadTurns.ts` (`ownsTurn`, `StartTurn`, then `still` and `stopHost`) |
| `GlassCrashes`, `GlassStarts`, `GlassServes` | Loading `thread.removing` in the `Threads` layer; `turns.serve` reattaching the local agent host (`localPlacement.resume`) before `resume` in `threadRemoval.ts` runs each saved removal |
| `SandboxLost`, `SandboxBack` | The Sandbox's agent host going unreachable and back |

## Finding

`NoTurnOutlivesCrash` breaks on the current code. A Turn delivered just before you remove a local Thread can reach the agent host after the removal's second stop. Its delivery then sees the Turn's rows are gone and stops it, unless Glass quits first. At the next start, the host still runs that Turn, and `carriedOn` in `apps/server/src/LocalAgentHost.ts` keeps it, because Glass has no running Turn for the Thread. The worktree is gone, so the agent works in a missing folder until it fails.

## When a change touches this code

1. Find the actions for each covered function you changed, and make them do what the code now does. One awaited call to the host, the filesystem, the provider or the database is one action, unless a transaction or the `Threads` lock makes several into one.
2. Run the command. A rule that newly breaks is either a bug in the change or a model that no longer matches the code. Replay the path in the code. If the code can't take a step, fix the model. If it can, report the path in the code's words. Don't weaken a rule to make it pass.
3. When you find a bug the code ships with, record it in `model/findings.json` and in the Finding section here. When it is fixed, the runner prints `NOW HOLDS`: remove it from both, and add a mutant to `model/mutants.json` that brings the bug back, so the rule is still shown to fail.
4. When the model matches the code, move the sync commit above to the commit you checked.

## Scope

Bounds: one Thread, 2 failed steps, 2 times Glass quits, 2 Turn deliveries. A Turn runs until it is stopped: the model leaves out Turns that end on their own, queued messages and Steers. A failed Sandbox deletion leaves the Sandbox `partial`, which no host call reaches, because removal stops following its host first. Left out: the Sandbox provider's own deadline (`SANDBOX_DEADLINES.remove`), a provider Plugin that isn't installed (its removal leaves the Sandbox and logs it), and Thread creation, whose rows go in one transaction after its worktree is made.
