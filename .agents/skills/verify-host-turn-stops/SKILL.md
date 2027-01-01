---
name: verify-host-turn-stops
description: Model-check how the agent host stops a Claude Code Turn, from you or over the journal budget, and what happens to its Steers (the Running and Stopping phases in turnPhase, stop, stopOverBudget and handBack in turnLoop, interruptAll in claudeAdapter). Use when a change touches turnPhase advance, turnLoop stop, stopWith, stopOverBudget, handBack, settle, steer or dropSteer, claudeAdapter stopTurn, steer or cancel, claudeTurn onResult, Exited or takeIn, HostThreads stopTurn, ThreadTurns stop, steer or trySteer, or how Transcripts saves a TurnEnded and queues its steersNotTakenIn (save, writeEnded).
---

# Verify how the agent host stops a Turn

The agent host stops a running Turn when you press stop, or on its own when the journal is over budget. `turnLoop` holds the Turn's phase (`Phase` in `turnPhase.ts`): only a `Running` Turn takes Steers or a stop, and a stop moves it to `Stopping` with who it is by. In the same step the stop forks a cancel, which asks Claude Code to interrupt; its receipt lists the Steers Claude Code cancelled, and `handBack`, in the forked fiber, drops those the Turn still holds and completes `handedBack` with them. Both kinds of stop work this way: you press stop, or the loop stops a Turn over budget itself in `settle` when a report comes back full. The `TurnEnded` waits for `handedBack` and carries the Steers as `steersNotTakenIn`, so they reach Glass through the journal, never through a call's reply. Your stop answers `StopTurn` once `handedBack` is done, with whether the host held the Turn. When the Turn ends, by a result or by Claude Code exiting, it shows every Steer it still holds. Glass queues a `TurnEnded`'s Steers again even when it already ended the Turn itself, once per Turn (the `handBackSteers` effect of `stepTurn`). A Steer whose reply is lost after it left Glass fails with a `ThreadError` instead of being sent again. [`model/HostTurnStops.tla`](model/HostTurnStops.tla) models one Thread's Turns on the host, its Steers, both kinds of stop, Glass's `Steer` and `StopTurn` calls, and Glass saving the `TurnEnded`.

## The rules

| Rule | In plain words | Harm if broken |
| --- | --- | --- |
| `StoppingTurnIsInterrupted` | A Stopping Turn has asked Claude Code to interrupt. | Your stop doesn't stop the agent, and an over-budget Turn never reports its end. |
| `NoSteerTwice` | No Steer queued again was read by the agent or shown in the Turn. | The agent gets the same message twice. |
| `ReturnedSteersComeBack` | Every Steer an over-budget stop handed back is in the `TurnEnded`'s `steersNotTakenIn`. | Your message disappears. |
| `NoSteerLost` | Every Steer the host kept in the Turn is shown in it once its end is reported. | Your message disappears from the transcript. |
| `StopReplyReachesGlass` | Every Steer your stop handed back is queued again once Glass has the Turn's end, even when Glass stopped waiting for `StopTurn`. | Your message disappears. |
| `EndedSteersReachQueue` | Every Steer in a `TurnEnded`'s `steersNotTakenIn` is queued again once Glass gets it, even when the Turn already ended in Glass. | Your message disappears. |
| `SteerQueuedOnce` | Glass queues a Steer again at most once, even when it saves the same `TurnEnded` again. | The same message waits in Queued twice. |
| `SteerQueuedOnlyIfNotTaken` | Glass queues a message after a failed Steer only if the host didn't take the Steer. | The agent gets the same message twice. |

## Run

```sh
node tools/tla/check.ts .agents/skills/verify-host-turn-stops/model/HostTurnStops.tla --mutants
```

Expect `Result: ok`: every rule holds, and every mutant is caught. [`tools/tla/README.md`](../../../tools/tla/README.md) explains the output. Read a counterexample, or chart the model, with the `/statechart` skill.

## Findings

None open. Mutants keep the fixed ones shown to fail: `StopRepliesWithSteers` hands your stop's Steers back in `StopTurn`'s reply, which Glass discards once it stopped waiting; `LateEndDropsSteers` drops a `TurnEnded`'s Steers when Glass already ended the Turn, as when you stop a Turn the host just ended over budget; `LostSteerReplyQueues` sends a Steer again after its reply was lost. `HostEndUnmarked` and `HostEndsHandBackAgain` let a `TurnEnded` saved again queue its Steers twice.

## Coverage

Synced with the code at commit `511cf9bb`. Before you trust a result, run `git diff 511cf9bb -- <files below>`. If a covered function changed, compare it with its actions first.

| Model | Code |
| --- | --- |
| `AgentStartsTurn` | `begin` in `apps/server/src/agentHost/turnLoop.ts` and `advance` (`Begin`) in `apps/server/src/agentHost/turnPhase.ts`; `startTurn` in `apps/server/src/agentHost/HostThreads.ts`, which holds the session lock through admission |
| `YouSteer`, `SteerFallsBack` | `steer` and `trySteer` in `apps/server/src/ThreadTurns.ts`, which send the message with `startOrQueue` only when it never left Glass or the host refused it, and fail with `steerReplyLost` when its reply is lost (`replyLost` in `apps/server/src/Placement.ts`) or late (`boundHostCall`) or the agent host reports uncertain delivery (`HostThreadError.deliveryUncertain`); `steer` in `turnLoop.ts` (`Steer` only while `Running`) and in `apps/server/src/agentHost/claudeAdapter.ts` |
| `AgentReadsSteer`, `AgentAnswersSteer` | Claude Code taking in a priority prompt; `takeIn` and `showSteers` in `apps/server/src/agentHost/claudeTurn.ts` |
| `AgentWrites`, `OverBudgetStop` | `settle` (the `full` check) and `stopOverBudget` in `turnLoop.ts`; `append` in `apps/server/src/agentHost/Journal.ts` |
| `YouStop`, `Interrupt` | `stop` and `stopWith` in `turnLoop.ts` (Stopping and the forked `cancel` and `handBack`, uninterruptible), `advance` (`Stop`) in `turnPhase.ts`; `stopTurn` in `HostThreads.ts` and `claudeAdapter.ts` |
| `ClaudeCancels` | `interruptAll` in `claudeAdapter.ts`, the adapter's `cancel` |
| `StopReceipt`, `HandedBackCompletes` | `handBack` in `turnLoop.ts` and `advance` (`Drop`) in `turnPhase.ts`, in the forked fiber for either stop, whose `onExit` then completes `handedBack`; `stop` in `turnLoop.ts` awaiting it |
| `GlassGivesUp`, `HandlerInterrupted`, `GlassGetsReply`, `YouStopEndedTurn` | `stop`, `stopHost` and `stopOn` in `ThreadTurns.ts` (`boundHostCall` in `apps/server/src/hostControl.ts`), then `advance` with `notOnHost` in `apps/server/src/Transcripts.ts` when `StopTurn` answers false or fails; `stop` in `turnLoop.ts` answering false for a Turn it no longer holds |
| `AgentEndsTurn` | `onResult`, `onWakeResult`, `onIdle` and `Exited` in `claudeTurn.ts`; `advance` (`Take`, `Exit`) in `turnPhase.ts` |
| `EndReported` | `settle` in `turnLoop.ts` awaiting `handedBack` for the `TurnEnded` and carrying it as `steersNotTakenIn` |
| `GlassAppliesEnd`, `GlassAppliesEndAgain`, `SaveEnd` | `save` and `writeEnded` in `Transcripts.ts` (`hostEnded` through `stepTurn` in `apps/server/src/turnState.ts`, then `turnEnded` with `requeued`; for a Turn already ended in Glass, the `handBackSteers` effect and a `prepend`) |
| `JournalFills`, `JournalDrains` | `append` and `acknowledge` in `Journal.ts` |

## When a change touches this code

1. Find the actions for each covered function you changed, and make them do what the code now does. One `commit` in `turnLoop`, one call to the Claude Code SDK, or one RPC message is one action in the model. A stop's receipt is its own action, because a result or an exit can land between the stop and it, and so is completing `handedBack`, because the loop can run between `handBack` and `onExit`.
2. Run the command. A rule that newly breaks is either a bug in the change or a model that no longer matches the code. Replay the path in the code. If the code can't take a step, fix the model. If it can, report the path in the code's words. Don't weaken a rule to make it pass.
3. When you find a bug the code ships with, record it in `model/findings.json` and in the Findings section here. When it is fixed, the runner prints `NOW HOLDS`: remove it from both, and add a mutant to `model/mutants.json` that brings the bug back, so the rule is still shown to fail.
4. When the model matches the code, move the sync commit above to the commit you checked.

## Scope

Bounds: 2 Turns, 2 Steers, one Thread. A new Turn starts only once the last stop's cancel and its RPC messages are done, so the model doesn't test that the Thread's lock in `ThreadTurns.stop` keeps a new Turn from starting. A Steer's `commit` and its offer to Claude Code are one step. Covers Claude Code only: pi stops and steers through `piTurn.ts` and `piAdapter.ts`, whose `cancel` clears pi's queue and whose Steers are shown on `SteerHandled`, though pi shares `turnLoop`'s phases, stops and hand-back. Codex shares the phases too. Its adapter matches acknowledgements and user messages in `codex/codexSteers.ts`. When a stopped Turn ends, `codex/codexTurn.ts` hands back confirmed Steers for which Codex never reported a matching item. The ordering tests in `codex/appServer.test.ts` cover those exchanges. Also left out: a Queued message you Steer (`sendQueued` in `ThreadTurns.ts`, then `steerReturned` in `threadState.ts`), which goes back in the queue even when its delivery is uncertain, but then never starts by itself if no Turn is running; the answer to an async Question, which stays Queued while it is Steered and leaves the queue only once its Steer part is saved, so handing it back never queues it twice (`dequeueAnswer` and `notStillQueued`); a session released after ten idle minutes (`idleRelease.ts`, which counts a Turn as running until its `TurnEnded` is reported), late Steers that start the next run (`lateSteerStartsNextRun`), the result of a wake that a Running Turn outlasts because its own message or a Steer still waits (`WakeEnded`; the Turn then ends on its own run's result, on idle, or on an exit), background work, the `running` map and `runningTurns` (`retire`, `unacknowledgedTurns`), and Glass saving an earlier Turn's `TurnEnded` again: only the last Turn's is saved again. When a result or an exit comes before a stop's receipt, the Turn shows the Steers Claude Code is about to cancel instead of handing them back: nothing is lost or doubled, but the transcript shows a Steer the agent never read.
