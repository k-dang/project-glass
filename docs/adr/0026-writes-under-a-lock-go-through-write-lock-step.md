# Writes under a lock go through `WriteLock.step`

A write under a lock is usually several steps: save to SQLite or a file, update the copy in memory,
tell watchers, and sometimes stop something on the agent host. A fiber can be interrupted between any
two of them, which left a Thread, Lead or Settle half-written. Each place chose its own mix of
`withPermits` and `uninterruptible`, so the nearest example decided whether it was safe. Now a write
to state that outlives the call goes through `WriteLock.step` (`apps/server/src/writeLock.ts`), which
splits it into phases, all under the lock:

- `check` reads, refuses and calls hosts. It can be interrupted, and nothing is written yet.
- `save` makes the one durable write that can fail, and `apply` updates memory and tells watchers, and
  can't fail. The two run as one uninterruptible region, so memory never lags what was saved.
- `after` does slow follow-up work, such as stopping a Turn. It can be interrupted, and if it fails the
  commit stays.

Helpers that write guarded state require `Held`, which only `save` and `apply` provide, so calling one
outside a step doesn't compile. The `glass/architecture` lint rule keeps server code from making its own
lock ([Write locks](../../tools/oxlint/glass/README.md#write-locks)).

## Considered options

- **One helper that makes the whole body uninterruptible**: shorter, but a host that never answers
  would hang a Settle or a shutdown, and a timeout can't cut short an effect inside it.
- **Undoing the save when a later step fails**: a second write that can fail too. Work that spans two
  durable systems saves its decision first and resumes from it instead, as removing a Thread does.
