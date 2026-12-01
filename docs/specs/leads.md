# Leads

What Leads are and the rules Glass applies to them, as built. The words come from the
[glossary](../../GLOSSARY.md): Lead, Mandate, Issue, Notes, Settled. Why a Lead is a role the user
chooses when the Thread starts is in [ADR 0022](../adr/0022-a-lead-is-a-role-chosen-at-start.md).
Capy's Captains were the reference for the shape; what was read about them is in the
[research note](../research/2026-11-28-capy-captains.md). The words here are Glass's own.

Built in #523 (freeing the word `lead` in code), #531 (Leads), #539 (Issues), #540 (Notes) and #547
(the Inbox).

## Problem

When the user hands Glass a larger piece of work, they end up running it themselves: they start
several Threads, keep in their head which one does what, read each result, send some back, and only
then review. Any Thread could already start other Threads and hear when they finish, fail or wait on
the user, but nothing showed that structure or carried it for them:

- The Threads list was flat, with no way to see which Threads belong to one piece of work.
- Nothing lasted between pieces of work, so the user explained an area again each time.
- Work spread over several Threads had no record of its own saying it waits on the user or is done.
- Every finished Turn reached the Inbox, whether or not anything needed the user.
- Threads on the same work had no shared place to leave what they learned.

## What a Lead is

A Lead is a Thread the user keeps for one area of their work, such as a repository or a product
surface. It has a name, a mark and a Mandate. The user messages it with what they want. It files an
Issue for each piece of work, starts Threads to do it, follows them, and tells the user only what
needs them. It keeps Notes that it and its Threads share.

A Lead is an ordinary Thread in every other way. It runs with any Agent harness, in any place a
Thread can, and it gets no powers a Thread lacks: it starts Threads under the rule every Thread
follows, never starting one that asks the user less than it does, and it can change code itself.

## Starting a Lead

The user starts a Lead from **New Lead**: the button beside the Leads heading in the Threads list, or
the Command menu. The dialog asks for:

- a **mark**: one of eight icons, each with its own colour. The dialog offers one no other Lead has,
  and the user can pick another;
- a **name**;
- a **Mandate**: what the Lead covers and what it leaves to the user, with a few examples to start
  from;
- **where it works**: the place, repository, base branch, Agent harness, model and Permission mode,
  as for any Thread. The dialog says that the Threads it starts ask the user no less than it does,
  because the Lead's Permission mode bounds everything it starts.

The Lead starts with no first message, so its Thread opens empty and the user messages it when they
have work.

Only this dialog starts a Lead. No Glass tool can, so the Global chat, a Thread and an Outside agent
can't, and nothing turns an existing Thread into a Lead or a Lead back into an ordinary Thread.

## What Glass tells a Lead

A Lead gets a role prompt on top of what any Thread gets, added by the agent host the way the
Global chat's role is. It tells the Lead to:

- work within its Mandate, and say so when the user asks for something outside it;
- create Threads for the work, each with a self-contained task, and make only small fixes itself;
- read what a Thread did, from its transcript or its PR, before telling the user it is ready, and
  send back what falls short;
- tell the user only what needs them, and never answer a Thread's Question for them;
- file an Issue for each piece of work, name it for each Thread, and keep where it stands true;
- link the Issues and Threads it mentions;
- keep what it learns in Notes, ask each Thread to leave its report in a Note, and tell the user
  whenever it changes a rule.

Glass gives the Lead its name and Mandate at the start of every Turn, so an edited Mandate applies
from the next Turn without restarting anything.

A Subscription gives up after three Updates in a row with nobody there, until the user next writes.
So a Lead that sends one Thread back three times while the user is away stops hearing from it. The
limit stays; the role prompt tells the Lead to raise a Thread that still falls short after two
rounds with the user instead.

## A Lead's Threads

Glass records which Thread started each Thread. A Thread a Lead started belongs to that Lead; there
is no second record of it.

- **Every Thread a Lead starts is for one of its Issues.** A Lead must name the Issue when it
  creates a Thread, and Glass refuses the call without one. Anyone else naming an Issue is refused.
- A Thread that a Lead's Thread starts is an ordinary Thread with no Lead. Since no tool starts a
  Lead, a Thread a Lead started is never a Lead.
- A Thread started through Glass's tools gets no Skill packs and has Local skills off, so it knows
  only what its first message tells it.
- Its first message carries the Lead's Rules and how to read the Lead's Notes. The transcript labels
  that message "From" the Lead.
- Its title names its Lead and its Issue, such as "Greeter · Issue 5: Explain the greeting in the
  README", and links to the Lead.
- The Lead hears that one of its Threads finished, failed or waits on the user through Started work
  updates, as any starter does. A Question or Permission request from the Thread reaches the user
  directly.

## Issues

An Issue is a piece of work a Lead has taken on. It belongs to one Lead and has:

- a **number** within that Lead;
- a **title** of one line, up to 200 characters;
- a **description** in plain words, up to 4,000 characters;
- **where it stands**: in progress; needs the user, with one line up to 200 characters saying what
  for, such as "merge #8357"; or done;
- when it last changed.

A Lead has three tools for Issues:

- `file_issue` files one, in progress;
- `change_issue` changes its title or description, leaving where it stands as it is;
- `say_where_issue_stands` moves it between in progress, needs you and done.

Only the Lead an Issue belongs to can change it. Any Thread and the Global chat see the tools, and
Glass refuses them, saying why, unless the caller is a Lead. There is no tool to list Issues: each
tool answers with the Issue it touched, and the Lead keeps track in its own transcript and Notes.

The user reads Issues and doesn't edit them; to change one, they message the Lead.

Glass sets nothing on an Issue by itself. A PR merging or a Thread finishing reaches the Lead as an
Update, and the Lead decides what it means for the Issue. What "done" means is the Lead's judgement.

When the Lead last changed an Issue orders the lists, and drops a done Issue from the Overview seven
days later. Rewording a done Issue counts as a change.

A Lead's messages link `[Issue 3](glass://issue/3)`, which opens the Issues tab at that Issue, and
`[name](glass://thread/<id>)`, which opens that Thread.

An Issue is Glass's own record: not a GitHub issue and not a To-do, and Glass links it to neither.

## Notes

A Lead's Notes are named text files Glass stores for it, not a folder on this device, because a
Thread in a Sandbox can't see this device's disk. Two Notes are always there:

- **Mandate**: the user's statement of what the Lead covers. Only the user changes it, and it can't
  be empty.
- **Rules**: the standing rules for the Threads the Lead starts. It starts empty.

The rest are whatever the Lead and its Threads write, such as what the Lead knows about its area and
the reports its Threads leave.

The Lead and the Threads it started use three tools: `list_notes`, `read_note` and `write_note`.

- The tools are for Threads only, on this device or in a Sandbox. The Global chat and Outside agents
  don't get them.
- Glass works out whose Notes from the caller, so no tool takes a Lead. A Lead reaches its own, a
  Thread a Lead started reaches that Lead's, and any other Thread is refused.
- A write replaces the whole Note, and the last write wins. Glass keeps no history beyond who last
  changed a Note and when.
- A Note is plain text of up to 20,000 characters, its name is 1 to 100 characters with no space at
  either end, and a Lead keeps up to 50 Notes. A write past a limit is refused with a message saying
  which.

The Rules reach a Thread once, in its first message, read when the Lead starts it. A rule changed
later reaches only Threads started after the change, unless a running Thread reads the Notes again.

The user reads and edits every Note, the Mandate included, in the Lead's Notes tab. That tab is the
only place to edit the Mandate.

## In the Threads list

A **Leads** group sits at the top of the Threads list, with the New Lead button beside its heading,
even before there are any Leads. Each Lead is a one-line row with:

- its mark and name;
- the marker any Thread row shows: waiting on the user, working, or a Turn that ended since the user
  last looked;
- a count of what needs the user: its Issues that need them, plus its Threads waiting on a Question
  or Permission request, the Lead's own included.

The Threads a Lead started nest under it as one-line rows, each with an icon for where it stands
(waiting on the user, working, PR open, merged, or finished), its name, and how long ago it was
created. Where a Thread stands comes from what Glass already knows; nothing new is stored for it. A
Lead's Threads fold away, and which Leads are folded is kept for the session.

Ordinary Threads keep their usual rows in their usual groups beside the compact Leads group.

A Lead's Settled Threads leave its list for the Settled group, where each row shows the Lead's mark
and name. Brought back, a Thread nests under its Lead again.

## A Lead's Thread

A Lead's Thread shows its transcript and message box as any Thread does. Its title shows the mark,
which the user clicks to change, the name, and the Mandate cut to one line. The mark makes a "Lead"
badge unnecessary.

Beside the transcript is the Lead pane, headed "Lead", with the button to retire the Lead and three
tabs.

**Overview** shows four groups, leaving out the empty ones:

- **Needs you**: the Issues that need the user, each saying what for, and the Questions and
  Permission requests of the Lead's Threads, answerable in place;
- **In progress**: each Issue in progress with the Threads working on it;
- **Pull requests**: the open PRs of the Lead's Threads, with their checks, title and number, each
  opening the PR workspace;
- **Done**: the Issues done in the past seven days.

A Lead with no Issues and no Threads says to message it with what the user wants done.

**Issues** lists every Issue of the Lead, newest change first, each with where it stands, its
description and its Threads. A done Issue stays here after it leaves the Overview.

**Notes** lists the Lead's Notes, the Mandate and the Rules first, with their count on the tab. Each
shows who last changed it and when, and opens to its text, which the user can edit.

Which tab is open is kept for the session.

## The Inbox

The Inbox has a group, **Your Leads need you**, right after Stopped on you. It lists every Issue a
Lead says needs the user, across all Leads, with the Lead's mark, the Issue's title and what it
needs, longest waiting first. Clicking a row selects it and shows the Issue's description and its
Threads. A button, "Open <Lead> at this Issue", then opens the Lead with that Issue shown in its
Issues tab. The two steps are kept on purpose, so the Issue can be read without leaving the Inbox.

An Issue leaves the group as soon as its Lead says it is in progress or done.

Threads that finished leaves out:

- every finished or failed Turn of a Thread a Lead started: its Lead hears about it instead. Its
  Question or Permission request is still listed under Stopped on you;
- a Lead's own Turn that ended normally: what a Lead wants from the user reaches the Inbox as an
  Issue that needs them. A Lead's failed Turn, and its own Question, are listed as any Thread's are.

A Lead's "ready for review" is just what its Issue needs, in its own group; it is never Needs review,
which is GitHub asking the user.

A Thread whose Lead was retired counts as an ordinary Thread again.

The Global chat's `list_inbox` tool lists the same groups, in the same order.

## Settled

A Lead is never Settled. A Thread a Lead started is Settled by the usual rule, once its PR merged
after the user last wrote to it with no Turn running or waiting on the user. A Thread a Lead started
that has no PR is Settled once its Issue is done, on the same terms.

Glass sees PRs only in Followed repositories, so a Lead's Thread with an open PR in a repository the
user doesn't follow counts as having no PR, and is Settled once its Issue is done. This is accepted;
bringing the Thread back undoes it.

## Retiring a Lead

Retiring a Lead removes it as removing any Thread does: its transcript, its checkout or Sandbox, its
Subscriptions, and with them its Issues and its Notes. The Threads it started stay as they are and
move to their ordinary groups in the Threads list.

## Known limits and what hasn't been tried

- Nothing has run with a real model. Leads were checked by hand in an isolated Glass on the fake
  backend, whose model is scripted, and by server and desktop tests.
- No harness recording covers a Lead: not its role prompt, its Mandate, or the Rules in a started
  Thread's first message. Server tests check that the Mandate and the Rules reach the Turn, against
  the scripted agent host.
- The Rules reach a Thread only in its first message. If that proves too weak, the alternative is to
  give the Rules at the start of every Turn, as the Lead gets its Mandate.
- With no recorded check, "needs you" is only as good as the Lead's judgement. If that proves too
  loose, the place to tighten it is the role prompt.
- A Lead kept for months has a long transcript. How its Agent harness copes, and whether a Lead
  should lean on its Notes to start a fresh transcript, will show in use.
- Threads started before Issues existed have no Issue; they show only nested under their Lead and,
  with an open PR, under Pull requests.

## Out of scope

- Conditions for done, and any record of what a Lead checked beyond its own messages.
- Glass deciding where an Issue stands, such as marking it done when a PR merges.
- Linking an Issue to a GitHub issue, a Linear issue or a To-do.
- The user filing or editing an Issue directly.
- A Lead answering a Question for the user.
- Glass starting Agent reviews on its own, and any change to who may start one.
- A Lead that can't change code.
- Leads under Leads, and showing Threads that a Lead's Thread started as part of the Lead's work.
- Starting a Lead from the Global chat, a Thread or an Outside agent.
- Turning an existing Thread into a Lead, or a Lead back into an ordinary Thread.
- Notes that aren't text, a history of a Note's versions, and merging two writes to one Note.
- Notes shared between Leads, or with the Global chat and ordinary Threads.
- Illustrated marks.
