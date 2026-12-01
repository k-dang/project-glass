---
name: verify-host-turn-stops
description: Model-check how the agent host stops a Claude Code Turn, from you or over the journal budget, and what happens to its Steers (the Running and Stopping phases in turnPhase, stop, stopOverBudget and handBack in turnLoop, interruptAll in claudeAdapter). Use when a change touches turnPhase advance, turnLoop stop, stopWith, stopOverBudget, handBack, settle, steer or dropSteer, claudeAdapter stopTurn, steer or cancel, claudeTurn onResult, Exited or takeIn, HostThreads stopTurn, or ThreadTurns stop or trySteer.
---

# Verify how the agent host stops a Turn

The agent host stops a running Turn when you press stop, or on its own when the journal is over budget. `turnLoop` holds the Turn's phase (`Phase` in `turnPhase.ts`): only a `Running` Turn takes Steers or a stop, and a stop moves it to `Stopping` with who it is by. In the same step the stop forks a cancel, which asks Claude Code to interrupt; its receipt lists the Steers Claude Code cancelled, and `handBack` drops those the Turn still holds and returns them. Your stop waits for the receipt and returns the Steers to `ThreadTurns.stop`, which queues them again; if its caller stops waiting first, the Steers stay in the Turn. The loop stops a Turn over budget itself in `settle`, when a report comes back full, and the `TurnEnded` waits for the receipt and carries the Steers as `steersNotTakenIn`. When the Turn ends, by a result or by Claude Code exiting, it shows every Steer it still holds. [`model/HostTurnStops.tla`](model/HostTurnStops.tla) models one Thread's Turns on the host, its Steers, both kinds of stop, and Glass's `StopTurn` call.

## The rules

| Rule | In plain words | Harm if broken |
| --- | --- | --- |
| `OneOverBudgetStopPerTurn` | The host sends at most one over-budget stop per Turn. | A second cancel drops Steers that nobody gets back. |
| `StoppingTurnIsInterrupted` | A Stopping Turn has asked Claude Code to interrupt. | Your stop doesn't stop the agent, and an over-budget Turn never reports its end. |
| `NoSteerTwice` | No Steer queued again was read by the agent or shown in the Turn. | The agent gets the same message twice. |
| `ReturnedSteersComeBack` | Every Steer an over-budget stop handed back is queued again once the Turn's end is reported. | Your message disappears. |
| `NoSteerLost` | Every Steer the host kept in the Turn, or dropped with nobody to hand it to, is shown in it once its end is reported. | Your message disappears from the transcript. |
| `StopReplyReachesGlass` | Every Steer your stop handed back reaches Glass and is queued again. | Your message disappears. A known finding, below. |

## Run

```sh
node tools/tla/tlc.ts .agents/skills/verify-host-turn-stops/model/HostTurnStops.tla --mutants
```

Expect `Result: ok`: every rule holds except the known finding, which must still break, and every mutant is caught. [`tools/tla/README.md`](../../../tools/tla/README.md) explains the output. Read a counterexample, or chart the model, with the `/statechart` skill.

## Finding

`StopReplyReachesGlass` breaks on the current code. You steer, then stop. Claude Code cancels the Steer, and `handBack` drops it from the Turn and returns it. Before the reply reaches Glass, `boundHostCall`'s deadline in `ThreadTurns.stop` passes, or the connection drops, so Glass discards the reply. The Steer is neither shown in the Turn nor queued again.

## Coverage

Synced with the code at commit `4f42048d3d83e97b55465307f59fbd6818106407`. Before you trust a result, run `git diff 4f42048d -- <files below>`. If a covered function changed, compare it with its actions first.

| Model | Code |
| --- | --- |
| `AgentStartsTurn` | `begin` in `apps/server/src/agentHost/turnLoop.ts` and `advance` (`Begin`) in `apps/server/src/agentHost/turnPhase.ts`; `startTurn` in `apps/server/src/agentHost/HostThreads.ts` |
| `YouSteer` | `trySteer` in `apps/server/src/ThreadTurns.ts`; `steer` in `turnLoop.ts` (`Steer` only while `Running`) and in `apps/server/src/agentHost/claudeAdapter.ts` |
| `AgentReadsSteer`, `AgentAnswersSteer` | Claude Code taking in a priority prompt; `takeIn` and `showSteers` in `apps/server/src/agentHost/claudeTurn.ts` |
| `AgentWrites`, `OverBudgetStop` | `settle` (the `full` check) and `stopOverBudget` in `turnLoop.ts`; `append` in `apps/server/src/agentHost/Journal.ts` |
| `YouStop`, `Interrupt` | `stop` and `stopWith` in `turnLoop.ts` (Stopping and the forked `cancel` under `uninterruptibleMask`), `advance` (`Stop`) in `turnPhase.ts`; `stopTurn` in `HostThreads.ts` and `claudeAdapter.ts` |
| `ClaudeCancels` | `interruptAll` in `claudeAdapter.ts`, the adapter's `cancel` |
| `StopReceipt` | `handBack` in `turnLoop.ts` and `advance` (`Drop`) in `turnPhase.ts`: after `Fiber.join` for your stop, in the forked fiber completing `handedBack` for an over-budget one |
| `GlassGivesUp`, `HandlerInterrupted`, `GlassGetsReply` | `stop`, `stopHost` and `stopOn` in `ThreadTurns.ts` (`boundHostCall` in `apps/server/src/hostControl.ts`), then `prependQueued` in `apps/server/src/Transcripts.ts` |
| `AgentEndsTurn` | `onResult` and `Exited` in `claudeTurn.ts`; `advance` (`Take`, `Exit`) in `turnPhase.ts` |
| `EndReported` | `settle` in `turnLoop.ts` awaiting `handedBack` for the `TurnEnded`; `steersNotTakenIn` queued again in `Transcripts.ts` |
| `JournalFills`, `JournalDrains` | `append` and `acknowledge` in `Journal.ts` |

## When a change touches this code

1. Find the actions for each covered function you changed, and make them do what the code now does. One `commit` in `turnLoop`, one call to the Claude Code SDK, or one RPC message is one action in the model. A stop's receipt is its own action, because a result or an exit can land between the stop and it.
2. Run the command. A rule that newly breaks is either a bug in the change or a model that no longer matches the code. Replay the path in the code. If the code can't take a step, fix the model. If it can, report the path in the code's words. Don't weaken a rule to make it pass.
3. When you find a bug the code ships with, record it in `model/findings.json` and in the Finding section here. When it is fixed, the runner prints `NOW HOLDS`: remove it from both, and add a mutant to `model/mutants.json` that brings the bug back, so the rule is still shown to fail.
4. When the model matches the code, move the sync commit above to the commit you checked.

## Scope

Bounds: 2 Turns, 2 Steers, one Thread. A new Turn starts only once the last stop's cancel and its RPC messages are done. A Steer's `commit` and its offer to Claude Code are one step. Covers Claude Code only: pi stops and steers through `piTurn.ts` and `piAdapter.ts`, whose `cancel` clears pi's queue and whose Steers are shown on `SteerHandled`, though pi shares `turnLoop`'s phases, stops and hand-back. Also left out: late Steers that start the next run (`lateSteerStartsNextRun`), background work, and the `running` map and `runningTurns` (`retire`, `unacknowledgedTurns`). When a result or an exit comes before a stop's receipt, the Turn shows the Steers Claude Code is about to cancel instead of handing them back: nothing is lost or doubled, but the transcript shows a Steer the agent never read. The same holds when your stop's caller stops waiting before the receipt.
