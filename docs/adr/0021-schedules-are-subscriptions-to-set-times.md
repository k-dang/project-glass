# Schedules are Subscriptions to set times

**Decision.** A Schedule is a Subscription whose subject is a set time, once or repeating, and the clock is another
Source on the Event log (ADR 0019).

**Why.** Cursors, waiting until idle, listing, ending and removal already exist there.

## Rules

- **A Schedule never gives up**, since it wakes the subscriber only as often as the user asked. Instead, only a
  Turn that a message started can add one, so an agent can't keep itself awake.
- **A busy Thread gets one Update, not a backlog.**
- **A missed one-off still comes due, marked late.** A missed repeat catches up only if noticed soon after:
  "weekdays at nine" runs at 9:05 but not at three in the afternoon.
- **The clock checks the wall clock regularly** rather than sleeping until the next time, because operating systems
  differ on whether timers count while the device sleeps.

## Accepted costs

- Nothing comes due while Glass is closed, even for a Sandbox Thread.
- A repeating Schedule keeps waking a finished Thread until someone ends it.

## Rejected

- **Schedules apart from Subscriptions**: a second list, path to a Turn and cleanup.
- **The harness's own timers**: they differ by harness and end with its session.
- **Letting an Update add a Schedule**: nothing would ever stop it.
