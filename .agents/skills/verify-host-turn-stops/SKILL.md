---
name: verify-host-turn-stops
description: Model-check how the agent host stops a Claude Code Turn, from you or over the journal budget, and what happens to its Steers (the Phase union and advance in turnPhase, settle and stopOverBudget in turnLoop, interruptAll in claudeAdapter). Use when a change touches HostThreads report or stopTurn, turnPhase advance, turnLoop settle, stop, stopOverBudget, handBack or steer, claudeAdapter cancel or steer, claudeTurn onResult, Exited or takeIn, or ThreadTurns stop or trySteer.
---

# Verify how the agent host stops a Turn

The agent host stops a running Turn when you press stop, or on its own when the journal is over budget. `turnLoop` keeps a Thread's Turns in one `Phase` union (`Idle`, `Running`, `Stopping`, `Exited`), and `advance` in `turnPhase` is its only transition. When a report finds the journal over budget, the loop stops its own running Turn. Only a `Running` Turn can become `Stopping`, so the first stop of a Turn wins and a later one, from you or over the budget, gets nothing to hand back. A `Stopping` Turn refuses new Steers, so Glass queues them. A stop asks Claude Code to interrupt, and its receipt lists the Steers Claude Code cancelled. One `Drop` takes those the Turn still holds and hands them back: to Glass right away for your stop, or on the `TurnEnded` as `steersNotTakenIn` for an over-budget stop, whose ending waits for its receipt. When the Turn ends, by a result or by Claude Code exiting, it shows every Steer it still holds. [`model/HostTurnStops.tla`](model/HostTurnStops.tla) models one Thread's Turns on the host, its Steers, and both kinds of stop.

## The rules

| Rule | In plain words | Harm if broken |
| --- | --- | --- |
| `OneStopPerTurn` | A Turn is stopped at most once, by you or over the budget. | Two stops race to interrupt and hand back the same Turn's steers, and its ending flips between their reasons. |
| `NoSteerTwice` | No steer is both shown in the Turn and queued again. | The agent gets the same message twice. |
| `ReturnedSteersComeBack` | Every steer a stop handed back is queued again once the Turn ends. | Your message disappears. |
| `NoSteerLost` | Every steer in a Turn is shown in it or queued again once the Turn ends. | Your message disappears from the transcript. |

## Run

```sh
node tools/tla/tlc.ts .agents/skills/verify-host-turn-stops/model/HostTurnStops.tla --mutants
```

Expect `Result: ok`: every rule holds and every mutant is caught. [`tools/tla/README.md`](../../../tools/tla/README.md) explains the output. Read a counterexample, or chart the model, with the `/statechart` skill.

## Coverage

Synced with the code at commit `3af014ae9013e281d36827e4f97f08b0c655070a`. Before you trust a result, run `git diff 3af014ae -- <files below>`. If a covered function changed, compare it with its actions first.

| Model | Code |
| --- | --- |
| `phase` | `Phase` in `apps/server/src/agentHost/turnPhase.ts` |
| `AgentStartsTurn`, `AgentEndsTurn` | `advance` (`Begin`, `Take`, `Exit`) in `turnPhase.ts`; `settle` (the over-budget receipt on `TurnEnded`) in `apps/server/src/agentHost/turnLoop.ts`; `onResult`, `Exited` and `end` in `apps/server/src/agentHost/claudeTurn.ts` |
| `YouSteer` | `trySteer` in `apps/server/src/ThreadTurns.ts`; `advance` (`Steer`, taken only while `Running`) in `turnPhase.ts`; `steer` in `apps/server/src/agentHost/claudeAdapter.ts` |
| `AgentReadsSteer`, `AgentAnswersSteer` | Claude Code taking in a priority prompt; `takeIn` and `showSteers` in `claudeTurn.ts` |
| `Stop`, `YouStop`, `Cancellable` | `advance` (`Stop`) in `turnPhase.ts`; `stop` in `turnLoop.ts`; `stopTurn` in `apps/server/src/agentHost/HostThreads.ts`; `stop` and `prependQueued` in `ThreadTurns.ts` |
| `OverBudgetStop`, `JournalFills`, `JournalDrains` | `report` in `HostThreads.ts` (`journal.append`); `settle` and `stopOverBudget` in `turnLoop.ts`; `append` and `acknowledge` in `apps/server/src/agentHost/Journal.ts` |
| `StopReceipt`, `Held` | `handBack` in `turnLoop.ts`; `advance` (`Drop`) in `turnPhase.ts`; `cancel` (`interruptAll`) in `claudeAdapter.ts` |

## When a change touches this code

1. Find the actions for each covered function you changed, and make them do what the code now does. One `Effect.sync` block in `turnLoop`, or one call to the Claude Code SDK, is one action in the model. Your stop and its receipt are two actions, because a result or an exit can land between them.
2. Run the command. A rule that newly breaks is either a bug in the change or a model that no longer matches the code. Replay the path in the code. If the code can't take a step, fix the model. If it can, report the path in the code's words. Don't weaken a rule to make it pass.
3. When you find a bug the code ships with, record it in `model/findings.json` and in a Finding section here. When it is fixed, the runner prints `NOW HOLDS`: remove it from both, and add a mutant to `model/mutants.json` that brings the bug back, so the rule is still shown to fail.
4. When the model matches the code, move the sync commit above to the commit you checked.

## Scope

Bounds: 2 Turns, 2 steers, one Thread. Covers Claude Code only: pi stops and steers through `piTurn.ts` and `piAdapter.ts`, which the model leaves out, though pi shares `turnLoop`'s phases, its refusal while stopping, its hand-back of only the Steers a Turn still holds, and showing those it still holds when the Turn ends. Also left out: late steers that start the next run (`lateSteerStartsNextRun`), background work, Agent status lines (the adapters report them outside the loop, so they never trigger an over-budget stop on their own), and `runningTurns` (`turnChanged`, `retire`, `unacknowledgedTurns`). When a result or an exit comes before a stop's receipt, the Turn shows the steers Claude Code is about to cancel instead of handing them back: nothing is lost or doubled, but the transcript shows a steer the agent never read.
