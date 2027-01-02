# How Glass works

- [The parts](#the-parts)
- [Threads](#threads)
- [Glass's tools](#glasss-tools)
- [Events and Updates](#events-and-updates)
- [Leads](#leads)
- [Agent reviews and Tours](#agent-reviews-and-tours)

## The parts

![The renderer, the glass command and Outside agents call the backend, which runs agent hosts, agent runners and GitHub access](architecture/overview.svg)

| When                | Backend          | Local Threads             | Sandbox Threads           |
| ------------------- | ---------------- | ------------------------- | ------------------------- |
| The window closes   | Keeps running \* | Keep running              | Keep running              |
| The backend crashes | Main restarts it | Keep running              | Keep running              |
| Glass quits         | Stops            | Keep running              | Keep running              |
| The agent host dies | Keeps running    | Running Turns are cut off | Running Turns are cut off |
| The device restarts | Stops            | Running Turns are cut off | Keep running              |

\* On macOS and Windows. On Linux, and on Windows in development, closing the last window quits Glass.

The Global chat is the exception: its Turn ends when Glass quits.

Most of what Glass remembers is in `glass.db` in the data directory. Saved Docs are Markdown files in its `docs`
folder. Beside the database, `settings.json` holds settings,
`agent-host.json` says where the local agent host listens, and `agent-host.json.db` keeps the events that host has
written and Glass hasn't saved. The host keeps that file locked while it runs, and removes `agent-host.json` before
it stops listening. Glass sends the host's token only while the record is there and the lock is held, so a program that
takes an ended host's port doesn't get it.

Code: [`main/backend.ts`](../apps/desktop/src/main/backend.ts), [`rpc.ts`](../packages/contracts/src/rpc.ts)

## Threads

An agent host drives the Agent harness and writes numbered events to a journal. The backend saves them as the
transcript of record. Local and Sandbox Threads differ only in where the host runs.

![How Glass runs Threads locally and in Sandboxes made by provider plugins](../packages/plugin/agent-host.svg)

The backend saves an event together with its position, then acknowledges it, and only then does the host drop it. After
a lost connection the backend asks for everything after its saved position. The local host's journal is on disk, so
Glass can read it even after that host dies; a Sandbox's is in memory.

![A Turn is sent, delivered and ended; when Glass starts again it reattaches to the local host or ends the Turns it had](architecture/threads.svg)

**Interrupted** means no host had the Turn yet. **Cut off** means one did and was lost. An Update that never reached its
agent is told again. A Sandbox's host is matched by protocol version instead of by bundle, and its provider replaces it
when the version differs.

**An async Question** outlives its Turn and a restart of either side. Answering it closes the Question and queues the
answer in one transaction. While a Turn runs, the answer is also Steered, and it leaves the queue only once the transcript
shows the agent took it in, so it is neither lost nor sent twice.

**A side chat** copies its Thread's session up to the last finished Turn, when its first message is sent. The host
says which running Turn the copy left out, and Glass puts a summary of that Turn in the first message the side chat's
agent takes. The side chat works in its Thread's folder and is removed with it.

**A Context handoff** moves a Thread to another Agent harness. Each harness keeps its own session for the Thread. With
the next message, the host closes the running session, opens the other harness's, and says whether that one is fresh.
Glass stores which harness and model ran each Turn, so it works out from the saved Turns what the harness hasn't seen and
puts that in front of the agent. When a harness lost the session it had, its fresh one gets all the Turns the same way,
also if no other harness ran the Thread. Nothing else about a handoff is stored: until the agent takes a message, the next one
carries the same Turns again.

**Removing a Thread** first saves that it is being removed, which hides it. Glass then stops it on the host, deletes its
files, and deletes its rows. Every step is safe to repeat, so a removal that Glass quit in the middle of runs again at the
next launch. Deleting the files is slow, so Glass saves a new path beside it, `<folder>.removed-…`, renames the folder to it, and deletes
it in the background; whatever paths are still saved at the next launch, it deletes then. The user's own folder is never
deleted, nor is the folder Glass made for a Thread without a repository, unless the Thread is a Lead.

Code: [`turnState.ts`](../apps/server/src/turnState.ts), [`handoff.ts`](../apps/server/src/handoff.ts), [`LocalAgentHost.ts`](../apps/server/src/LocalAgentHost.ts),
[`Sandboxes.ts`](../apps/server/src/Sandboxes.ts), [`protocol.ts`](../apps/server/src/agentHost/protocol.ts),
[`threadRemoval.ts`](../apps/server/src/threadRemoval.ts)

## Glass's tools

The backend defines each tool once and answers every call, whichever path it arrives on.

![Outside agents and the Global chat call the backend's MCP endpoint; Threads call their host's, which relays to the backend](architecture/glass-tools.svg)

![One Glass tool call from the agent harness through the agent host to the backend and back](architecture/tool-call-sequence.svg)

What an agent gets depends on what it is for. Some tools are for Leads only, and some for the Global chat only.

![Harness, tools, skills and instructions for Threads, Agent reviews' Threads and the Global chat](architecture/thread-capabilities.svg)

Code: [`glassTools.ts`](../apps/server/src/mcp/glassTools.ts), [`toolAudience.ts`](../apps/server/src/mcp/toolAudience.ts),
[`GlassToolRelay.ts`](../apps/server/src/mcp/GlassToolRelay.ts),
[`HostGlassTools.ts`](../apps/server/src/agentHost/HostGlassTools.ts)

## Events and Updates

![Sources write Events to one log, and Subscriptions tell Threads and Leads about them in Updates](architecture/events.svg)

| Subject         | Subscribed by                                                                                         | Ends when                                  |
| --------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| A PR            | Glass, for the Thread that opened it when a Lead started that Thread; the agent; or the user's toggle | The PR merges or closes, or Glass gives up |
| A Lead's Thread | Glass, for the Lead that started or messaged it                                                       | The Thread is removed                      |
| A messaged Lead | Glass, for the Lead that messaged it                                                                  | That Lead next finishes or fails           |
| Another Thread  | The agent, when it starts or messages that Thread                                                     | That Thread next finishes or fails         |
| A set time      | The agent, while it carries out a message                                                             | It comes due once, or someone ends it      |

An agent or the user can end any of them early. Glass subscribes a Thread to its PR only once, when it first saves the PR
as that Thread's, so a Subscription someone ended stays off. Glass gives up on a PR after too many Updates in a row without
a word from the user, and the last one says so. A Settled Thread
hears only that a PR it follows merged or closed, and a Settled Lead hears nothing. The Global chat has no Subscriptions: it works only when the user
writes to it.

Code: [`event.ts`](../packages/contracts/src/event.ts), [`updateDelivery.ts`](../apps/server/src/updateDelivery.ts),
[`GitHubSource.ts`](../apps/server/src/GitHubSource.ts), [`GlassSource.ts`](../apps/server/src/GlassSource.ts),
[`ClockSource.ts`](../apps/server/src/ClockSource.ts)

## Leads

![You ask a Lead, which starts Threads; the Threads open PRs that you merge](architecture/leads.svg)

Glass saves one thing beside a Lead and its Threads: what waits for your answer, a Decision or a Plan. It is saved on the
Thread it is about, or on the Lead when it is about none. The rest is read from the Thread and its PRs: whether it works, how it ended, what its checks say, and whether it is Settled.
Work that has to wait is in the Squad's Notes.

- **The Lead asks you a Decision, or the Thread presents a Plan.** It waits in Needs you until you answer, the Lead
  withdraws it, or you or the Lead settle the Thread it is about. A merge that settles the Thread leaves it for the Lead to
  withdraw. You discuss a Plan with that Thread, and the Lead isn't woken until you approve it. Approving it settles that
  Thread.
- **A Thread finishes with an open PR.** Glass tells the Lead once the PR's checks have ended, or after 15 minutes if they
  still run or Glass couldn't read them. The Thread is subscribed to its PR and the Lead isn't, so failed checks go to
  the Thread first. The Lead hears once the Thread has worked on them, or at once when the Thread won't hear of them, such
  as after Glass gave up or you turned its Subscription off. If they still fail, the Lead can send the PR back without
  telling you.
- **The Lead has reviewed a PR.** It tells you in its chat. Glass keeps no record of the review.
- **You answer a Decision or approve a Plan.** The Lead acts on it. Its chat folds that Turn, reply included, under the
  same line as the Updates it had nothing to say about, such as "3 background updates".
- **You merge the PR.** That settles its Thread, unless it has another PR open. The Lead hears of every merge in an
  Update, so it can start what waited for it.
- **A Thread finishes without a PR.** The Lead tells you what came of it, then settles it.

You settle a Lead by hand. One transaction saves the Lead and every Thread it started as Settled and ends their
Subscriptions, and then Glass stops their work, or finishes stopping it when it opens again. The Lead can't start or
message a Thread meanwhile. Its Decisions leave Needs you until you bring it back.

Code: [`leadQuestions.ts`](../apps/server/src/leadQuestions.ts), [`leadQuestion.ts`](../packages/contracts/src/leadQuestion.ts),
[`cutOffTurns.ts`](../apps/server/src/cutOffTurns.ts),
[`leadInstructions.ts`](../apps/server/src/agentHost/leadInstructions.ts)

## Agent reviews and Tours

![A checkout feeds a Tour and an Agent review, whose Follow-ups suggest drafts you can add](architecture/reviews.svg)

The host checks a review as the agent hands it in and says what doesn't fit, so the agent can fix it within its Turn. A
Turn that ends without an accepted review fails it.

Each PR has one Tour job and one Agent review job. A job waits for a slot when the Review queue asks for it and runs at once when
you do. It ends finished, failed or cancelled, or interrupted if Glass quit first, and you can start it again.

Code: [`pullRequestJobs.ts`](../apps/server/src/pullRequestJobs.ts), [`AgentReviews.ts`](../apps/server/src/AgentReviews.ts),
[`Tours.ts`](../apps/server/src/Tours.ts), [`agentRunners.ts`](../apps/server/src/agentRunners.ts),
[`Checkouts.ts`](../apps/server/src/Checkouts.ts)
