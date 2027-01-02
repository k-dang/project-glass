# Sources report Events, and Subscriptions deliver them

**Decision.** A Source reports what happened as Events into one SQLite log. A Subscription keeps a cursor into
that log and tells a Thread about its subject in an Update, sent once the Thread is idle.

**Why.** Each reaction used to have its own stream and its own delivery bookkeeping, and nothing said why a
Thread had woken. With one log, delivery doesn't care where Events come from.

## Rules

- **An Event is told once, with two exceptions.** The cursor moves in the transaction that starts the Update's Turn.
  Events are told again when the agent never got them, and when a Lead lost the Turn that told it, even if it had
  started on them.
- **Glass doesn't judge whether an Event still holds.** The agent reads what happened and decides.
- **A Subscription to a PR ends after a few Updates in a row** without a word from the user, so a fix that keeps
  failing can't run forever. The last Update says so, and someone has to turn it on again. A Lead's Subscription to
  a Thread that isn't a Lead never gives up: after its first finish, a finish is news only once someone sent it a
  message, background work started a Turn or its PR's checks failed, so ending it hides work the Lead or the user
  asked for.
- **Glass follows a PR by itself only for a Thread a Lead started**, since each Update costs a Turn. Agents left to
  subscribe there didn't. For other Threads, the user or the agent asks.
- **A Lead always hears of the Threads it starts; another Thread only when its agent asks, and only until the next
  finish or failure.**
- **The Thread hears of its PR, not its Lead.** Glass holds the Thread's finish back from the Lead while the Thread
  still has news of its PR to hear, so only one of them acts on a failure.
- **Only people with write access, and bots, count as review feedback**, since anyone can comment on a public
  PR and an Update puts their words before an agent.
- **A comment is the user's if none of the PR's agents had a Turn running when it was posted.** Agents post
  through the user's account, so GitHub can't say.

## Accepted costs

- An Update can tell of something already undone, and something undone between two reads is never told.
- A comment the user posts while one of the PR's agents works is never an Event.
- An agent that isn't on the PR reads as the user when it comments there.
- Once a Lead heard that a commit's checks failed, a rerun that fails again without waking the Thread isn't told.

## Rejected

- **Holding a PR's Events until the user writes again**: the Subscription still looked on while the Thread heard
  nothing, and old news came with an unrelated message.
- **Telling every Thread about the Threads it starts**: its Updates mostly repeated what those Threads show.
- **Subscriptions for the Global chat**: the user reads it in passing, so its Updates mostly repeated what
  Threads and the Review queue show, and marked failed Threads seen. Its Turn ends when Glass quits, so an
  Update it was on had to be delivered again. A Lead is the place for work that carries on without the user.
- **Delivering only what is still true**: a set time or a webhook can't say what holds now.
- **A Turn or a Steer per Event**: a burst of Events becomes a burst of Turns, or cuts into the user's work.
- **Waking everyone when checks pass**: a Turn only to say a PR is green. An agent can ask for it.
- **Webhooks**: need a public address.
- **A mark agents put in their comments**: one forgotten mark and an agent answers itself without end.
- **Ignoring comments posted during any Turn**: drops much of what the user writes.
