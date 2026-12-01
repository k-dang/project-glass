---
name: verify-agent-review-job
description: Model-check the lifecycle of a PR's Agent review job, and the Tour job that shares it, with its Thread, checkout folder, the Queue, and Glass restarts (pull_request_job, transition in pullRequestJobs). Use when a change touches pullRequestJobs, how AgentReviews or Tours start, cancel, save, fail, or mark done, the Queue's start and cancel of Queue work, or how StartedWork, GlassSource, or the Inbox read a review's status.
---

# Verify the Agent review job

A PR's Agent review job has one saved lifecycle in `pull_request_job`, changed only by `transition` in `apps/server/src/pullRequestJobs.ts`. Around it sit the review's Thread, its checkout under `agent-review-checkouts/`, the Queue starting and cancelling background work, and Glass quitting and starting again. [`model/AgentReviewJob.tla`](model/AgentReviewJob.tla) models one PR's job and checks every order of those steps up to the bounds below. Tours run on the same `pullRequestJobs` and `transition` without a Thread or checkout, so the lifecycle rules cover them too.

## The rules

| Rule | In plain words | Harm if broken |
| --- | --- | --- |
| `ReportsHowItEnded` | The job reports finished only when its latest run saved a review, and cancelled only when the user cancelled it. | The Global chat hears that a cancelled re-review finished, because an older review is still saved. |
| `NoActiveJobWithoutWork` | A waiting or running job always has a fiber doing its work. | After a restart the review shows "Agent reviewing" forever, and Cancel or the Queue can't start it again. |
| `BackgroundOnlyForQueued` | Background work waits or runs only for a queued PR, with Queue work on. | A PR removed mid-add, or Queue work turned off, still runs an Agent review nobody asked for. |
| `ReviewKeepsItsThread` | A saved review's Thread exists. | Follow-ups on the review fail, and the review points at a Thread that's gone. |
| `NoStrayThreadsOrCheckouts` | Every review Thread and checkout belongs to the saved review, the running one, or a replaced review waiting to be removed. | Hidden review Threads and checkout copies pile up on disk. |

## Run

```sh
node tools/tla/tlc.ts .agents/skills/verify-agent-review-job/model/AgentReviewJob.tla --mutants
```

Expect `Result: ok`: every rule holds and every mutant is caught. [`tools/tla/README.md`](../../../tools/tla/README.md) explains the output.

## Coverage

Synced with the code at commit `ddc1b079d855731036f0070f38b4451e74eae0d3`. Before you trust a result, run `git diff 3e76333d -- <files below>`. If a covered function changed, compare it with its actions first.

| Model | Code |
| --- | --- |
| `YouStart`, `StopFiber` | `start`, `apply` and `stopWork` with the `Start` event in `apps/server/src/pullRequestJobs.ts`; `start` in `apps/server/src/AgentReviews.ts` |
| `QueueAdd`, `QueueStarts`, `QueueStartsLate` | `add` and `startWork` under the Queue lock in `apps/server/src/Queue.ts`; `startInBackground` with the `Queue` event in `pullRequestJobs.ts` |
| `YouCancel`, `QueueRemove`, `TurnOff`, `TurnOn`, `Cancel` | `stopJob` with the `Cancel` event in `pullRequestJobs.ts`; `remove`, `reviewed`, `cancelWork`, and `setEnabled` in `Queue.ts` |
| `TakeSlot` | the `TakeSlot` event once `backgroundSlots` gives a permit, in `startInBackground` |
| `Copy`, `CreateThread`, `AgentAnswers` | `work` and `follow` in `AgentReviews.ts`: `checkoutRuns.copy`, `threads.createForReview`, `dropReviewCheckout` |
| `Commit`, `RemoveReplaced` | `save` in `AgentReviews.ts`; `commit` with the `Finish` event in `pullRequestJobs.ts` |
| `Fail` | the `onError` cleanup in `work`, then `settle` with the `Fail` event |
| `MarkDone` | `markDone` with the `MarkDone` event; `markSeen` in `apps/server/src/GlassSource.ts` |
| `Quit`, `Restart` | the backend scope closing; `jobFor` with the `Load` event; `unkept` and `removeAll` in `AgentReviews.ts` |
| `Reported` | `reviewStates` in `apps/server/src/StartedWork.ts`; `jobFinished` and `jobFailure` in `packages/contracts/src/agentReview.ts` |

## When a change touches this code

1. Find the actions for each covered function you changed, and make them do what the code now does. One locked section of a job, or one Queue method under the Queue lock, is one action. If the change adds a new way to start, end, or cancel a job, add an action.
2. Run the command. A rule that newly breaks is either a bug in the change or a model that no longer matches the code. Replay the path in the code, one action at a time. If the code can't take a step, fix the model. If it can, the change has a bug: report the path in the code's words. Don't weaken a rule to make it pass.
3. When you find a bug the code ships with, record it in `model/findings.json` and in a Finding section here. When it is fixed, the runner prints `NOW HOLDS`: remove it from both, and add a mutant to `model/mutants.json` that brings the bug back, so the rule is still shown to fail.
4. When the model matches the code, move the sync commit above to the commit you checked.

## Scope

Bounds: 3 runs of one PR's job. Treated as one step: a section under the job's lock, a Queue method under the Queue lock, and the startup sweep, whose list Glass reads before any new run can start. Left out: several PRs sharing the two background slots, Follow-ups checking the Revision out again, the progress a running job shows, storage failures when saving a status (Glass logs them and keeps the status in memory), and removals that fail (the next startup sweeps them).
