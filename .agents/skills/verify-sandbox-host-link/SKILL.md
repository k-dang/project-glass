---
name: verify-sandbox-host-link
description: Model-check how Glass follows a Sandbox's agent host across dropped connections, new hosts, host replacement, and Glass restarts (saved journal position, the Turn's sent and delivered phase, placeLostTurn, Ready.replacingHost, journal_host). Use when a change touches follow, connect, followFrom, placeLostTurn, the connection release, whileOpen, dispatch's hand-over, replaceHost, or how Sandbox Threads resume in apps/server/src/Sandboxes.ts.
---

# Verify the Sandbox host link

For each Sandbox Thread, `position` represents the host whose journal Glass follows. `followFrom` reads the saved position from the Thread (`journal_host` and `journal_saved`) on every connection and resets the sequence when the host changes. The persisted `Ready.replacingHost` flag says a host replacement is under way. The running Turn's phase is saved on the Turn: `dispatch` saves it as `delivered` before it calls `StartTurn`, so a Turn an agent host may have taken is known to be handed over even when the reply never arrives. Each time Glass follows a host, `placeLostTurn` asks it whether it still has a `delivered` Turn, and otherwise ends it as Cut off. A Turn still `sent` when Glass relaunches ends as Interrupted. [`model/SandboxHostLink.tla`](model/SandboxHostLink.tla) models one Sandbox Thread, its agent host, the connection, and Glass restarts.

## The rules

| Rule | In plain words | Harm if broken |
| --- | --- | --- |
| `DownHostGetsReplaced` | While a replacement has stopped the old host and not started the new one, Glass still knows it must replace it. | After a quit mid-replacement, Glass retries a host that no longer exists, and the Thread stays unreachable. |
| `LostHostTurnsEnd` | Once Glass follows a new host, no Turn that ran on an old host shows as running, unless its delivery call is still waiting to fail. | The Thread shows "running" forever and every message only queues. |
| `RunningTurnIsOnFollowedHost` | While Glass follows a host, its running Turn is on that host, has its end in the journal, or is being delivered. | Same as above. |
| `CutOffTurnsWereHandedOver` | A Turn cut off because the host changed had been handed over to a host. | Your message says "Cut off when Glass lost the Thread" though Glass never sent it to an agent. |
| `RanTurnsEndCutOff` | A lost Turn that ran on a host ends as Cut off, not as Interrupted or as an undelivered message. | A Turn whose host went away says "Interrupted when Glass quit" or "Try again", though an agent worked on it. |

A Turn handed over whose `StartTurn` never reached the host also ends Cut off: Glass can't tell it from one whose reply was lost, and Cut off stays open to the host's own ending if the host turns up again.

## Run

```sh
node tools/tla/check.ts .agents/skills/verify-sandbox-host-link/model/SandboxHostLink.tla --mutants
```

Expect `Result: ok`: every rule holds and every mutant is caught. [`tools/tla/README.md`](../../../tools/tla/README.md) explains the output. Read a counterexample, or chart the model, with the `/statechart` skill.

## Coverage

Synced with the code at commit `57204c94`. Before you trust a result, run `git diff 57204c94 -- <files below>`. If a covered function changed, compare it with its actions first.

| Model | Code (`apps/server/src/Sandboxes.ts` unless named) |
| --- | --- |
| `YouSendMessage`, `PrepareFails` | `startOrQueue` in `apps/server/src/Transcripts.ts`; `deliver` and `settleUndelivered` with `refused` in `apps/server/src/ThreadTurns.ts`, waiting on `connect`; a `StartTurn` on a connection already let go fails before it is sent (`closedBeforeSending`, `neverSent`), so it is refused too |
| `GlassHandsOver`, `GlassGetsReply` | `dispatch` in `ThreadTurns.ts`: `advance` with `handOver`, then `StartTurn` on the `connected` client in `follow` |
| `HostTakesTurn` | The agent host accepting `StartTurn` (`apps/server/src/agentHost/handlers.ts`) |
| `CallFails` | `whileOpen` failing a call on a released connection; `settleUndelivered` with `deliveryLost` in `ThreadTurns.ts` |
| `AgentEndsTurn`, `GlassSavesJournal` | `followJournal` in `apps/server/src/hostJournal.ts`; `save` in `Transcripts.ts` |
| `Release`, `ConnectionDrops` | The `acquireRelease` release in `follow` that closes the `connected` client |
| `SandboxRestartsHost` | The provider restarting the agent host; any new `greet` host id |
| `GlassFindsOtherProtocol`, `GlassStopsOldHost`, `GlassStartsNewHost` | `replacingIfIncompatible`, `afterReplacing`, `write` with `replacingHost` (`stepRecord` in `apps/server/src/sandboxRecord.ts`); `replaceHost` in `apps/server/src/sandboxCalls.ts` |
| `GlassFollowsHost`, `Asked`, `Carried` | `connection` in `follow` (`greet`, `write` with `hostAnswered`, which clears `replacingHost`, `placeLostTurn` with `UnacknowledgedTurns` and `notOnHost`, which leaves a `sent` Turn alone, `followFrom`) |
| `GlassCutsOffLostHost` | `change` publishing to `lost`; `serve` (the `lost` stream) in `ThreadTurns.ts`; `advanceThreads` with `notOnHost` in `Transcripts.ts` |
| `GlassRestarts` | `resume` for `savedSandboxes` with `followFrom` restoring the journal position; `restarted` in `apps/server/src/Threads.ts`; `serve` in `apps/server/src/ThreadTurns.ts` calling `advance` with `glassRestarted` on the Turns unfinished before `restarted` |

## When a change touches this code

1. Find the actions for each covered function you changed, and make them do what the code now does. A section under `connectLock`, one `recordLock.step`, or one SQL statement, is one action in the model.
2. Run the command. A rule that newly breaks is either a bug in the change or a model that no longer matches the code. Replay the path in the code. If the code can't take a step, fix the model. If it can, report the path in the code's words. Don't weaken a rule to make it pass.
3. When you find a bug the code ships with, record it in `model/findings.json` and in a Finding section here. When it is fixed, the runner prints `NOW HOLDS`: remove it from both, and add a mutant to `model/mutants.json` that brings the bug back, so the rule is still shown to fail.
4. When the model matches the code, move the sync commit above to the commit you checked.

## Scope

Bounds: 3 Turns, 3 agent hosts, one Sandbox Thread, one `StartTurn` call at a time. Left out: the `Recovery` phases and their timing (see `apps/server/src/reconnecting.ts` and its tests), `Building` and `Gone` records, lease extension, sequence numbers, acknowledgement delivery, Stop, a host refusing `StartTurn`, and Turns that redeliver (only the Global chat sets that, and it runs on this device). The model assumes a delivery call on a dropped connection fails rather than hangs. That holds because a closed socket fails pending calls with an `RpcClientError`, and `whileOpen` turns the interruption of a call Glass dropped itself into that same failure.
