---
name: verify-turn-lifecycle
description: Model-check how a Thread's Turns start, are handed to the agent host, end, and survive a lost or replaced agent host or a Glass restart (thread_turn.phase, ended, redelivers; stepTurn in turnState.ts). Use when a change touches stepTurn, or how Transcripts, ThreadTurns, Sandboxes, or LocalAgentHost start, hand over, stop, cut off, interrupt, fail, or redeliver a Turn.
---

# Verify the Turn lifecycle

A running Turn has one phase, saved in `thread_turn.phase`: `sent` (Glass saved it and no agent host has it yet), `delivered` (Glass handed it to an agent host, saved before `StartTurn` is called), or `stopping` (you asked to stop it and the host hasn't said it stopped). Once it ends, `phase` is null and `thread_turn.ended` holds the ending. `thread_turn.redelivers` marks an Update to the Global chat, which is sent again rather than ended when its host goes away. One pure function, `stepTurn` in `apps/server/src/turnState.ts`, decides every change, and `Transcripts` only saves what it returns. [`model/TurnLifecycle.tla`](model/TurnLifecycle.tla) mirrors `stepTurn` as `Step`, and models one Thread's Turns, the agent host, its journal, and Glass's connection to it, checking every order of those steps up to the bounds below.

## The rules

| Rule | In plain words | Harm if broken |
| --- | --- | --- |
| `OneRunningTurn` | A Thread has at most one running Turn. | `runningTurn` reads only the first row, so a second running Turn is never stopped or ended. |
| `NoPartsAfterFailure` | A Turn that failed gets no more parts. | A Turn shown as failed keeps growing with output from an agent Glass told to stop. |
| `RetriedTurnsSurviveLoss` | A Turn that redelivers is never cut off or interrupted. | An Update to the Global chat is lost when the host goes away, and the user never hears what it told. |
| `OrdinaryTurnsEnd` | A running Turn that doesn't redeliver is always on the host, being delivered, or has its end waiting in the journal. | The Thread shows "running" forever and every message you send only queues. |
| `StoppedTurnsEnd` | A Turn you are stopping is always on the host, being delivered, or has its end waiting in the journal. | The Turn you stopped stays running, or runs again after a restart. |
| `SentTurnsGetDelivered` | A sent Turn is always being delivered, or, after its agent host refused it, waits for Glass to restart. | An Update to the Global chat whose host went away stays sent and never reaches the agent until Glass restarts. |
| `TurnedAwaySaysSo` | A Turn the busy agent refused, or its own Turn displaced, ends marked `undelivered`, unless you were stopping it. | An Update the agent never got looks like any other failure, so its Events are never told again. |
| `InterruptedNeverHandedOver` | Only a Turn Glass never handed to an agent host ends Interrupted. | A Turn an agent worked on says "Interrupted when Glass quit", as if it had never started. |
| `FinalEndingsStay` | Once a Turn is Done, Failed, Stopped, or Interrupted, its ending never changes. Only Cut off can be replaced. | The transcript and Started work outcomes change after the fact. |

## Run

```sh
node tools/tla/check.ts .agents/skills/verify-turn-lifecycle/model/TurnLifecycle.tla --mutants
```

Expect `Result: ok`: every rule holds and every mutant is caught. The full check takes about three minutes on four cores. [`tools/tla/README.md`](../../../tools/tla/README.md) explains the output. Read a counterexample, or chart the model, with the `/statechart` skill. It retells each broken rule as its shortest path in plain words.

## Coverage

Synced with the code at commit `0d92f003`. Before you trust a result, run `git diff 0d92f003 -- <files below>`. If a covered function changed, compare it with its actions first. `busy`, `displaced` and the agent's own Turn were checked later, with the change that added them.

The model follows a Turn through the host reply. The overlap test in `apps/server/src/Sandboxes.test.ts` covers removal waiting for all deliveries, including a stopped Turn whose startup outlasts the next Turn.

| Model | Code |
| --- | --- |
| `Step`, `Redelivered`, `TakesParts` | `stepTurn` (its state and its `redeliver` effect) and `takesParts` in `apps/server/src/turnState.ts` |
| `YouSend`, `YouSendQueued`, `GlobalChatStartsUpdate`, `StartTurn`, `Settle` | `stepThread` in `apps/server/src/threadState.ts`; `execute`, `insertTurn` and `settle` in `apps/server/src/Transcripts.ts`; `startIfIdle` with `redelivers` in `apps/server/src/Updates.ts`. The Update that wakes a Lead after a lost Turn starts like `YouSend`: it doesn't redeliver and can start ahead of a Queued message. The `verify-update-delivery` skill checks when |
| `PrepareFails`, `HandOver`, `HostRefuses`, `GlassGetsReply`, `DeliveryTimesOut`, `Refuse` | `deliver`, `dispatch`, `settleUndelivered` in `apps/server/src/ThreadTurns.ts` and `ensureStarted` in `Threads.ts` (the startup deadline also takes `PrepareFails`); `advance` and `writeStep` in `Transcripts.ts`; `begin` in `apps/server/src/agentHost/turnLoop.ts` |
| `HostAccepts`, `HostRefuses` | `begin` in `turnLoop.ts`, which refuses with `agentBusy` while another Turn runs, and `startTurn` in `apps/server/src/agentHost/HostThreads.ts`, which refuses a Turn whose harness is turned off (`adapter` in `apps/server/src/agentHost/HostHarnesses.ts`) |
| `GlassSavesJournal` | `save` and `writeApplied` in `Transcripts.ts`, where a `TurnStarted` from the host displaces the running Turn |
| `YouStop` | `stop` and `stopHost` in `ThreadTurns.ts`; `stop` in `turnLoop.ts` |
| `ConnectionDrops` | `whileOpen` in `follow` in `apps/server/src/Sandboxes.ts` failing `StartTurn` calls on a released connection |
| `GlassCutsOffLostHost`, `LoseHost` | `serve` (the `lost` stream) in `ThreadTurns.ts`; `advanceThreads` with `notOnHost`, and `advance` publishing a Turn to deliver again to `subscribeStarted`, in `Transcripts.ts`; `stop` in `apps/server/src/LocalAgentHost.ts` |
| `GlassReconnects`, `AgentHostReplaced` | `placeLostTurn` in `Sandboxes.ts` |
| `GlassRestarts`, `HostKept`, `Carried` | `serve` in `ThreadTurns.ts`, which reads `unfinishedTurns` before `restarted`, then calls `advance` with `glassRestarted` on each, and with `notOnHost` on those whose host is gone; `restarted` in `apps/server/src/Threads.ts` and `apps/server/src/GlobalChat.ts`; `carriedOn` and `glassStartedNoOtherTurn` in `LocalAgentHost.ts`; `unacknowledgedTurns` in `HostThreads.ts` |
| `AgentWritesPart`, `AgentStartsTurn`, `AgentEndsTurn` | The harness adapters' `report` into `Journal.append` (`apps/server/src/agentHost/`) |

## When a change touches this code

1. Find the actions for each covered function you changed, and make them do what the code now does. A change to `stepTurn` is a change to `Step`. One SQL transaction in the code is one action in the model. If the change adds a new way to start, end, or redeliver a Turn, add an event to `stepTurn` and an action here.
2. Run the command. A rule that newly breaks is either a bug in the change or a model that no longer matches the code. Replay the path in the code, one action at a time. If the code can't take a step, fix the model. If it can, the change has a bug: report the path in the code's words. Don't weaken a rule to make it pass.
3. When you find a bug the code ships with, record it in `model/findings.json` and in a Finding section here. When it is fixed, the runner prints `NOW HOLDS`: remove it from both, and add a mutant to `model/mutants.json` that brings the bug back, so the rule is still shown to fail.
4. When the model matches the code, move the sync commit above to the commit you checked.

## Scope

Bounds: 3 Turns, one of which the agent may start by itself, 1 queued message, 2 journal entries waiting, one Thread, one agent host at a time. Treated as one step: a Transcripts transaction under the Thread's lock. `ConnectionDrops` fails the `StartTurn` calls on the dropped connection in the same step; the `verify-sandbox-host-link` skill checks a call that fails after Glass reconnects. `GlassRestarts` is one step too, so it leaves out a Turn a resumed agent host's journal starts while Glass restarts; `serve` steps only the Turns unfinished before `restarted` and delivers that one like any new Turn. Left out: Steers and their requeueing, with `thread_turn.host_ended` (`hostEnded` and the `handBackSteers` effect of `stepTurn`), which the `verify-host-turn-stops` skill checks, part contents, Questions and Permission requests, several Threads sharing a host, and the Sandbox's `Gone` record. The `verify-sandbox-host-link` skill covers how a Sandbox Thread's lost Turn ends.
