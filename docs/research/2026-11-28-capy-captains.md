# Capy's Captains (2026-11-28)

What is the Captains feature of [Capy](https://capy.ai)? **A Captain is a long-lived agent that is
itself a thread, starts and adopts other threads as its "crew", hears from each crew thread when it
ends a turn or needs something, and keeps a "digest" of what needs the person.** Its plan, rules and
digest are files in a per-Captain Drive, not chat memory. GA since 2026-10-31, on every plan.

Read at 2026-11-28: docs.capy.ai (`/llms.txt`, `/llms-full.txt`, `/captains.md`), capy.ai
(`/llms.txt`, `/llms-full.txt`, `/features/captains.md`, `/pricing.md`, `/llm-info.md`,
`/changelog`, three blog posts); Glass at `2df4a2ee`. Primary sources only.

## What a Captain is

- "A Captain is a long-lived agent that runs other threads for you. Use it for work that outgrows
  one thread, such as a feature with many PRs or a queue of requests." It "starts threads for the
  work, reads their reports, and tells you only what needs you"
  ([Captains](https://docs.capy.ai/captains)).
- "The threads a Captain runs are its crew. Each crew thread is a full thread with its own
  subagents." Advice: "Use one Captain per area or feature" (Captains).
- A Captain is a thread with a role, not a separate kind of object: **Promote to Captain** "turns a
  thread into a Captain", **Demote to thread** turns it back, the API messages it through "the
  thread message endpoint with its thread id", and the changelog calls it "a long-running thread
  that directs other threads as its crew" (Captains;
  [changelog](https://capy.ai/changelog), 2026-09-24).
- When to use one: "Start with a thread. Promote it to a Captain when you keep asking it to start
  other threads, or want one place to see the work across them" ([FAQ](https://docs.capy.ai/faq)).

## How it relates to Capy's other concepts

- **Thread**: "one conversation with one Capy agent about one piece of work, along with its
  machines, subagents, and pull requests" ([Threads](https://docs.capy.ai/threads)).
- **Project**: decides "the repositories, setup, and environment variables a thread's machine gets"
  (Threads). A Captain has one project and "takes crew threads from that project only" (Captains).
- The four ways to split work, from [Background work](https://docs.capy.ai/async-work):

  |             | Starts with                      | Runs on                     | Reports back   |
  | ----------- | -------------------------------- | --------------------------- | -------------- |
  | Side chat   | A full copy of this conversation | This thread's machine       | No             |
  | Fork        | A full copy or a summary         | A fresh machine             | No             |
  | Subagent    | Only the prompt the agent writes | This machine or a fresh one | To its starter |
  | Crew thread | Only the Captain's brief         | Its own machine             | To the Captain |

- **Subagents** stay inside one thread, up to three levels deep, and return a final summary to the
  parent. A plain thread can also create "sibling threads", but "a coordinating agent has to
  explicitly read a thread's state to learn anything"; the docs point to a Captain for "a
  long-lived agent that directs threads for you" ([Subagents](https://docs.capy.ai/subagents)).
- A crew thread "can't be a subagent or a Captain", and "can be in one crew at a time" (Captains).
  So there is no Captain-of-Captains; "Captains can read and message each other" instead.
- **Issues** (Capy's native tracker, GA the same day): "Issues holds the work they pick up"
  (changelog, 2026-10-31); "Work lands as issues with an owner and a status"
  ([feature page](https://capy.ai/features/captains)). The Captain's Overview lists issues under
  **Needs you** and **In progress**
  ([bug backlog guide](https://capy.ai/resources/clear-a-bug-backlog)). docs.capy.ai has API pages
  for Issues but no guide page.
- **Older meaning of the name.** Before the current product, "Captain" was the planning half of a
  two-agent thread: "Captain plans, Build executes"; Captain "never writes production code", and
  Build "spins up an Ubuntu VM, edits files, runs commands"
  ([Captain vs Build](https://capy.ai/blog/captain-vs-build), 2026-02-09). On 2026-04-16 "Build
  mode is deprecated" and Captain "delegates implementation to Build agents" inside one thread,
  with "thread-local" tasks ([April update](https://capy.ai/blog/april-2026-update)). Today's docs
  have no "Build" agent; "tasks" survive only as the old name of subagents ("read-only subagents
  (formerly tasks)", API migration page), and `.capy/BUILD.md` and `.capy/CAPTAIN.md` "are
  deprecated and no longer read" ([Instructions](https://docs.capy.ai/instructions)).

## How a Captain works

- **Does it write code?** Nothing forbids it. It is a full thread with a machine, and a promoted
  thread "keeps its history, pull requests, machine". Whether it delegates is a rule the person
  gives it: the triage example says "Never do the work yourself", and the guide answers "Does the
  Captain write code itself?" with "Tell it not to" (Captains; bug backlog guide).
- **Starting work**: it starts threads on its own initiative ("A Captain acts on its own"). Each
  starts with "Only the Captain's brief" and "gets the project's repositories as they are when the
  thread starts". Existing threads join by drag, **Move to**, a folder's **Add to Captain**, or by
  asking ("Take CAPY-412 and CAPY-415 into your crew") (Captains; Background work).
- **Hearing back**: "The Captain hears from a crew thread each time the thread finishes a turn or
  needs something." It "sees their replies and updates its plan without repeating them to you"
  (Captains). Fixes show the edges: "When a crew thread answers you directly, its Captain now hears
  what happened" (changelog, 2026-10-01), and "A Captain waiting on your answer still hears when a
  crew thread's pull request merges" (2026-11-17).
- **Steering**: not described for Captain-to-crew specifically. The general rule is that an agent's
  message to another thread "arrives there as a steer, and the reply wakes your thread" (Background
  work). Standing rules go in `CREW.md`, which "every crew thread reads on every turn" (Captains).
- **Ending work**: "The Captain removes or archives its threads when their work is done" (Captains).
- **Memory**: "The Captain rereads its plan, rules, and crew state each time it wakes" (FAQ). The
  **Captain Drive** holds `AGENTS.md` (the Captain's own rules; "Crew threads don't read it"),
  `CREW.md`, `NOTES.md` (plan), `DIGEST.md`, `skills/`, and `reports/`, `renders/`, `handoffs/`
  that crew threads leave behind (Captains).
- **Isolation**: each crew thread runs on "Its own machine" (Background work); "Each thread is a
  full agent with its own machine, branch and pull request" and "a hundred threads never share a
  disk" (feature page). A cloud machine is a "Firecracker microVM with its own Linux 6.1 kernel"
  ([Machines](https://docs.capy.ai/machines)). On a paired device, threads "work in git worktrees
  under `~/.capy/worktrees`" ([Dock CLI](https://docs.capy.ai/dock)). Overlap is handled by
  stacking: "the second thread starts from the first one's branch" (bug backlog guide).
- **Where it runs**: "A Captain runs in the cloud by default, and its machine sleeps between
  turns"; it can run on a paired device. The owner sets **Crew runs on** to "the cloud or one
  paired device", or names a machine for one thread (Captains).
- **Models**: "Crew threads use that model unless you or the Captain pick another" (Captains). Any
  model in Capy's picker, on Capy credits or the owner's connected subscriptions and keys
  ([Models & pricing](https://docs.capy.ai/models-and-pricing)).
- **Harness**: the docs name one only for a connected Claude plan, which "runs the Claude models it
  includes on the Claude Agent SDK" (FAQ). What runs other models is not named.
- **Identity**: "A Captain always acts as its owner, whoever messages it. It creates crew threads
  as the owner, with the owner's GitHub access" and connections (Captains).
- **Guardrails**: only rules in plain words ("Ask before starting more than two threads at once",
  "Nothing merges without my word"), plus one fixed product rule for every thread: Capy "never
  merges a pull request unless you ask for that merge in the thread" (Captains; Background work).

## The user-facing surface

- **Create**: **New Captain** "sets its name, face, project, machine, model, and access";
  **Promote to Captain** on a thread or a folder; or ask any thread ("Make a Captain called Mobile
  for the iOS and Android work"). "In your first message, tell the Captain what it's for. It writes
  your answer into its rules and plan" (Captains).
- **Talk to it**: its chat in the web or desktop app; Slack with `captain=<name>` (by name, prefix,
  thread code, or **Alias**), which interrupts unless `!queue` or `!steer` is added (Captains); the
  same directive in a Linear mention (changelog, 2026-11-10); a phone browser (feature page).
- **While work runs**: tabs **Overview**, **Digest**, **Drive**, **Profile**. "Crew threads open
  beside the Captain's chat." The sidebar lists Captains first, each with "the question it's
  waiting on you for or its latest message" (Captains; changelog, 2026-11-15 and 2026-11-17).
- **Digest**: "what needs you, what's new, and what's in progress", rewritten "when the crew's
  state changes". Overview shows "the first five items under **Needs you**"; when a report changes
  the digest, "the Captain pastes its **Needs you** section into the chat". Layout is changed by
  asking, saved as a rule (Captains).
- **Notifications**: "It tags you when a decision or a blocker is yours, and the tag notifies you
  like any mention" (Captains). Desktop and push notifications are the general thread ones
  ([Desktop](https://docs.capy.ai/desktop)).
- **Answering**: reply in the Captain's chat, such as "merge capy#3780" or "hold the migration
  until Monday". "If a crew thread asked you a question itself, answer in that thread" (Captains).
  A Captain's chat also "gathers its crew's open questions in one menu, with Dismiss all"
  (changelog, 2026-11-15).
- **Review and merge**: no Captain-specific review surface. "To see every pull request the crew
  opened, filter the **Pull requests** page by **Captain**" (Captains). Each PR has a Capy page
  with a **Merge** menu; the owning thread "fixes failing CI, answers review feedback, resolves
  conflicts" ([Pull requests](https://docs.capy.ai/pull-requests)). "People still review and merge
  every pull request" (bug backlog guide), or tell the Captain to merge.
- **Sharing**: "Everyone at your organization" or "Only specific people"; "Crew threads have the
  same access as their Captain". Anyone who can see it can message it and manage its crew; only the
  owner renames, sets **Crew runs on**, changes access, demotes or deletes (Captains).
- **Lifecycle**: **Archive** "puts the Captain and its crew to sleep and keeps everything";
  **Delete** "removes the Captain and returns its crew threads to your thread list" (Captains).
- **Integrations**: Slack (above; "A Captain you steer from Slack answers in that Slack thread",
  changelog 2026-11-10, where the docs page still says "The Captain answers in the app, not in
  Slack"); Linear (delegated issues become threads that are then added to a crew, or an automation
  with a Linear trigger and **Runs in** set to the Captain, bug backlog guide); GitHub through each
  crew thread's PR; automations ("Every weekday at 9am, check the open PRs and update the digest").
- **API**: `GET/POST /api/v1/captains`, `GET /captains/{captainId}`, `GET/POST
  /captains/{captainId}/crew`, `DELETE /captains/{captainId}/crew/{threadId}`, `GET
  /captains/{captainId}/digest`; `captainId` on create-thread makes "a crew thread that reports to
  it". Create takes `brief`, `model`, `avatar`, and `authorId`, since "A Captain needs a human
  owner" ([API reference](https://docs.capy.ai/api-reference/overview)).
- **CLI / MCP**: the only CLI documented is `capy dock`, which pairs a machine to host threads; it
  has no Captain commands (Dock CLI). The docs describe Capy as an MCP client only
  ([MCP servers](https://docs.capy.ai/integrations/mcp)); no Capy MCP server is documented.

## Limits, pricing, maturity

- **Plans**: "Captains, subagents and Review" is "Yes" on every plan, Free included
  ([Pricing](https://capy.ai/pricing)). Free "runs agents on your own computers", so a cloud
  Captain needs a plan or balance (capy.ai `/llms.txt`; Machines plan limits).
- **Cost**: no Captain fee. "A cloud Captain uses machine time ... even when the model runs on a
  connected subscription"; so does each cloud crew thread. A Captain or crew on a paired device
  uses none (Captains; bug backlog guide). The Captain Drive counts toward the org storage limit.
- **Concurrency**: no Captain-specific cap. The plan's awake-machine memory is the cap: 128 GB / 8
  Large machines on Lite, 512 GB / 32 on Pro, 1 TB / 64 on Max (Machines). Marketing says
  "hundreds of threads" (feature page).
- **Other limits**: one project per Captain; one crew per thread; Captains and crew threads "can't
  go in folders"; free-with-ads models run in Captains only when messaged from the app (Captains;
  Models & pricing).
- **Timeline** (changelog unless noted):
  - 2026-02-09: Captain/Build two-agent design described (blog).
  - 2026-04-16: Build mode deprecated; Captain orchestrates Build agents in one thread (blog).
  - 2026-09-24 (0.3.0): "Experiments for Memory and Captain", opt-in per user or organization.
  - 2026-10-09 (0.4.6): private Captains; "Asking Capy for a Captain now creates one".
  - 2026-10-16 (0.4.7): "Captains on your devices"; "A Captain can also become a thread again".
  - 2026-10-31 (0.7.0): "Captains and Issues are GA, on for every organization".
  - 2026-11-10 (0.8.0): `captain=` in Linear; Slack-steered Captains answer in Slack.
  - 2026-11-15 / 11-17 (0.9.0, 0.9.1): Captains-first sidebar; API creates and moves crew threads.

## Unstated or ambiguous

- The Captain's tool list is not documented. Its abilities are described only by example prompts.
- What a crew report contains (full reply, summary, or a notice to go read) is not stated, nor
  whether reports queue while the Captain is busy or arrive as steers.
- Whether a Captain is prompted differently from a thread, beyond its Drive files, is not stated.
- The agent harness for models other than a connected Claude plan is not named.
- No limit on crew size or threads started at once is given beyond plan machine memory.
- The Captains page and the 2026-11-10 changelog disagree on whether a Slack-steered Captain
  answers in Slack; the changelog is newer.
- The automation **Runs in** a Captain setting appears on capy.ai's guide and in the changelog
  ("Automations in existing threads"); the docs Automations page describes each run as a new
  thread.
- The changelog's first entry is "Capy Beta", 2026-08-11, "Capy's first release", yet the blog
  describes a Captain/Build product in February and April 2026. Nothing explains the gap, or
  whether today's Captains share anything with the earlier Captain beyond the name.
- Not checked: Capy's GitHub repositories. Neither site links one, and none was searched for.
- Not fetched as Markdown: `capy.ai/changelog.md` and the three blog `.md` URLs return 404. The
  changelog and blog dates were read from the HTML pages; blog text from capy.ai `/llms-full.txt`.

## Captains beside Glass's Global chat

Overlap:

- Both are one lasting chat that starts other agent work and hears back without the user relaying
  it. A Captain "hears from a crew thread each time the thread finishes a turn or needs something";
  the Global chat gets a Started work update when a Thread it started finishes, fails, or waits on
  the user, through a Subscription Glass makes when the work starts (ADR 0020).
- Both keep the started work across restarts of the conversation: a Captain rereads its Drive; the
  Global chat's started work and Subscriptions outlast a Session (GLOSSARY, ADR 0020).
- Both isolate parallel work per Thread: a machine per crew thread, or a worktree on a paired
  device; a worktree per local Thread, or a Sandbox (GLOSSARY).
- Both let the started agent start more: crew threads have subagents; any Thread can create and
  message other Threads through Glass's tools (GLOSSARY, ADR 0015).
- Both can follow a PR: Capy by the thread that owns it; Glass by a Subscription to the PR, which
  the Global chat can make for itself (ADR 0019, ADR 0020).

What Capy does that Glass doesn't:

- Many Captains, each scoped to a project and an area, and able to message each other. Glass has
  one Global chat.
- A Captain is a thread with a machine and a checkout, promoted from and demoted to a thread, and
  can write code. The Global chat "works through Glass's tools rather than in a repository".
- A standing, agent-written **digest** with a **Needs you** list, and a crew membership the user
  edits (add, release, move). Glass lists what waits on the user in the Inbox, written by Glass,
  and has no membership beyond who started what (`list_started_work`).
- Plan and rules as files (`NOTES.md`, `AGENTS.md`, `CREW.md`) that the agent rewrites, with
  `CREW.md` read by every crew thread on every turn. Glass's nearest things are the Subscription's
  note and Skill packs chosen per Thread.
- Adopting Threads it did not start, and archiving them when done.
- Running with nobody there: cloud machines, schedules and event triggers through automations,
  webhooks. Glass reports nothing while it is closed, polls GitHub, and has no schedule Source
  (ADR 0019).
- Reach from Slack, Linear, a phone, and a public API; team sharing and owner identity. Glass is
  single-user and on one device; Outside agents reach it over MCP.
- A native issue tracker tied to the Captain's Overview. Glass has To-dos.

What Glass does that Capy's docs don't describe:

- A delivery contract: each Event is recorded once in a log, a Subscription keeps a cursor, an
  Update waits until the subscriber is idle and carries every new Event, and is told once across a
  restart (ADR 0019). Capy's docs don't say how reports are delivered or deduplicated.
- A stop for agents waking each other: giving up after three Updates in a row per Subscription
  (ADR 0020). Capy's answer is a rule in words ("Don't message other Captains unless I ask").
- A permission boundary on who may start what: a Thread never creates one "that asks the user less
  than it does", and one in a Sandbox reaches only Sandbox Threads (GLOSSARY, ADR 0015). A Captain
  "always acts as its owner", and its limits are rules it is asked to follow.
- A choice of Agent harness per Thread (Claude Code or pi) run by Glass's agent host on the user's
  own logins. Capy names its harness only for connected Claude plans.
- PR review for the reader: PR workspace, Tours, Agent reviews that are never published. Capy's
  review agent posts findings to GitHub.
