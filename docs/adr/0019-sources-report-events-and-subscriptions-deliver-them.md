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
Event is told once, also across a restart, with two exceptions. A Lead whose Update was lost with
Glass or its agent host is told the Events again by the Update that wakes it (ADR 0022). Any
subscriber is told them again when Glass quit or its agent was busy before the Update reached it:
the agent never saw them, so nothing is done twice. An Update that failed for a reason the user has
to fix, such as a harness that isn't signed in, isn't sent again. Glass waits until the subscriber
is idle and sends one Update with the new Events of the kinds the Subscription asked for, oldest
first; the cursor moves past the other kinds untold. Glass doesn't decide whether an Event still
holds: a merge conflict that came and cleared while the subscriber was busy arrives as both Events,
and the agent judges what is left to do.

A Source only reports Events with a schema and checks what a Subscription may be about. Delivery,
who may subscribe, giving up after three Updates in a row, and running three at once know nothing
about where Events come from, except that a Schedule's Updates never give up (ADR 0021). GitHub
reports Events only for PRs a Subscription covers, by comparing each read of the PR mirror with the
one before; the first read for a Subscription reports what already stands. A subscriber to a PR
Glass already reads hears what stands in the reply to its subscribing instead, since that read
reported it before the Subscription began. The mirror is already polled, and a desktop app has no
public address for webhooks.

Review feedback counts from people with write access and from bots. A bot has no write access of its
own, but someone who does installed it. Glass leaves out everyone else, since anyone can comment on a
public PR and an Update would put their words before an agent.

Failing checks are told again when another one fails on the same head, since a slow job often fails
after a quick one has been told, and when one fails again after a rerun.

The user's own comments on a subscribed PR are Events too: a comment on the PR, one in a Review
thread, or a review's summary. Agents post through the same GitHub account, so GitHub can't say who
wrote one. The GitHub Source decides by time. A comment is the user's when it was posted after a
Subscription to the PR began and while none of the PR's agents had a Turn running. Those are its
subscribers and each Thread whose PR it is. The Source compares GitHub's time of posting with the saved
Turns, so a comment it first reads after the Turn ended, or after a restart, gets the same answer. A
Turn counts for 10 seconds past its end, in case GitHub's clock runs ahead of the device's. Leaving
every subscriber's comments out, rather than only a subscriber's own, keeps two agents on one PR from
waking each other. An agent that isn't on the PR, such as a Lead commenting on its Thread's PR, reads
as the user.

A user's comment counts as the user having written to the subscriber, so it lets a Subscription that
gave up try again. Delivery knows this from the kind of Event, as it knows which kinds end a
Subscription.

A Thread follows its own PR when the user turns on the toggle on the PR in the Thread's details,
when they ask its agent to look after it, or when the agent finds that the work it was asked to do
still waits on the PR's checks or review feedback. Glass doesn't subscribe a Thread to every PR it
opens, since many need nothing more from it and each Update costs a Turn. The toggle subscribes the
Thread without its agent, as Claude Code's Auto mode can refuse the tool call. If Glass already
reads the PR, no reply can carry what stands, so the cursor starts before the logged Events that
last told it, and the first Update can also tell what happened since. Glass logs first what stands
but isn't in the log. Otherwise the first read reports it.

Glass finds a Thread's PRs from the branches its folder has had checked out. Git's reflog for the
folder's `HEAD` names those branches, so Glass finds every PR of a Turn that opened several, without
reading the agent's commands and their output for them. It misses a PR from a branch the folder never
had checked out, such as one from a subagent's own worktree.

When the work goes on once checks pass, the agent includes ChecksPassed in the kinds it
asks for. Glass tells it which head passed. A new head or a change back to passing can be news
again. The Subscription follows the PR until it ends, so the agent can fix failures across pushes
and end the Subscription when the requested work is done.

## Considered options

- **Deliver what is still true, decided from the PR's state**: no stale Updates, but every Source
  must say what holds now, which a set time or a webhook can't, and telling each state once needs
  its own bookkeeping per reason.
- **Each Event as its own Turn or a Steer**: a burst of Events becomes a burst of Turns, and a Steer
  cuts into the user's work.
- **No log, one derived stream per reaction**: what Glass had. Each reaction reinvents delivery,
  and "why did this Thread wake?" has no answer.
- **Waking every subscriber when checks pass**: what Glass had. A Thread woke only to say its PR was green, and its
  finish then woke its Lead a second time for the same PR. Glass already shows a PR's checks, and a
  Lead's ready mark waits for them (ADR 0022).
- **Webhooks**: need a public address or a relay the user doesn't run.
- **A mark agents put in what they post**: would tell every agent's comments apart, also during a
  Turn, but one forgotten mark makes an agent answer itself without end.
- **Leaving out comments posted during any Turn in Glass**: would cover agents that aren't on the PR,
  but with several Threads at work it would drop much of what the user writes.

## Consequences

- An Update can tell the agent about something already undone, at the cost of a short Turn.
- A Subscription that gave up keeps its Events, and the next message its subscriber gets, or the
  user's next comment on the PR, lets them through.
- A comment the user posts while one of the PR's agents works is never an Event. A Thread's
  instructions have it read the PR for new ones before it ends its Turn.
- A bot that answers the agent's reply in a Review thread wakes it again, as do checks that fail one
  after another. Each counts towards the three Updates in a row.
- A comment an agent outside Glass posts through the user's account reads as the user's.
- Something that happens and is undone between two reads of the mirror is never an Event.
- Glass reports nothing after it quits, and the first read once it opens again reports what changed.
- A new Source, such as a folder, adds Events and a subject; delivery stays as it is unless the
  subject needs otherwise, as a Schedule does (ADR 0021).
