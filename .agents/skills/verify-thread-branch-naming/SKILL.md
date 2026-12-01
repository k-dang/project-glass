---
name: verify-thread-branch-naming
description: Model-check how a new Thread's branch goes from Glass's placeholder to its name while the agent already works, across a Glass restart (thread.branch_naming, Naming, Renaming, Named, nextNaming, Changes.useBranch, followBranch). Use when a change touches threadBranchNaming.ts, chooseBranch, followBranch, prepareHostOf or createWith in Threads.ts, BranchNames, the host's UseBranch or CurrentBranch, or Changes.useBranch.
---

# Verify Thread branch naming

A new Thread starts on a placeholder branch, and its first Turn starts at once. Meanwhile Haiku suggests a name, Glass takes the first free one as the Thread's name, and the host renames the branch to it, unless the agent has already switched to a branch of its own. `thread.branch_naming` holds where that stands, so a restart picks it up again:

- `Naming`: waiting for a suggestion. Holds the placeholder and the request.
- `Renaming`: the Thread has its name, and its branch still has to take it. Holds the placeholder and the name.
- `Named`: done. From here on, the branch follows whatever the host has checked out after each Turn.

`nextNaming` in `apps/server/src/threadBranchNaming.ts` is the only transition function. [`model/BranchNaming.tla`](model/BranchNaming.tla) models two Threads in one repository, one local and one in a Sandbox, and checks every order of suggestions, choices, host renames and failures, Turns, the agent's own branch switches, and a Glass restart.

## The rules

| Rule | In plain words | Harm if broken |
| --- | --- | --- |
| `NeverMovesAgentsBranch` | Glass never moves the folder off a branch the agent switched to. | The agent's later commits land on Glass's name, and the Thread loses the PR the agent opened. **A known finding; see below.** |
| `KeepsTheBranchItSaw` | When the host finds the agent's branch checked out, Glass leaves it alone. | The bug 546366fe fixed: naming takes the folder off the agent's branch. |
| `UsableBranch` | Once naming is done and no Turn runs, the Thread's saved branch is the one its folder has checked out, whether the rename worked, failed, or the agent chose. | The Thread points at a branch that was deleted or never checked out, so its PR and changes are looked up on the wrong branch. |
| `UniqueNames` | No two Threads in a repository get the same name. | Two Threads' agents push to one branch. |
| `EveryThreadNamed` | Every Thread ends up named, or with the branch it has when no name comes, even when Glass restarts mid-way. | The old in-memory gate: a Thread caught by a restart kept its placeholder for good. |

`EveryThreadNamed` assumes the host eventually answers a rename, and that you send a Thread another message after a restart interrupted its first one.

## Run

```sh
node tools/tla/tlc.ts .agents/skills/verify-thread-branch-naming/model/BranchNaming.tla --mutants
```

Expect `Result: ok`: every rule holds except the known finding, which must still break, and every mutant is caught. It takes about two minutes. [`tools/tla/README.md`](../../../tools/tla/README.md) explains the output. Read a counterexample, or chart the model, with the `/statechart` skill.

## Finding: the rename can still race the agent

`NeverMovesAgentsBranch` breaks. `Changes.useBranch` reads the checked-out branch with `git branch --show-current`, then renames with `git switch -c`. If the agent switches branches between those two git commands, a window of tens of milliseconds, Glass moves the folder onto its name anyway. Git before 2.46 can't compare and swap the branch `HEAD` names, and holding the first Turn until the branch is named would undo the 4-6s saved in #484. Glass keeps the fast start and records the window here.

## Coverage

Synced with the code at commit `f385615a`. Before you trust a result, run `git diff f385615a -- <files below>`. If a covered function changed, compare it with its actions first.

| Model | Code |
| --- | --- |
| `NamerSuggests`, `GiveUp`, `NamerFinishes` | `name`, `suggest` in `apps/server/src/threadBranchNaming.ts`; `BranchNames.suggest` |
| `NamerChooses`, `Choose` | `suggest` under `choosing`; `chooseBranch` in `apps/server/src/Threads.ts`, with `branchesHeldBesides` in `apps/server/src/threadRows.ts`, which also counts other Threads' `Renaming` names |
| `HostReads`, `HostSwitches`, `HostFails`, `HostUnreachable`, `SavesRename` | `rename` in `threadBranchNaming.ts`; `renameOnPreparedHost` in `Threads.ts`; `useBranch` in `apps/server/src/Changes.ts`; `UseBranch` and `CurrentBranch` in `apps/server/src/agentHost/handlers.ts` |
| `PrepareHost`, `TurnStarts` | `prepareHostOf` in `Threads.ts` |
| `TurnEnds`, `FollowSaves` | `followBranch` and `saveBranch` under `branchLock` in `Threads.ts`, called from `afterTurn` in `apps/server/src/ThreadPullRequests.ts` |
| `GlassRestarts` | the `branch_naming` load in `toRow` (`apps/server/src/threadRows.ts`) and the `name` calls for unnamed Threads at the end of the `Threads` layer |
| `Naming`, `Renaming`, `Named` and every saved change | `nextNaming` and `advance` in `threadBranchNaming.ts`; `saveBranch` in `Threads.ts`, which saves the row and its copy in `rows` under one lock |

## When a change touches this code

1. Find the actions for each covered function you changed, and make them do what the code now does. One git command, one host call, or one section under a Thread's `branchLock` is one action. If the change adds a way to name, rename, or follow a branch, add an action.
2. Run the command. A rule that newly breaks is either a bug in the change or a model that no longer matches the code. Replay the path in the code, one action at a time. If the code can't take a step, fix the model. If it can, the change has a bug: report the path in the code's words. Don't weaken a rule to make it pass.
3. When you find a bug the code ships with, record it in `model/findings.json` and in a Finding section here. When it is fixed, the runner prints `NOW HOLDS`: remove it from both, and add a mutant to `model/mutants.json` that brings the bug back, so the rule is still shown to fail.
4. When the model matches the code, move the sync commit above to the commit you checked.

## Scope

Bounds: two Threads, two free names, one restart. Treated as one step: a Turn ending with the `followBranch` after it, whose read and save hold `branchLock` (a restart between them is left out). Left out: branches other Glass Threads or people push to the remote while a name is chosen, a Sandbox that fails to be made, and removing a Thread mid-way.
