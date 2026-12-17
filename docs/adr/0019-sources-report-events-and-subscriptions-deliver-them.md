# Sources report Events, and Subscriptions deliver them

Glass reacted to things the user didn't do through hand-wired streams, one per reaction: a Started
work update, To-dos completing on merge. A Thread handling its own PR would have added more, each
with its own delivery bookkeeping, and nothing said why a Thread had woken. Now a Source reports
what happens as Events into one SQLite log, and a Subscription tells a Thread or the Global chat
about the Events on its subject in an Update. Glass itself reports on the work the Global chat and
Threads start (ADR 0020). To-dos completing on merge still read the Thread's PR, since that starts
no Turn and doing it twice changes nothing.

The log is what gets delivered. Each Subscription keeps a cursor into it, and Glass moves the cursor
past the Events an Update carries in the same transaction that starts the Update's Turn, so each
Event is told once, also across a restart. The one exception is a Lead whose Update was lost with
Glass or its agent host: the Update that wakes it tells the same Events again (ADR 0022). Glass
waits until the subscriber is idle and sends one Update with the new Events of the kinds the
Subscription asked for, oldest first; the cursor moves past the other kinds untold. Glass doesn't
decide whether an Event still holds: checks that failed and passed again while the subscriber was
busy arrive as both Events, and the agent judges what is left to do.

A Source only reports Events with a schema and checks what a Subscription may be about. Delivery,
who may subscribe, giving up after three Updates in a row, and running three at once know nothing
about where Events come from, except that a Schedule's Updates never give up (ADR 0021). GitHub
reports Events only for PRs a Subscription covers, by comparing each read of the PR mirror with the
one before; the first read for a Subscription reports what already stands. A subscriber to a PR
Glass already reads hears what stands in the reply to its subscribing instead, since that read
reported it before the Subscription began. The mirror is already polled, and a desktop app has no
public address for webhooks.

## Considered options

- **Deliver what is still true, decided from the PR's state**: no stale Updates, but every Source
  must say what holds now, which a set time or a webhook can't, and telling each state once needs
  its own bookkeeping per reason.
- **Each Event as its own Turn or a Steer**: a burst of Events becomes a burst of Turns, and a Steer
  cuts into the user's work.
- **No log, one derived stream per reaction**: what Glass had. Each reaction reinvents delivery,
  and "why did this Thread wake?" has no answer.
- **Webhooks**: need a public address or a relay the user doesn't run.

## Consequences

- An Update can tell the agent about something already undone, at the cost of a short Turn.
- A Subscription that gave up keeps its Events, and the next message its subscriber gets lets
  them through.
- Something that happens and is undone between two reads of the mirror is never an Event.
- Glass reports nothing after it quits, and the first read once it opens again reports what changed.
- A new Source, such as a folder, adds Events and a subject; delivery stays as it is unless the
  subject needs otherwise, as a Schedule does (ADR 0021).
