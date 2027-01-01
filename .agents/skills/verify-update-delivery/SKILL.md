---
name: verify-update-delivery
description: Model-check how a Thread is sent Updates - only when idle, each Event once, none lost, giving up on a PR after three in a row, three at a time, what a Settled Thread still hears, across a Glass restart, a Lead woken after it lost a Turn, an Update its agent never got told again - and how told started work is marked seen (subscription.delivered_through, updates_in_a_row, after_message, RUN_AT_ONCE, GIVES_UP_AFTER, turn_seen_at). Use when a change touches Updates, cutOffTurns, owedWork or owedSubscribers in Transcripts, updateDelivery, deliver, follow or endAll in Subscriptions, settle or isSettledLead in threadSettling, isSettled in ThreadStandings, EventLog.after, GlassSource, lastMessageTurn, lastEndedUpdate, runningUpdates, carriesOutMessage or startIfIdle in Transcripts, or thread_turn.unprompted.
---

# Verify Update delivery

A subscriber, which is always a Thread, is sent an Update when the Event log has Events about a Subscription's subject past its cursor (`delivered_through`) and at least one is of a kind it asked for. The Update carries the pending Events of the kinds it asked for, and the cursor moves past every pending Event in the transaction that starts the Turn. Each Subscription also keeps how many Updates in a row it got (`updates_in_a_row`) and the last Turn a message reached when it got the last one (`after_message`). A Settled Thread hears only that a PR it follows merged or closed, and each of its Subscriptions ends at its next Event; settling a Thread by hand ends its Subscriptions at once. A Settled Lead hears nothing, and any Subscription it still has ends. A Lead whose last Turn was cut off or interrupted is woken by an Update (`cutOff` in its context) that tells the lost Update's Events again and gives back the messages it was on. An Update that never reached its agent is told again to any subscriber, together with anything newer: one Glass quit before handing over ends Interrupted and is sent again once the Thread is idle, and one the agent was too busy with a Turn of its own to take ends Failed with `undelivered` and is sent again once the agent ran another Turn, or once an earlier Cut off Turn, which the agent was still on, ends. `owedWork` derives all of it from the transcript, so nothing else is saved. Once a Turn ends, Glass marks the started Threads its subscriber's last Update told finished or failed seen.

Four models check this:

- [`model/Updates.tla`](model/Updates.tla) models two subscribers, one of them a Lead, each with one Subscription, and checks every order of Events, decisions, wakes, settling, messages, Steers, Turns the Agent harness starts by itself, Turn endings, and one Glass restart.
- [`seen-marks/SeenMarks.tla`](seen-marks/SeenMarks.tla) models one subscriber told about started work, and checks every order of Events, Updates that reach the agent or fail, other Turns, a restart, and Glass marking told work seen.
- [`lead-wakes/LeadWakes.tla`](lead-wakes/LeadWakes.tla) models one Lead's transcript, and checks every order of Events, messages, a Queued message, Turns that finish, stop or are lost, and a restart that keeps or loses the agent host.
- [`undelivered/Undelivered.tla`](undelivered/Undelivered.tla) models one ordinary Thread, its agent host and the `StartTurn` call between them, and checks every order of Events, a message, Turns the agent starts by itself, refused and displaced Turns, a dropped connection that cuts off a Turn the host still runs, and two quits.

## The rules

| Rule | In plain words | Harm if broken |
| --- | --- | --- |
| `NeverCutsIn` | An Update starts only when the subscriber has no Turn running and no Queued message. | An Update cuts into your Turn or goes ahead of your Queued message. |
| `ToldOnce` | No Event goes into two Updates, except one that tells again what a Lead lost or an agent never got. | The agent is put to work twice on the same Event, such as one Thread finishing. |
| `NoneLost` | The cursor never passes an Event of a kind the Subscription asked for without telling it, also while the subscriber waits its turn. Three exceptions: a finish while that Thread's Plan waits on the user (`planFor`) counts as one it did not ask for; a Settled Thread is told only that its PR merged or closed, and settling a Thread by hand drops what it still had to hear. | A failure, a review, or finished work the subscriber was to hear about is never told. |
| `RunsAtMostTheLimit` | No more Updates run at once than the limit, also after a restart. | A broken base branch starts every subscribed Thread together. |
| `ThreadNewsNeverGivenUp` | A Subscription to a started Thread never ends for too many Updates in a row. | A Lead no longer hears of finished work or a merge. |
| `StopsAtTheLimit` | A Subscription to a PR gets no more Updates in a row than the limit, unless a message reached the subscriber, or it was told a comment of the user's, in between. The Update that reaches the limit ends the Subscription, and someone has to turn it on again. The Update that tells a Settled Thread its PR merged or closed doesn't count: it ends the Subscription. | A fix that keeps failing runs forever. |
| `SettledHearsOnlyItsPullRequestEnd` | A Settled Thread gets no Update but the one saying a PR it follows merged or closed, and a Settled Lead gets none. | A Thread that is done, or a Lead you put away, starts working again by itself. |
| `SettledEndsAtNextEvent` | Any Event ends a Settled Thread's Subscription, also one it never asked for. | The Thread you bring back still seems to follow its PR, but never hears what it missed. |
| `MessageLetsItTryAgain` | Once a message reaches a subscriber, the Updates before it no longer count. | A Subscription ends early although you just told the subscriber what to do. |
| `CommentLetsItTryAgain` | While a comment the user posted on the PR waits to be told, the Updates before it don't count. | A Thread you steer only from GitHub stops following its PR after a few rounds. |
| `WaitingStaysUnseen` | Telling that a started Thread waits on the user doesn't mark it seen. | You lose the unseen mark on a Thread whose agent only said it needs you. |
| `SeenOnlyOnceHeard` | Glass marks told work seen only once an Update carrying it reached the agent and wasn't cut off or interrupted. | Nobody acts on finished work: the agent never heard it and your unseen mark is gone. |
| `WokenOncePerLoss` | With no new Events, Glass wakes a Lead only for a lost Turn no Update has told it of since. A Turn that finished, failed or was stopped wakes nothing. | A Lead you stopped starts again, or is put to work twice on the same thing. |
| `GivesUpWaking` | A Lead that loses every Turn is woken no more times in a row than the limit, also across a restart. | A Lead whose agent dies each time it wakes runs forever. |
| `WakesSaySomething` | An Update with nothing new carries news or work given back. | Glass starts a Lead for nothing after you took over. |
| `NewsComesBack` | Every Event past the cursor is in an Update that wasn't lost, or is told again by the next one. | News the Lead was handling is gone when the PC restarts. |
| `MessageComesBack` | A message whose Turn was lost comes back in the Update that wakes the Lead, unless you wrote since and the agent didn't refuse that as busy. | The Lead forgets what you asked, perhaps before its agent ever saw it. |
| `UndeliveredNewsIsOwed` | Every Event past the cursor reached the agent, may have reached it in a Turn that was cut off, or is told again by the next Update. | A failure or a merge the agent was too busy to hear about is never told. |
| `ToldOnceHeard` | The agent hears an Event once, unless the Turn that told it was lost. | The agent is put to work twice on the same Event. |
| `BusyAgentLeftAlone` | After the agent refused a Turn, Glass calls it again only for a new Event, a message, or once another Turn ran or the Cut off Turn it was still on ended. A Turn that was refused or displaced doesn't count as one. A Cut off one does, since Glass can't tell whether the agent took it. | Glass calls a busy agent in a loop. |
| `SentAgainOnceFree` | An Update the agent never got is sent again once the Thread is idle, the agent runs nothing and Glass has saved all it reported. The exception is a host that died first (see Scope). | The news waits until something else happens on the PR. |
| `QueuedNeverStuck` | A Queued message behind a lost Turn doesn't keep Glass from waking the Lead. The wake goes first, and the queue moves on once it is done. | The Queued message and the Lead both wait until you notice. |

## Run

```sh
node tools/tla/check.ts .agents/skills/verify-update-delivery/model/Updates.tla --mutants
node tools/tla/check.ts .agents/skills/verify-update-delivery/seen-marks/SeenMarks.tla --mutants
node tools/tla/check.ts .agents/skills/verify-update-delivery/lead-wakes/LeadWakes.tla --mutants
node tools/tla/check.ts .agents/skills/verify-update-delivery/undelivered/Undelivered.tla --mutants
```

Expect `Result: ok` from each: every rule holds and every mutant is caught. On four cores, the first takes about two and a half minutes, the second a few seconds, the third about three and a half minutes, and the last under a minute. [`tools/tla/README.md`](../../../tools/tla/README.md) explains the output. Read a counterexample, or chart the model, with the `/statechart` skill.

## Coverage

Synced with the code at commit `bd3b0ba7`. Before you trust a result, run `git diff bd3b0ba7 -- <files below>`. If a covered function changed, compare it with its actions first. The rows about `owedWork`, `owedSubscribers`, `TurnFails` and a Settled Lead, and `Undelivered.tla`, were checked later, with the changes that added them.

| Model | Code |
| --- | --- |
| `RecordEvent` in both | `EventLog.record` in `apps/server/src/EventLog.ts`, fed by `eventsBetween` in `apps/server/src/gitHubEvents.ts`, the ended lookups and `recordMerged` (a merge made from Glass) in `apps/server/src/GitHubSource.ts`, and `report` in `apps/server/src/GlassSource.ts`. Ids only grow, also once old Events expire, since `deleteOld` in `EventLog.ts` keeps the newest |
| `RecordUserComment` | A `UserComment` Event, which `withoutAgentComments` in `apps/server/src/userComments.ts` lets through |
| `CommentWaits` in `Count` | `userEventKinds` in `packages/contracts/src/event.ts`, read by `pendingFor` in `updateDelivery.ts` |
| `Decide` | One `whenIdle` transaction in `sendUpdate` in `apps/server/src/Updates.ts`; `whenIdle` in `apps/server/src/ThreadTurns.ts`; `idle` in `apps/server/src/Transcripts.ts` |
| `Pending`, `Asked`, `GivesUp`, `SubscribedAfter` | `pendingFor` and `standingOf` in `apps/server/src/updateDelivery.ts`, over `EventLog.after` |
| `settled` in `Decide` | `isSettled` in `apps/server/src/ThreadStandings.ts`, which `sendUpdate` reads for each decision. The model lets it change between any two |
| `YouSettle` | `settle` in `apps/server/src/threadSettling.ts`, calling `endAll` in `apps/server/src/Subscriptions.ts` for the Thread and, for a Lead, for each Thread it started that isn't Settled |
| `YouSettle` in `Decide` | `isSettledLead` in `threadSettling.ts`, which `sendUpdate` reads before anything else |
| `DecideQuiet` | `deliveredOf` in `updateDelivery.ts` for the Subscriptions that tell nothing, recorded with `deliver` in `Subscriptions.ts`, which moves the cursor or ends the Subscription |
| `SlotFree` | `runningUpdates` in `Transcripts.ts`, counted in `sendUpdate` against `RUN_AT_ONCE` |
| `StartUpdate` in both | `startIfIdle` in `Transcripts.ts`, with `deliver` in the same transaction; a `deliver` whose Subscription is already gone rolls the Turn back |
| `wake` in `StartUpdate` | `due` from `owedWork` in `apps/server/src/cutOffTurns.ts`, which `sendUpdate` reads. The model lets it happen at any idle moment. For a Settled Thread, `heardWhenSettled` in `updateDelivery.ts` first drops what isn't its PR's end |
| `afterNewMessage`, `MessageReaches` | `lastMessageTurn` in `Transcripts.ts`, which reads the Turns a message started (no context or a viewing context, and not `unprompted`) and the Turns with a Steer, against `after_message` |
| `SendMessage`, `QueueMessage`, `QueuedMessageStarts`, `TurnEnds`, `StoppedQueueStarts`, and `TurnFinishes` and `TurnFails` in `LeadWakes.tla` | `stepThread` in `apps/server/src/threadState.ts` |
| `Steer` | The Steer part the Agent harness reports, which `lastMessageTurn` reads |
| `HarnessStartsTurn` | `TurnStarted` from the Agent harness in `writeApplied` in `Transcripts.ts`, saved with `unprompted = 1` |
| `GlassRestarts` in `Updates.tla` | Nothing but the wait order lives in memory (`waiting` in `Updates.ts`). A Turn whose agent host Glass didn't keep ends in `serve` in `ThreadTurns.ts`; a Turn on a kept host keeps running |
| `News`, `LostTurns`, `GivenBack`, `Messages`, `InARow`, `Wakes`, `SendsAgain` in `LeadWakes.tla` | `owedWork` in `apps/server/src/cutOffTurns.ts`, over the Turns `owedWorkOf` in `Transcripts.ts` reads |
| `Unheard`, `Owed`, `GlassThinksFree`, `SendUpdate` in `Undelivered.tla` | `owedWork` for a subscriber that isn't a Lead, and `withLostNews`, in `cutOffTurns.ts`; `sendUpdate` and `sendUpdates` in `Updates.ts`, which also reaches those `owedSubscribers` in `Transcripts.ts` names, since a Subscription may have ended with the Update |
| `HandOver`, `HostAnswers`, `ReplyArrives` | `dispatch` in `ThreadTurns.ts`; `begin` in `apps/server/src/agentHost/turnLoop.ts`, whose refusal carries `agentBusy` |
| `SaveStarted`, `AgentTurnsAway` | `TurnStarted` in `writeApplied` in `Transcripts.ts`, which steps the running Turn with `displaced` |
| `ReplyLost`, `OutlivedByEarlier` | `startFailure` in `ThreadTurns.ts` and `deliveryLost` in `turnState.ts`; `outlivedByEarlier` in `owedWorkOf` in `Transcripts.ts`, which looks for any earlier Turn that ended after the Update was sent |
| `GlassQuits` | `serve` in `ThreadTurns.ts` |
| `MayUpdate` | `whenIdle` in `ThreadTurns.ts` and `startIfIdle` with `aheadOfQueued` in `threadState.ts` |
| `StartUpdate` in `LeadWakes.tla` | `sendUpdate` in `Updates.ts` for a Lead that `owedSubscribers` in `Transcripts.ts` or a Subscription names |
| `EndTurn` in `SeenMarks.tla` | How a Turn ends: see the `verify-turn-lifecycle` skill. `settleUndelivered` in `ThreadTurns.ts` fails an Update the agent host refused, and a restart interrupts one Glass never handed over (`stepTurn` in `apps/server/src/turnState.ts`) |
| `MarkTold` | `markToldBy` and `toldIn` in `GlassSource.ts`, reading `lastEndedUpdate` in `Transcripts.ts` after each `subscribeEnded`; `markSeen` in `Transcripts.ts` |

Each mutant in `model/mutants.json` and `seen-marks/mutants.json` is one way to break this code: skipping the idle check, moving the cursor after the Turn starts, moving it past waking Events while the subscriber waits its turn, keeping a Subscription that gave up, telling a Settled Thread everything, nothing, waking a Settled Lead, or keeping its Subscription after an Event it never asked for, ignoring the limit or counting running Updates in memory, never counting, counting a Turn the Agent harness started as a message, keeping the count in memory, ignoring messages, ignoring the user's comments, forgetting one it passes over or never counting again after one, marking a waiting Thread seen, marking after an Update that failed, was interrupted or was cut off, and marking from the Update still running. `lead-wakes/mutants.json` breaks waking: taking a Stop for a loss, waking again after an Update that was heard, never giving up, forgetting the count in a restart, waking with nothing to say, forgetting the news or the message, and waiting behind the Queued message. `undelivered/mutants.json` breaks telling again: forgetting an undelivered or interrupted Update, dropping its news when something newer is told, not waiting for the busy agent, missing the end of the Cut off Turn it was still on, looking for that Turn only right before the Update, and counting a refused Turn as a sign that it is free.

## When a change touches this code

1. Find the actions for each covered function you changed, and make them do what the code now does. One SQL transaction in the code is one action in the model.
2. Run all four commands. A rule that newly breaks is either a bug in the change or a model that no longer matches the code. Replay the path in the code. If the code can't take a step, fix the model. If it can, report the path in the code's words. Don't weaken a rule to make it pass.
3. When you find a bug the code ships with, record it in that model's `findings.json` and in a Finding section here. When it is fixed, the runner prints `NOW HOLDS`: remove it from both, and add a mutant to that model's `mutants.json` that brings the bug back, so the rule is still shown to fail.
4. When the models match the code, move the sync commit above to the commit you checked.

## Scope

`Updates.tla` bounds: 2 subscribers, one of them a Lead that follows a Thread it started, the other a Thread that follows a PR, 1 Update at once (the code runs 3), giving up after 2 (the code gives up after 3), 3 Events per Subscription, 2 messages, Steers, comments or harness Turns, 1 restart. `SeenMarks.tla` bounds: 1 subscriber, 3 Events, 2 other Turns, 1 restart. `LeadWakes.tla` bounds: 5 Turns, 2 Events, 1 Queued message, 1 restart, giving up after 2 wakes (the code gives up after 3). `Undelivered.tla` bounds: 7 Turns, 2 Events, 2 Turns of the agent's own, 1 message, 2 quits.

An Update lost with its agent host ends Cut off and counts as not heard, though the agent may have acted on it: Glass can't tell, so the Update that wakes a Lead says to check what is already done. `Undelivered.tla` assumes a Turn outlasts one `StartTurn` round trip and the save of its start; if one didn't, the news could be told twice, or wait like the case below, but it wouldn't be lost. It also assumes Glass and the agent host share a clock. When the agent refuses an Update and its host dies before Glass saves the Turn it was busy with, the news waits for the next Event or Turn.

An Update an agent never got still counts towards `updates_in_a_row`; sending it again doesn't count once more. Left out: a Thread that isn't a Lead hearing a cut-off Update again, which it never does; what a Settled Thread hears again, and an undelivered Update left in the Global chat from when it had Subscriptions, which is never sent again (both tested in `apps/server/src/updateSending.test.ts`); a cut-off ending that the agent host's own ending replaces after the Lead was woken; telling the user's comments from an agent's (tested in `apps/server/src/Events.test.ts` and `apps/server/src/Updates.test.ts`); which Events a read of the mirror records (tested in `apps/server/src/Events.test.ts`), which Events the glass Source records, how long it holds a finish back from a Lead while a PR's checks run or its Thread still has news of the PR to hear, that a check failing later makes a finish news again, and which it marks as needing nothing from the Lead (tested in `apps/server/src/GlassSource.test.ts`), the order in which waiting subscribers start (tested in `apps/server/src/Updates.test.ts`), what Needs you shows, several Subscriptions in one Update, and a canceled Queued message. Also left out: Schedules, which never give up either; subscribing again, which moves the cursor past what was still to be told; the user's toggle on a Thread's own PR (`subscribeThreadToPullRequest.ts`), which starts a new Subscription's cursor before what stands, so turning it off and on tells that again (tested in `apps/server/src/Subscriptions.test.ts`); Glass subscribing a Lead's Thread to the PR it opens (`ThreadPullRequests.ts`), once and from when the PR opened (tested there too); and a Subscription that didn't ask to hear its PR merge or close, which then ends untold.
