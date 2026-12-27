# Local Threads outlive the app

Quitting Glass used to end every local Turn, even though the agent host, not the backend or the
windows, does the work (ADR 0007). Now the backend starts the local host detached and leaves it
running on quit, so a Turn keeps going after Glass quits, as a Sandbox's does (ADR 0012). On the
next launch the backend finds the host from a record in the data directory, asks which Turns it
hasn't yet handed over the end of, and follows its journal from what each Thread last saved. Every
other running Turn ends cut off, or interrupted when no host had it yet. An ordinary Thread then
waits for the user, except that an Update no host had yet is told again. A Lead is woken to carry on
(ADR 0022).

The host stops itself, rather than on a timer, once no backend follows its journal, no Turn is
running, and a backend has acknowledged everything in the journal. A finished Turn awaiting
delivery or a pending Permission request keeps its host until Glass opens again. Claude Code, pi
and Codex can pick up a Thread from their own saved sessions on a new host. A host whose record is
gone or names another host also stops once no backend follows its journal, so a host Glass forgot,
or whose data directory was deleted, doesn't run until the device restarts.

The local host commits each numbered event to a private SQLite outbox before publishing it.
Glass commits the transcript and each Thread's cursor together before acknowledging a batch.
Both databases use FULL synchronization so SQLite flushes the transcript to disk before the host
removes its copy. The host deletes acknowledged events.

If the host dies, Glass opens the outbox exclusively and saves pending events
before deciding which Turns were cut off. It skips events already saved for that host and Thread,
even if another Thread in the batch was never saved. A new host starts with an empty outbox and a
fresh identity. A recovered ending can finish a Turn. A partial reply cannot resume a dead process.
Sandbox journals stay in memory because Glass cannot assume access to a replaced host's disk.

Glass reattaches only to a host with the same fingerprint, meaning the same host bundle, and asks
any other to shut down. Sandboxes reattach to any host that speaks the same protocol, but a local
host that does would keep running old harness code for as long as Glass stays open. Which Agent
harnesses are turned on, and their commands, aren't part of the fingerprint: the backend sends
them to the host each time it attaches and again whenever they change in Settings, and the host
checks those harnesses again, so a running host never needs replacing for them.

## Considered options

- **Keep the whole backend running as a daemon** (ADR 0001's deferred option): only the host does
  the work, and it already runs as its own process.
- **Stop an unattended host after a fixed time**: this would end Turns that are rightly waiting on
  the user.
- **Write the journal only when the host exits**: a crash can happen before the host gets to write it.
- **Drain an old host while a new one takes new Turns**: two local hosts and two journals to follow,
  just to save the Turns that are running during an update.

## Consequences

- Background work that a Claude Code agent leaves running after its Turn ends doesn't keep the
  host alive, so quitting Glass still ends that work.
- The Global chat still ends interrupted on relaunch. Its pi holds a Glass tools
  credential that died with the backend, so Glass stops it on the host and starts it again.
- The token sits in a file only this user can read. Anyone who can read the data directory can
  already read Glass's database.
