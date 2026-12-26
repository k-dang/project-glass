# Schedules are Subscriptions to set times

An agent asked to "check in 20 minutes whether CI is through", "look at this PR again tomorrow
morning", or "every weekday at nine, go through my open PRs" had no way to be woken then. Now it
adds a Schedule: a Subscription whose subject is a set time, once or repeating, and whose note is
what the user asked for then. The clock is another Source on the Event log (ADR 0019), reporting an
Event each time a Schedule comes due, so cursors, waiting until the subscriber is idle, running
three at once, listing, ending, and removal with the Thread stay as they are. A one-off ends once
its Update is sent, as a PR merging ends a Subscription to it; a repeating Schedule lasts until the
agent or the user ends it.

The Update gives the note as what the user asked for when they set the Schedule, so the agent does
the work as it would have for that message, within what its Thread may do, rather than only
report.

Delivery changes in two ways for a Schedule. Its Updates don't count toward giving up after three
in a row, since it wakes the subscriber only as often as the user asked. And it doesn't come due
again while its last Event waits to be told, then counts on from when its Update started, so a
Thread busy past several due times gets one Update, not a backlog. What bounds a Schedule instead
of giving up is that only a Turn a message started can add one, as with a Subscription to a PR, so
an agent can't add the next Schedule from each Update and keep itself awake.

Glass keeps time only while it runs. The clock checks the wall clock at least once a minute rather
than waiting until the next due time, so it notices a time that passed while the device slept on
waking. A one-off whose time passed while Glass wasn't running or the device slept comes due once the
clock notices, however long ago, marked late. A repeating Schedule catches up only if the clock
notices soon after its time, and otherwise skips that time and waits for the next, so "weekdays at
nine" runs when Glass opens at 9:05 but not at three in the afternoon. The time a repeating
Schedule counts on from is saved with the Subscription, so a restart leaves its next due where it
was.

The clock also checks the deadlines of Checks waits (ADR 0019). A separate Schedule would still
start a Turn after CI finished, so the deadline belongs to the same Subscription as the checks.

## Considered options

- **Schedules apart from Subscriptions, which start a Turn or create a Subscription when due**: a
  second list, a second path to a Turn, and a second cleanup on removal, for what a Subscription
  already does.
- **The Agent harness's own timers**, such as Claude Code's scheduled prompts: they differ between
  Claude Code and pi, live only as long as the harness's session or host, and say nothing to Glass
  about why a Thread woke.
- **Counting a Schedule's Updates toward giving up**: a daily Schedule would stop on its third day
  unless the user wrote to the Thread in between.
- **Letting an Update add a Schedule**, so an agent that finds CI still running checks again later:
  nothing would ever stop it. A Subscription to the PR already says when checks fail.
- **One wait until the next due time**: whether a timer counts while the device sleeps differs
  between operating systems, so "tomorrow at nine" could come due hours late after a night asleep.
- **Catching up a repeating Schedule however late, or not at all**: the first runs a morning
  routine in the afternoon, and the second loses the day when Glass opens a few minutes late.

## Consequences

- A repeating Schedule on a Thread whose work is done keeps waking it until the agent or the user
  ends it.
- A Sandbox Thread's Turns outlive the app (ADR 0016), but its Schedules don't come due until Glass
  opens.
