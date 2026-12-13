# One way to write under a lock: `WriteLock.step`

A write to state that outlives the call goes through `WriteLock.step`. `WriteLock.exclusive` is for reads
and external work and provides no `Held`. `glass/architecture` rejects a direct `Semaphore` import in
`apps/server/src`. The same line is in [`AGENTS.md`](../../AGENTS.md).

This file is the design, copied from branch `docs/atomic-step-design` (that branch is not merged). The
migration in section 4 has landed. Runnable proof sketch (non-product, stored as `.txt` so `pnpm check`
skips it): [`atomic-step/atomicStep.sketch.ts.txt`](atomic-step/atomicStep.sketch.ts.txt) and
[`atomic-step/atomicStep.sketch.test.ts.txt`](atomic-step/atomicStep.sketch.test.ts.txt) (7 tests pass on
Effect 4.0.5).

## Problem

A write under a lock is usually 2 to 4 steps: save to SQLite or a file, update the in-memory mirror
(`SubscriptionRef`), tell watchers, and sometimes stop something on the host. Every step is an
interruption point. A fiber is interrupted when its RPC caller goes away, a Thread is stopped or removed,
or a Settle supersedes work. An interrupt between steps leaves a Thread, Lead, or Settle half-written.
Today each site chooses its own `withPermits` and `uninterruptible` arrangement, so the nearest example
decides whether it is safe. Examples on main disagree (see "Effect 4 facts" and the inventory).

## Effect 4 facts this rests on (read in `Semaphore.ts`, then run)

1. `semaphore.withPermits(1)(body)` waits under `restore` and runs `body` in the caller's interruptibility.
   The permit is taken and released inside an uninterruptible mask, so an interrupt never strands a permit
   (the 2a448641 bug was a hand-rolled `take`/`release` that could).
2. So the order matters. `withPermits(1)(uninterruptible(body))` waits interruptibly and protects the body
   (`pullRequestJobs.locked`, `SettingsStore.update`). `uninterruptible(withPermits(1)(body))` makes the wait
   uninterruptible too: a queued fiber can never be interrupted until the holder finishes
   (`Sandboxes.write` has this order today; verified with a scratch test).
3. `timeoutOption` and `timeout` cannot cut short an effect inside `uninterruptible` (verified). A step that
   wraps a host call in a timeout, like `Threads.removeIf`'s 10 second stop, must keep that call outside the
   protected region.
4. `Fiber.interrupt` waits for the target to finish, so interrupting a step waits for its commit. Commits
   must be short and local.
5. `forkIn(scope)` and `forkChild` default to `uninterruptible: false`: a fiber forked inside a commit is
   interruptible, so forks started there need no special flag.

## 1. Inventory

Scope: every `Semaphore` / `withPermits` site in `apps/server/src` (18 files; the 19th match is the
renderer's `savedPlace.ts`, one local write, out of scope), every `keyedLock` user, and the other multi-step
writes near them. "Hit" means one of the 11 commits, #571, or #587 touched the site.

Risk: H = state is wrong until restart and a retry does not repair it; M = wrong until the caller retries or
a later event; L = self-heals, no async gap, or already protected.

### Thread, Lead, Settle

| Site (lock)                                                               | Steps                                                                                                                       | If interrupted halfway                                                                                                                                                                                                | Risk | Hit                                                                                                                                          |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `Transcripts.changeWith` / `advance` (`withThread`, keyed)                | tx commits the Turn row, then `refreshWaiting`, `refreshUnseen` + `setRunning`, then `PubSub.publish`                       | Row says ended; the waiting, unseen, and running caches and watchers keep the old answer. A repeated event is "unchanged", and `afterStep` then repairs nothing                                                       | H    | Neighbor only: 76715270 reworked this file's stop and Steer handling, not this window                                                        |
| `Threads.settle` (`writeLock`, keyed)                                     | `UPDATE settled_at`, `settledByHand` ref, `turns.stop`, stop each background task                                           | After the SQL: Settled in the database, not in the mirror, until restart or a retry. After the ref: recorded but the Turn or tasks still running (safe by design: `ThreadStandings` hides a Thread with work running) | M    | 9aef9c62 (#587: failed task stop left it stopped but unsettled), 1a5d6171 (moved settle under `writeLock`; by its message, the #571 finding) |
| `Threads.saveBranch`, `saveHead`, `update`, `changeLead` (`lock`)         | `UPDATE thread` or `lead`, then `replaceRow` / `replace`                                                                    | Database ahead of `rows`; `find` serves the stale row, and the next `saveBranch` merges from it                                                                                                                       | M    | none                                                                                                                                         |
| `Threads.writeTo` (`writeLock`; send, steer, bring back)                  | `keepGoing` SQL, ref, then the write                                                                                        | Thread marked kept-going without its message; benign                                                                                                                                                                  | L    | 1a5d6171                                                                                                                                     |
| `Threads.removeIf`, `threadRemoval.begin` / `finish`                      | stillWanted, stop on host (10 s timeout), kept-because check, then `begin`: `removing = 1`, drop from `rows`, fork `finish` | `begin` is now one uninterruptible step; `finish` resumes from `removing`. The long awaits are inside the lock and must stay interruptible                                                                            | L    | e4c9305f, d21bb3a3 (worktree removal retry)                                                                                                  |
| `Threads.insert` (`lock` + tx)                                            | pin packs, INSERT, Lead rows, ref, first Turn                                                                               | tx rolls back and `onError(forget)` runs                                                                                                                                                                              | L    | none                                                                                                                                         |
| `LeadNotes.write` (`lock`)                                                | read room, check version, INSERT, `wrote`                                                                                   | Note saved, watchers not told until the next write                                                                                                                                                                    | L    | 1b7d845e (stale version refused; a lost-write fix, not an interrupt fix)                                                                     |
| `Issues.file` / `describe` / `stand` / `completeMerged` (`lock`)          | INSERT, then ref; `completeMerged` loops them                                                                               | Database ahead of the mirror; the loop is repeatable                                                                                                                                                                  | M    | none                                                                                                                                         |
| `GlobalChat.startFresh` (`sessionLock`)                                   | stop pi and revoke, tx end old and insert new Session, `session` ref                                                        | After the tx, the ref still names the ended Session until a retry                                                                                                                                                     | M    | none                                                                                                                                         |
| `ThreadTurns.stop` / `dispatch` (`withThread`)                            | advance `stop`, stop on host, else advance `notOnHost`                                                                      | Turn stuck `stopping`. A second stop re-sends (`stopping` + `stop` is unchanged, and the caller still sees `stopping`)                                                                                                | L    | 14d29a01, 899bdb0b, e77d8887, 76715270 (host side `turnLoop`, no lock)                                                                       |
| `HostThreads` (`withThread`), `turnLoop.stopWith`                         | `open`: start session, `running.set`; `startTurn`; stop                                                                     | No async gap in `open`; `startTurn` and `stopWith` are already `uninterruptible`                                                                                                                                      | L    | 42c297ef, 14d29a01                                                                                                                           |
| `Sandboxes.write` (`recordLock`), `followFrom`, `connect` (`connectLock`) | persist, then `change`; save journal position; connect loop                                                                 | `write` is atomic but its wait is uninterruptible (fact 2). `connect` uses a correct mask                                                                                                                             | L    | 24a61555 (persisting `journal_turn`; a state-loss fix)                                                                                       |
| `pullRequestJobs.locked` / `apply` (`job.lock`)                           | save, then `around(set state)` (stop work, set, fork)                                                                       | Already the right shape                                                                                                                                                                                               | L    | 2a448641                                                                                                                                     |
| `threadBranchNaming` (`branchLock`, `choosing`)                           | rename on host, then save naming state                                                                                      | Renamed on host but still `Renaming`; the retry falls back to `CurrentBranch`                                                                                                                                         | L    | none                                                                                                                                         |

### Elsewhere

| Site                                                                                                                        | Steps                                                                  | If interrupted halfway                                                            | Risk |
| --------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ---- |
| `PullRequestMirror.sync` (`lock`)                                                                                           | `events.record`, then `commit` (ref, file)                             | Events recorded, mirror not advanced: the next sync records the same Events again | M    |
| `Queue.remove`, `restore`, `reviewed`, `setEnabled` (`lock`)                                                                | DELETE or INSERT, then `cancelWork` / `startWork` / `cancelBackground` | Row and background work disagree                                                  | M    |
| `LocalAgentHost.stop` / `clientHosting` (`lock`)                                                                            | forget record, publish, close scope; launch, record, `step`            | Record forgotten while the host stays attached                                    | L    |
| `PullRequestLists.list` (`lock`)                                                                                            | sync, then `lastSync`                                                  | `lastSync` stale until the next poll                                              | L    |
| `SettingsStore.update`                                                                                                      | load, write                                                            | Already the right shape (`uninterruptible` inside `withPermits`)                  | L    |
| `Checkouts` / `reviewHosting` (`keyedLock`)                                                                                 | long git work; folder removal                                          | `checkoutInto` removes its folder `onError`; no state mirror                      | L    |
| `GitHubClient` `pendingReviewWrites`, `readsLock`                                                                           | serialize remote calls                                                 | Remote retry is safe                                                              | L    |
| `ToDos.withImages`, `AgentReviews.work`, `sentSkills`, `glassTools.recordedFor`, `ClockSource`                              | hand-rolled `uninterruptibleMask`, no lock                             | Already protected with compensation                                               | L    |
| Limiters, not write locks: `GitHubRequestPolicy`, `PullRequestWorkspaces`, `LocalSkills`, `pullRequestJobs.backgroundSlots` | bound concurrency                                                      | Nothing to protect                                                                | none |

Not every one of the 11 commits is this class. 14d29a01, 899bdb0b, e77d8887, and 42c297ef are agent host
`uninterruptible` fixes with no lock. 1b7d845e and 24a61555 are lost-write and lost-state fixes, and d21bb3a3
is a non-repeatable removal. Three (2a448641, e4c9305f, 9aef9c62) plus #571 and #587 are the lock plus
interruption shape this helper owns. The other eight share the root idea (a decision must land together, and
follow-through must be repeatable), which the phase split below makes explicit.

Two highest-risk sites: `Transcripts.changeWith` (every Turn transition, no repair) and `Threads.settle`
(every Settle, and the pattern `saveBranch`, `changeLead`, and Issues copy).

## 2. The helper

```ts
// apps/server/src/writeLock.ts (replaces keyedLock.ts)
export interface Held<Lock extends string> {
  readonly lock: Lock
}

export interface WriteLock<Lock extends string> {
  /** The only way to write guarded state. */
  readonly step: <Checked, Saved, Committed, E1, R1, E2, E3 = never, R3 = never>(
    key: string,
    phases: {
      /** Interruptible. Reads, refusals, host calls, timeouts. Nothing is written yet. */
      readonly check: Effect.Effect<Checked, E1, R1>
      /** Uninterruptible. The one fallible write: a statement, a transaction, or a file. */
      readonly save: (checked: Checked) => Effect.Effect<Saved, E2, Held<Lock>>
      /** Uninterruptible. Cannot fail: mirror, publish, fork. */
      readonly apply: (checked: Checked, saved: Saved) => Effect.Effect<Committed, never, Held<Lock>>
      /** Interruptible, still under the lock. Must be safe to run again. */
      readonly after?: (committed: Committed) => Effect.Effect<void, E3, R3>
    },
  ) => Effect.Effect<Committed, E1 | E2 | E3, R1 | R3>
  /** Mutual exclusion only; provides no `Held`, so it cannot run guarded write helpers. */
  readonly exclusive: <A, E, R>(key: string, effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
  readonly held: Context.Service<Held<Lock>, Held<Lock>>
  readonly activeKeys: Effect.Effect<ReadonlyArray<string>>
}

export const WriteLock: {
  /** A singleton lock (Queue, Issues) uses one constant key. */
  readonly keyed: <Lock extends string>(name: Lock) => WriteLock<Lock>
}
```

Settle, written once the shape exists:

```ts
const ThreadWrite = WriteLock.keyed("ThreadWrite")

// guarded helpers declare the token, so they cannot run outside a step (#571 becomes a type error)
const recordSettled = (threadId: string, at: DateTime.Utc): Effect<void, ThreadError, Held<"ThreadWrite">> => ...

const settle = (threadId: string) =>
  ThreadWrite.step(threadId, {
    check: find(threadId).pipe(Effect.tap(refuseLead), Effect.zip(DateTime.now)),
    save: ([, now]) => recordSettledRow(threadId, now),
    apply: ([, now]) => SubscriptionRef.update(settledByHand, withMoment(threadId, now)),
    after: ([row]) => turns.stop(threadOf(row)).pipe(Effect.andThen(stopBackgroundTasks(row))),
  })
```

### Options compared

|                                             | A. `atomicStep(lock, effect)` = `withPermits(1)(uninterruptible(effect))`                | B. Lock type that only hands out its permit through `step(effect)` | C. Phases `check / save / apply / after` (chosen)                             |
| ------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| Bare `withPermits` possible                 | yes, `Semaphore` stays importable                                                        | no, the semaphore is private                                       | no, same as B                                                                 |
| Long awaits inside                          | uninterruptible: Settle's host stop and `removeIf`'s 10 s timeout cannot be cut (fact 3) | same as A                                                          | stay in `check` or `after`, interruptible                                     |
| Says what must be atomic                    | no, the caller wraps everything or guesses                                               | no                                                                 | yes: `save` plus `apply` only                                                 |
| Partial failure inside                      | caller's problem                                                                         | caller's problem                                                   | one fallible `save` first; `apply` is `never`, so it cannot fail after `save` |
| Guarded helpers run outside the lock (#571) | yes                                                                                      | yes                                                                | no, `Held` is in their `R`                                                    |
| Cost                                        | one function                                                                             | one module                                                         | one module, and helpers gain an `R`                                           |

A and B fix the wait order and nothing else; whole-body `uninterruptible` would make Settle hang a shutdown
on a host that never answers. C keeps the protected region to the part that must not split.

### Semantics

- **Waiting for the lock:** interruptible, takes no permit, writes nothing. Callers must not wrap a step in
  `Effect.uninterruptible`: `withPermits` waits in the caller's state (fact 2). The step does not force
  `interruptible` itself, so a caller that is deliberately uninterruptible (a mask around a larger unit)
  keeps its choice.
- **`check`:** interruptible. If it fails or is interrupted, nothing was written. Re-read anything you
  validate here: the lock is held from before `check` through `apply`, so it cannot go stale.
- **`save` then `apply`:** one uninterruptible region. `save` fails with a typed error: `apply` does not run,
  memory is unchanged, nothing to undo. `save` succeeds: `apply` always runs, and an interrupt arriving
  meanwhile is delivered after it. Several statements are one `save` inside `sql.withTransaction`.
- **No rollback or compensation.** The order is durable first, mirror second. A step that needs two durable
  systems (SQLite and a git worktree) is not one step: record the decision durably (`removing = 1`) and make
  the second part a resumable job, as `threadRemoval` does.
- **`after`:** interruptible and under the lock, so a later Send or Steer on that Thread still waits behind
  a Settle's stop. The commit stays if `after` is interrupted or fails; the caller sees the error, and
  repeating the call finishes the job. `after` must therefore be idempotent. That is the 9aef9c62 rule
  ("record first, then stop") made structural.
- **Nesting:** different locks nest freely. The existing order is `ThreadWrite` (Threads) then `withThread`
  (ThreadTurns) then `withThread` (Transcripts); `readBranch` takes `branch` then `ThreadRows`. The module
  doc lists the order. Re-entering the same lock deadlocks (Effect semaphores are not reentrant); `step`
  inside `save` or `apply` is a bug, and no runtime guard is proposed.
- **Interruption inside `apply`:** none. `apply` may fork (`forkIn(scope)`), publish, and update refs, and
  must not wait on a host or the network.

## 3. Enforcement

Types and module boundaries first:

1. `WriteLock` exposes `step` and `exclusive` only; there is no `withPermits` or semaphore on it.
2. Guarded write helpers take `Held<Lock>` in their `R`. Calling one from `exclusive`, or from a bare
   handler, leaves `R` non-empty, which fails at the first service boundary typed `Effect<A, E>`. That
   turns #571 (a write without the lock) into a compile error.
3. `apply: Effect<_, never, _>` makes "a second fallible write after the first" unrepresentable.
4. `phases` is a literal with named fields, so the nearest example is already the template.

One lint, because types cannot do it: TypeScript cannot hide `Semaphore` in `effect`, so a new
`Semaphore.make(1)` next to a `SubscriptionRef` still compiles. Extend the existing `glass/architecture`
rule (it already restricts imports by module) to reject `Semaphore` from `effect` in `apps/server/src`
outside `writeLock.ts` and the limiter holdouts. No lint on `Effect.uninterruptible` (ClockSource, ToDos,
and sentSkills use it correctly), and none on what is inside a step.

Landed holdouts, each with a comment in `tools/oxlint/glass/architecture.ts`: `writeLock.ts` (the
implementation), `writeLock.test.ts` (the raw-Semaphore baseline), `GitHubRequestPolicy`,
`PullRequestWorkspaces`, `LocalSkills`, `pullRequestJobs` `backgroundSlots`, and `Sandboxes` `connectLock`.

Known leak: `exclusive` can still run a raw `UPDATE`, because only named helpers carry `Held`. The
mitigation is the rule in [`AGENTS.md`](../../AGENTS.md): a write to state that outlives the call goes
through `WriteLock.step`; `exclusive` is for reads and external work and provides no `Held`. There is no
lint on SQL text.

## 4. Migration

Each PR is verifiable alone with `pnpm check` plus the tests named.

1. **Module and proof.** `writeLock.ts` with the sketch's tests promoted to `writeLock.test.ts`. `keyedLock.ts`
   becomes `WriteLock.keyed(...).exclusive`: a mechanical rename of `withLock` in 7 files (ThreadTurns,
   HostThreads, Transcripts, Checkouts, reviewHosting, threadBranchNaming, Threads), no behavior change.
   Adds the allowlist lint. Verify: old `keyedLock.test.ts` cases pass against `exclusive`.
2. **Thread Turn transitions.** `Transcripts.changeWith`: split `writeStep` into `check` (read state, decide),
   `save` (persist in the tx), `apply` (refresh waiting, unseen, running; publish). Verify:
   `Transcripts.test.ts` interrupt test T1 (below) plus the existing `ThreadTurns` suite.
3. **Settle and Thread rows.** `Threads.settle`, `saveBranch`, `saveHead`, `update`, `changeLead`, `writeTo`,
   `threadRemoval.begin`, with `Held<"ThreadWrite">` and `Held<"ThreadRows">` on `replaceRow`, `replace`, and
   the Settle recorder. Verify: `Threads.test.ts` interrupt test T2 plus existing Settle and removal tests.
4. **Lead and Global chat.** `LeadNotes.write`, `Issues`, `GlobalChat.startFresh` and `changeModel`. Verify:
   the `Leads`, `Issues`, and `GlobalChat` server tests, each with a halfway interrupt case.
5. **Everything else.** `Sandboxes.recordLock` (drops the wrong order), `pullRequestJobs.locked`,
   `PullRequestMirror.sync` (events and commit become one step), `Queue`, `SettingsStore`,
   `LocalAgentHost.stop`, `PullRequestLists`. Verify: each file's existing suite; the Mirror and Queue ones
   get an interrupt case. What remains on `Semaphore` is the holdout list in section 3.
6. **Rule text.** The `AGENTS.md` line at the top of this file, and the `glass/architecture` message that
   names `WriteLock.step`. Three single-permit mutexes that were still raw Semaphores (`GlobalChat` host
   start and stop, `threadBranchNaming` name choice, `GitHubClient` review writes and read dedupe) go
   through `WriteLock.exclusive`.

PRs 2 to 5 do not depend on each other; 1 comes first and 6 last.

## 5. Proof

Done: the sketch's 7 tests (run in `apps/server`, all pass). They interrupt at the point between the first
and second write, deterministically, with a `Deferred` set at the gap and one `yieldNow`, no sleeps.

| Test                                                              | Main's shape                                                                                             | With `step`                                                  |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Settle: interrupt between `settled_at` and `settledByHand`        | fails: database has the row, mirror does not (`["settled_at"]` and `[]`; the test asserts this baseline) | both land                                                    |
| Turn transition: interrupt after the row, before the second cache | fails: `ended=true`, `running=false`, `unseen=false`                                                     | all three land                                               |
| Settle stuck in `after` (host never answers)                      | n/a                                                                                                      | interrupt completes, record kept, lock freed, next step runs |
| Waiter interrupted while the lock is held                         | n/a                                                                                                      | returns, writes nothing, key forgotten                       |
| Failed `save`                                                     | n/a                                                                                                      | `apply` not run, typed error surfaces                        |

Also verified by scratch test (not kept): `uninterruptible(withPermits(...))` leaves a queued fiber
uninterruptible, and `timeoutOption` inside `uninterruptible` does not fire.

Not done, because it needs one new test fixture (a `SqlClient` wrapper that completes a `Deferred` after a
named statement, like `test/wrappedFileSystem.ts` does for files):

- **T1** (`Transcripts.test.ts`): wrap SQL to signal after the `UPDATE thread_turn` that ends a Turn; fork
  `advance(..., hostEnded)`; interrupt at the signal; assert `WatchThreadStandings` no longer shows the Thread as Working
  and the Thread shows as unseen. On main the Thread stays "working".
- **T2** (`Threads.test.ts`): signal after `UPDATE thread SET settled_at`; interrupt `SettleThread`; assert
  `WatchThreadStandings` shows the Thread as Settled (once its work has ended) and that a second `SettleThread`
  succeeds. On main the mirror lacks it.

## 6. Open questions for Kevin

1. **Keep `exclusive` beside `step`?** Checkouts (minutes of git), `ThreadTurns.withThread`, and
   reviewHosting need mutual exclusion without a mirror, and forcing them through phases is contortion.
   The cost is a second door that an agent can copy for a write. _Recommend:_ keep it, make it provide no
   `Held`, and say so in the `AGENTS.md` line. Landed: `exclusive` provides no `Held`, and the line says so.
2. **Put `Held` in the `R` of write helpers everywhere, or only in Threads, Transcripts, LeadNotes, and
   Issues first?** It is what turns #571 into a type error, but it changes helper signatures and adds `R`
   noise to `Effect.fn` bodies. _Recommend:_ only those four files in PRs 2 to 4; elsewhere add it when a
   file is next touched.
3. **After an interrupt in `after`, leave "recorded but unfinished" for the user's retry, or resume it
   automatically at startup?** Settle is the case: `ThreadStandings` already hides a Thread with work
   running, and 9aef9c62 chose record-first. _Recommend:_ no automatic resume; retry is the recovery, and
   `after` must be idempotent.
