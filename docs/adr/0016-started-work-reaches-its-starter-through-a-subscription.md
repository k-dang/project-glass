# Started work reaches its starter through a Subscription

**Decision.** Glass is a Source too. When the Global chat or a Thread starts a Thread or an Agent review, Glass
subscribes it to that work, and its news arrives as an Update like any other.

**Why.** Started work had a stream of its own: a second way to deliver news, with its own bookkeeping, and a PR's
news and its Thread's reached the same starter as two Turns.

## Rules

- **Messaging a Thread counts as starting its work**, except when a Thread messages its own starter: that is a
  report back.
- **A finish is told only when it carries news.** Otherwise a starter spends Turns learning nothing, and gives up
  before the real news.
- **Following a Lead ends with its reply**, since the user already sees the rest of a Lead's work.
- **A Lead isn't told of Permission requests**, because it can't answer them.
- **A side chat has no Subscriptions**, so it isn't told about work it starts.
- **The Global chat's Subscriptions outlast its Sessions**, as the work it started does.

## Rejected

- **Keeping the separate stream**: as above.
- **A recipient interface**: there are only two kinds of subscriber, both told when idle.
- **Ending the Subscription at the first outcome**: the starter misses the Turns it asks for next.
- **Following a Lead for good, or its Issues**: the Global chat should answer about Leads when asked.
- **Subscriptions as the record of who started what**: ending one would forget it.
- **To-dos completing through the log**: that starts no Turn and is safe to repeat, so it reads the PR instead.
