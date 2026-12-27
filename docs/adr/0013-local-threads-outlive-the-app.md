# Local Threads outlive the app

**Decision.** The backend starts the local agent host detached and leaves it running on quit. The next
launch reattaches and follows its journal from where each Thread left off. The host stops itself once
nothing follows it, no Turn runs and everything it wrote was acknowledged.

**Why.** The host does the work, not the backend or the windows, so quitting Glass has no reason to end a
Turn.

- **The host saves each event to its own SQLite outbox before publishing it**, so replies survive a host
  that dies.
- **Glass reattaches only to a host built from the same bundle.** Otherwise old harness code would keep
  running for as long as Glass stays open.

## Accepted costs

- Background work a Claude Code agent leaves after its Turn doesn't keep the host alive.
- The Global chat's Turn still ends on quit, since its tools credential dies with the backend.
- The host's token sits in a file. Whoever can read it can already read Glass's database.

## Rejected

- **The whole backend as a daemon**: only the host does the work.
- **Stopping an unattended host after a fixed time**: ends Turns that rightly wait on the user.
- **Writing the journal only on exit**: a crash comes first.
- **Draining the old host beside a new one**: two journals, just to save Turns during an update.
