# Glass

A desktop workspace for reviewing GitHub pull requests, responding to feedback on them, and working
with coding agents.

## Language

### Getting around

**Area**:
One of the top-level parts of Glass the user moves between from the rail, such as Reviews or
Threads.
_Avoid_: Section, tab, page

**Command menu**:
The search box opened with ⌘K or Ctrl+K from anywhere in Glass, for running any action the current
view offers, jumping to a PR or Thread by name, and starting a Thread from what was typed.
_Avoid_: Command palette, quick open (a Command is something an Agent harness runs)

**Inbox**:
The Area for what agents outside Glass ask of the user: Outside agent requests, Check-ins, and the
questions, approvals, reviews and actions an Outside agent requests. Those an agent has stopped for
come first. Opening a request leaves it pending until resolved. Glass's own work asks where it runs
instead: see Needs you.

**Needs you**:
What Glass's own work waits on the user for: a Thread's Question, Permission request or Turn that
didn't finish, what a Lead asks, a Plan from one of its Threads, and the Global chat's Question. Each
is answered where it lives, in the Thread, the Lead or the Global chat, and the left rail marks
Threads and the Global chat while one waits.
_Avoid_: Inbox

**Attention queue**:
What agents wait on the user for, in one order: what an agent has stopped for in the Inbox, then
Needs you. ⌘. or Ctrl+. opens the next one where it lives, ready to answer. It starts after the one
in view and comes back round to those skipped. After an answer, a hint at the top of the window names
the next one.
_Avoid_: Next, jump, triage

### Resuming work

**Saved place**:
The last piece of work the user was doing in an Area, with their place in it, kept on this device
for them to continue.

### Reviewing

**PR list**:
Pull requests from Followed repositories, listed in Reviews, from which the user opens a PR
workspace.

**Followed repository**:
A repository the user selects as a source for Glass's PR lists. Glass also reads the PRs of the
repositories Threads work in, but lists only those of Followed repositories.
_Avoid_: Watched repository

**Needs review**:
The PR list of open, non-draft pull requests by other authors that request a review from the user
or one of their teams.

**My PRs**:
The PR list of open pull requests authored by the user, including drafts.

**Reviewing**:
The PR list of open, non-draft pull requests by other authors that the user has worked on in Glass
or on GitHub, for picking them back up.

**Review queue**:
The pull requests the user has added to review next, from any repository, kept on this device in
the order added; Glass can write a Tour or run an Agent review for each. It sits beside the PR
lists but is not one of them.
_Avoid_: Queue alone (messages queue in a Thread, and GitHub has a merge queue), batch, backlog, review
list

**PR workspace**:
One open pull request with its description, changed files, diffs, and comments, pinned to a
Revision.
_Avoid_: PR view, session

**Revision**:
The base and head commit pair a PR workspace is pinned to.
_Avoid_: Version, snapshot, latest

**Last look**:
The newest Revision, other than the one on screen, in which the user viewed a file or submitted a
review. "Since you looked" means what the PR's author changed after it, without what came from the
base branch.
_Avoid_: Last visit, last read, baseline

**Tour**:
An agent-written reading order for one Revision of a PR: why the change exists, then Chapters
ordered from the part that matters most to the glue.
_Avoid_: Code tour, guided review, guide, walkthrough

**Tour overview**:
The card that opens a Tour: why the change exists beside one diagram or Before / after.
_Avoid_: Overview (the PR's Overview tab is a different place)

**Chapter**:
One step of a Tour: a group of changed files that belong together, with what they do and why.
_Avoid_: Section, stop, step

**Before / after**:
A short plain-language outline of how something worked and how it works now, for a whole PR or one
Chapter.
_Avoid_: Show me, summary diagram

**Tour engine**:
The Agent harness, with its model, that writes every Tour, chosen in Settings.
_Avoid_: Default engine, runner (in UI copy), generator, provider

**Agent review**:
An agent-written critique of one Revision of a PR, kept on this device for the user alone and
read in a side panel of the PR workspace. Unlike a GitHub review, it is never published and never
approves or requests changes.
_Avoid_: AI review, code review, critique

**Agent review engine**:
The Agent harness, with its model, that runs every Agent review and answers every Ask, chosen in
Settings apart from the Tour engine.
_Avoid_: Default engine, runner (in UI copy), reviewer

**Hotspot**:
One of the few places in a PR an Agent review ranks for the closest read, with why it matters and
what to check.
_Avoid_: Finding, issue, risk area

**Low-attention file**:
A changed file an Agent review says needs little attention, such as generated code or a version
bump.
_Avoid_: Plumbing, noise, skippable file

**Follow-up**:
A message the user sends about an Agent review and the answer of the agent that wrote it, a later
Turn of the Thread whose first Turn wrote the review.
_Avoid_: Chat

**Suggested draft**:
A comment the agent proposes in a Follow-up on a line of the diff, which becomes a Draft only when
the user adds it.
_Avoid_: Proposed comment, AI comment

**Ask**:
A question the user asks the agent about one line of a PR's diff, answered privately beside it and
never sent to GitHub.
_Avoid_: Question (an agent asks those), comment

**Review prompt**:
The user's own description of how they review, set in Settings and given to every Agent review.
_Avoid_: System prompt, instructions

### Feedback

**Draft**:
An unpublished inline comment on the user's GitHub pending review, visible only to them until their
review is submitted.
_Avoid_: Pending comment, unsent comment

**Flagged draft**:
A Draft that can't be placed in the current diff, because its line is outdated, it is on a whole
file, or its file's diff isn't shown.
_Avoid_: Broken draft, orphaned comment

**Review thread**:
A published GitHub thread of comments on a line, range, or whole file of a PR, which the user can
reply to and resolve.
_Avoid_: Discussion, thread (a Thread is work with an agent), comment chain

**Feedback state**:
Where a piece of the user's feedback stands: draft, sending, confirmed by GitHub, or failed.
_Avoid_: Sync status

### Activity

**Activity**:
One meaningful thing the user did in Glass, such as opening a PR workspace, submitting a review,
or starting a Thread, with when it happened and what it was done to.
_Avoid_: Event, action, audit entry

**Activity log**:
Every Activity the user has done, kept on this device, for the user to look back over and for
agents to search.
_Avoid_: History, audit log, event log, telemetry

### Events

**Event**:
Something that happened which the user didn't do in Glass and which Glass noticed, such as a PR's
checks failing, a Thread another Thread started finishing, or a Schedule coming due.
_Avoid_: Activity (what the user did), notification, trigger

**Source**:
Somewhere Events come from: GitHub, Glass itself for the work Threads start, or the clock that
brings Schedules due.
_Avoid_: Integration, feed, provider (a Sandbox provider makes Sandboxes)

**Subscription**:
A standing instruction that a Thread be told about the Events on one subject, such as a PR or a
Thread it started, with a note in plain words on what to do about them. A Thread's agent makes one
for itself, or asks for one when it starts or messages another Thread, which ends once that Thread
next finishes or fails. Glass makes one for a Lead to each Thread it starts or messages, and one for a Thread a
Lead started, to the PR it opens, and the user can turn one on for a Thread's open PR. One about a
PR ends after a few Updates in a row without a word from the user, and stays off until someone turns
it on again. The Global chat has none.
_Avoid_: Watch, trigger, rule, hook

**Update**:
A Turn Glass starts in a Thread to tell it about the Events its Subscriptions are about. One
also wakes a Lead whose last Turn was lost with Glass or its agent, with what that Turn was on. An
Update that never reached its agent is told again by the next one.
_Avoid_: Notification, wake-up

**Schedule**:
A Subscription to a set time, once or repeating, which a Thread's agent adds for itself with a
note on what to do then.
_Avoid_: Scheduled task (a To-do is not a task), reminder, timer, cron job, wake-up

### Planning

**To-do**:
Something the user means to do, written down in Glass, open until they mark it done. A To-do
mentioned in a Thread's first message is marked done once that Thread's PRs have all merged or
closed and at least one merged, unless the user marked it done first.
_Avoid_: Task, action item

### Threads

**Thread**:
The named, lasting history of the user's work with one agent from Glass, run by one Agent harness
and model at a time and working in one place: a worktree on this device, a Sandbox, a checkout of an
Agent review's Revision, the user's own folder when it isn't a git repository, or, without a repository, a folder of its own on this device. The user starts one, or the Global chat or another
Thread's agent does for them. Any Thread can create and message other Threads through Glass's
tools, but never one that asks the user less than it does, and never itself; one in a Sandbox can
reach only Threads in a Sandbox. A Thread it creates gets its own Permission mode, or the broadest
its Agent harness offers that asks no less. There are two exceptions on auto: any Thread can start
and message Threads in a Sandbox, which never ask, and a Lead can start and message pi Threads that
are on bypass. A Thread is not a Session, which is one stretch of the Global chat.
_Avoid_: Conversation, chat, bot, box

**Context handoff**:
What Glass tells a Thread's agent when the Thread moves to another Agent harness between Turns: the
Turns that harness hasn't seen. The Thread's first message, the newest message and the newest reply
get their room first, then the newest Turns. It comes with the next message, so choosing the harness
starts nothing. An agent whose harness lost its session gets the same history, which is not a Context
handoff and isn't shown as one. The branch, folder and transcript stay; background
tasks stop, and the Permission mode never asks less. A Thread in a Sandbox, a Side chat and an Agent
review's Thread stay on the harness they started with.
_Avoid_: Handoff (alone), transfer, provider switch

**Side chat**:
A second conversation with a Thread's agent, in a tab of that Thread's Side panel, for asking about the
work without interrupting it. It starts from a copy of the Thread's conversation up to its last finished
Turn, on the Agent harness that ran it, is told what a Turn still running has done so far, works in the same folder, and adds nothing to
the Thread's own conversation. It isn't listed among Threads, has no Side chat, Subscriptions
or PRs of its own, and is removed with its Thread. While one waits on the user, its Thread shows as
Waiting. Closing its tab keeps it, unless nothing was sent.
_Avoid_: Fork, subthread, branch, side Thread

**Thread's PR**:
A PR the user's account opened since the Thread began, from any branch the Thread's folder has had
checked out. A Thread can have several, and keeps each once Glass finds it. The open PR of the
branch checked out now also counts while it stays checked out, whoever opened it and when.
_Avoid_: Linked PR, agent PR

**Standing**:
What a Thread is doing now, one of five: Waiting on the user, Working on a Turn, Backgrounded (its
Turn ended, and a subagent still runs or a background task has ended and is about to start a Turn), Idle, or
Settled. A background command that still runs, such as a dev server, leaves a Thread Idle, but keeps it from
being Settled. A Thread also counts as Waiting while a Side chat of its waits, and as Backgrounded while one
works. All but Waiting and Working also say how its last Turn ended and whether that is unseen. A
Lead's Update that finishes without a word to the user leaves nothing unseen, though a reply before it
stays unseen until read. A Lead's started Thread shows a Failed, Cut off or Interrupted ending until its next Turn. The
Threads list folds Working Threads, those still starting, and Backgrounded ones into a Working
section, but not a Backgrounded one with an unseen Failed, Cut off or Interrupted ending; Leads that
aren't Settled stay under Leads with their Squads, and grouped Threads in their Thread group.
_Avoid_: Status, state, activity

**Settled**:
A Thread whose PRs have all merged or closed, at least one merging after the user last wrote to it,
with no Turn or background task running and nothing waiting on the user. The user can settle any
Thread by hand, and a Lead one that it started, which stops its Turn and background tasks, ends its
Subscriptions, dropping any Update still to tell, dismisses its async Questions, and withdraws a
Decision or Plan about it. Approving a Plan settles the Thread that wrote it the same way. A Thread that settles on its
own hears only that a PR it follows merged or closed: each Subscription ends at its next Event,
telling the Thread only that news. Glass lists it apart from the Threads still going, and it stops
being Settled when the user writes to it again or brings it back.
A Lead is Settled only when the user says so. That settles every Thread it started too, and until the
user brings the Lead back, nothing wakes it and it asks the user nothing. Bringing it
back leaves its Threads Settled.
_Avoid_: Archived, done, finished, closed

**Thread group**:
Threads the user sees under one heading in the Threads list. When a Thread's agent starts another
Thread, both join a group named after the starter, and the user can rename the group, ungroup it, or
move Threads in and out. The heading isn't a Thread. Working Threads stay in their group, and the
group moves to Settled once all its Threads are Settled. A Squad's Threads are never
in one.
_Avoid_: Folder, family, stack

**Global chat**:
The one chat the user has with Glass itself, opened over any Area, which works through
Glass's tools rather than in a repository. It works only when the user writes to it: it has no
Subscriptions, and isn't told when work it started finishes. Its model and the work it started stay
with it across Sessions.
_Avoid_: Assistant, copilot, Global conversation

**Session**:
One stretch of the Global chat's transcript, run in one pi session and sharing its id. Start fresh
ends the current Session and begins the next; an ended Session stays readable but can't continue.
_Avoid_: Past chat, Past conversation, history, archived chat

**Started work update**:
An Update carrying the Events of a Thread that a Lead started, or that another Thread started and
asked to hear about: it finished (for the first time, in answer to a message, or in a Turn that
background work started), failed, asks a Question, or, for a Lead, one of its PRs merged or closed,
or, for another Thread, it waits on a Permission request. A Turn that ends with subagents still
running isn't a finish, but one that leaves only commands running is. A Lead hears of a finish once
the checks on that Thread's open PRs have ended, or after 15 minutes. Messaging a Thread counts as
starting work, except when a Thread messages the one that started it.
_Avoid_: Global chat update, notification, event, wake-up

**Lead**:
A Thread the user keeps for one area of their work, such as a product surface or a project that spans
repositories, with a name, a mark and a color of its own. It can start without a repository, and its Threads can
work in any that its Mandate covers. It takes what the user asks for within its Mandate, starts a
Thread for each piece, notes what has to wait, and tells the user only what needs them. A
Thread is a Lead from its start, by the user's choice alone. The user can settle it, which keeps
its chat and its Squad's Notes, and once it is Settled remove it, which deletes them.
When only the user can answer something, the Lead asks it as a Decision in Needs you, about one of its
Threads or about none. The Lead reviews each PR its Threads open and tells the user in its chat. When a Thread is finished
without a PR, the Lead tells the user what came of it and settles it. What it does with an answered
Decision or an approved Plan is folded in its chat. It hears of every merge, so it can
start what waited for it.
_Avoid_: Captain, orchestrator, manager, parent Thread

**Squad**:
A Lead and the Threads it started, which work on the Lead's area together and share its Notes.
_Avoid_: Crew, team (GitHub's teams), group (see Thread group)

**Mandate**:
A Lead's purpose and standing instructions, including which repositories its area covers. The Lead keeps this Note current from what the user
tells it in chat and reads it every Turn. The user can edit it directly. Only the user can revise
text they saved in Notes.
_Avoid_: Scope, role, system prompt, instructions

**Decision**:
What a Lead asks the user, about one of its Threads or about none: one to four questions, each with two to four options or none, which the
user answers by picking one, in their own words, or both. A question marked skippable falls back to its
recommended option. It can come with what to look at: small diagrams, or a Visualization such as a
mockup of the options. The user answers it in Needs you, one question at a time, or under what there
is to look at in the Artifact view, opened from there. The answers go to the Lead.
_Avoid_: Ask (the user asks those), poll, choices

**Plan**:
A Decision on how a Thread proposes to do its work, for when the user must choose how work goes
before it starts. The Lead starts that Thread, which changes no code, saves the whole plan in a Doc, and
presents a short one to the user: what it recommends in one sentence, its questions, each with one
option recommended, and a fold for any choices it settled itself that the user might overrule. The
user opens it from Needs you in the Artifact view, beside the chat of the Thread that wrote it, and
discusses changes there while the Lead sleeps. A revision marks the questions it changed. Approving
it sends the answers to the Lead, which starts a new Thread to build it from the Doc, or hands it to the
Thread that opened the PR it reworks, and settles the Thread that wrote it.
_Avoid_: Proposal, design doc, Brief

**Notes**:
The text files a Squad shares to work together. Its Threads read and write them
through Glass's tools, and the user can read, edit and delete them. Only the user and the Lead write the
Mandate and the Rules, and nobody deletes them. The Lead deletes any other Note once nothing in it
is still needed. Glass gives each Thread the Lead starts the Rules in its first message. The other
Notes hold what they need to keep knowing, such as plans and the learnings the Lead chose to keep.
_Avoid_: Drive, memory, shared workspace, files (the File pane shows a Thread's folder)

**Doc**:
A finished piece of writing from a Squad, such as an investigation's findings
or a Plan's full text, which Glass keeps as a markdown file on this device, outside any repository.
Every Squad can read it. It stays after the Squad is gone, until the user
deletes the file.
_Avoid_: Findings, report, Note

**Agent harness**:
Claude Code, pi or Codex, the harness that runs an agent and decides which models and Efforts it
offers. Each can be turned off per device in Settings.
_Avoid_: Engine, provider

**Effort**:
How hard a Thread's model works on each Turn, from the levels its Agent harness offers.
_Avoid_: Thinking level, reasoning budget

**Local checkout**:
A folder on this device that the user links in Glass for local Threads to work in. From a git
repository, on GitHub or not, each Thread gets a worktree of its own. In a folder without git, every
Thread works directly in the user's files, with no branch or Changes.

**Setup command**:
A shell command the user gives a Local checkout, such as `pnpm install`, which Glass runs in each new
worktree before the Thread's first Turn reaches the agent.
_Avoid_: Setup script, init script, hook

**Sandbox**:
The remote machine a Sandbox provider creates for one Thread.
_Avoid_: Box, computer, devbox, pod

**Sandbox provider**:
A kind of Sandbox the user can start Threads in, added to Glass by a plugin.
_Avoid_: Backend, platform, adapter

**Local skills**:
The skills in the user's skill folders on this device that the Agent harness reads.
_Avoid_: My skills, user skills

**Turn**:
One message to a Thread and its agent's whole response, or work the agent starts on its own
when background work reports back. When the agent takes in a message while it answers background work,
that reply is part of the message's Turn, set apart from the answer to the message.
_Avoid_: Run, execution, exchange

**Agent status**:
A short line about what a Thread's agent has going besides its Turn, such as a background
subagent or command, which the user can stop from that line. It sits at the end of the transcript. Two
or more of those fold into one line that counts and names them, and opens to show each.
_Avoid_: Extension status, widget, banner

**Artifact**:
Something an agent made or found for the user to look at in its own right: a file, a web page, a
Visualization, or a Decision with something to look at. A Thread's changes are not Artifacts.
_Avoid_: Output, deliverable, attachment (the user attaches those)

**Visualization**:
An Artifact a Thread's agent or the Global chat shows inline in its reply: an HTML page, such as a
chart, table, or mockup, kept as it was when shown.
_Avoid_: Render, HTML page, preview

**Highlights**:
A Thread's Artifacts that are files or web pages, listed in a pane beside it: the ones its agent
pinned, each with a note on why, then the documents, pages and pictures the agent wrote in its
folder. Each also shows as a card under the Turn that last made it. A file opens as it is now, not as it was when
pinned.
_Avoid_: Pins (for the whole list), bookmarks, files changed

**Artifact view**:
A large dialog over Glass showing one of a Thread's Artifacts beside that Thread's chat, where the
user can step to the next one or reply. An HTML file, a local page, an image, a video or an expanded
Visualization opens in it, and so does a Decision with something to look at, such as a Plan. A text file opens in a File pane instead, or here when its Thread isn't
the one in view. It doesn't show PRs, public websites, or files that open in their default app.
_Avoid_: Pop-out, lightbox, modal, preview

**Side panel**:
The tabs beside a Thread, each holding one pane: its Changes, Highlights, a File pane, the Browser
pane, a Side chat, a PR, or a Lead's work. Hiding it keeps its tabs. A New tab lists the panes to open,
and the Side chats to open again.
_Avoid_: Right panel, drawer, dock

**File pane**:
A text file from a Thread's folder, such as Markdown or code, shown beside the Thread, opened from a
path the agent named or its Highlight. An HTML file, image or video opens in the Artifact view
instead, and a local Thread's audio, PDF or Office file opens in its default app.
_Avoid_: Artifact, preview, viewer

**Browser pane**:
A web page shown beside a Thread, at an address the user opened. A Thread
has at most one, apart from the page its Artifact view shows. What the user signs in to in one Browser
pane stays signed in for every Thread on this device. A Thread in a Sandbox keeps its own sign-ins,
and `localhost` in its Browser pane is its Sandbox, never this device.
_Avoid_: Preview, webview, browser tab

**Queued message**:
A message sent while a Turn runs, waiting to start the next Turn. Queued messages start in order, each
once the Turn before it succeeds. After a Turn that fails, is stopped or is lost they wait until the
user sends one or a later Turn succeeds, unless the failed Turn ran on an Agent harness the Thread has
since left. The user can Steer one into the running Turn instead. An async Question's answer is Steered
at once, and stays Queued until the agent takes it in.

**Mention**:
A To-do, file or model the user points at from a message to a Thread by typing `@` and picking it. A
mentioned model comes with its Agent harness, so the agent can create a Thread on it.
_Avoid_: Reference, attachment, tag, chip

**Quote**:
What the user cites from a message to a Thread: a passage of an agent's reply, with an optional comment
of their own, or a comment, Review or whole Review thread from a PR.
_Avoid_: Citation, Feedback note, reference

**Command**:
A skill, prompt template, or command the Agent harness runs when a message starts with `/` and its
name.
_Avoid_: Slash command (in UI copy), skill (for the whole list)

**Skill reference**:
A skill named with `$` anywhere in a message, such as `$review`, for the Agent harness to use in the
Turn that message starts.

**Steer**:
A message sent into the running Turn, for the agent to take in before it finishes. The user can
Steer any Thread, and a Lead the Threads it started.
_Avoid_: Interrupt, inject

**Unsent message**:
What the user has written to a Thread, a new Thread or the Global chat and not sent yet,
kept on this device.
_Avoid_: Draft (a Draft is a GitHub comment)

**Stash**:
Messages the user set aside to send later, shared by every Thread and kept only until Glass closes.
Restoring one adds it to what's written in the message box and takes it out of the Stash. A message
box that takes no images leaves out those with images.
_Avoid_: Drafts, saved prompts

**Feedback note**:
An instruction the user leaves on a line or range of a Thread's or Check-in's changes, or on
part of a page in a Browser pane, sent to the agent and never published.
_Avoid_: Draft, review comment

**Permission mode**:
How much the agent in a local Thread may do without asking: default, accept edits, auto, or
bypass. pi has no auto.

**Question**:
An agent asking the user to choose between options or answer in their own words, docked on the message box
of its Thread. When the Thread asking was started by a Lead, the Lead can answer it instead, and
whoever answers first wins. The agent waits for the answer, and the Question expires with its Turn.
An **async Question**, which only Codex asks, is one the agent works on without: it stays open after
its Turn ends, its answer reaches the agent as a message, and the user can dismiss it without telling
the agent.

**Outside agent**:
An agent Glass did not launch that the user has approved to use Glass's MCP tools on this
computer.
_Avoid_: Session, client, login

**Outside agent request**:
An app asking, from the Inbox, for the user to approve it as an Outside agent.
_Avoid_: Consent request, login request

**Check-in**:
An Outside agent asking the user to read the changes in a folder on this computer and approve them
or send Feedback notes back.
_Avoid_: Review, code review, Read request

### Identity

**Connection**:
The GitHub identity Glass acts as, and where its token came from.
_Avoid_: Session, account, login

### Storage

**Storage group**:
One part of the disk space Glass's database takes on this device, shown in Settings:
Threads, Reviews, Activity, To-dos, Glass internals, or SQLite overhead.
_Avoid_: Disk usage, Area

### Improving Glass

**Glass feedback**:
A note that something in Glass is broken, misleading or could be better, kept on this device. The
user gives it with a screenshot and where they were in Glass. A Thread's agent or the Global chat gives
it when Glass's own tools or instructions mislead it or lack something, or to pass on what the user
says about Glass, with the Turn or Session it came from.
_Avoid_: Dogfood report, bug report, Feedback note (that is about an agent's changes)
