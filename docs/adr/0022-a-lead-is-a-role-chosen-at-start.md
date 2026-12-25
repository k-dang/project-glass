# A Lead is a role chosen when the Thread starts

Any Thread can start other Threads, and Glass records who started what, so Glass could have shown
every Thread that started another as a Lead. Instead a Thread is a Lead only when the user starts
it as one, from the New Lead dialog in the Threads list; no tool can start one, and it starts
with no first message. A Lead is kept for one area of the user's work: it has a name, a mark and a
Mandate, it files an Issue for each piece of work it takes on, and it keeps Notes. All of that
begins with the Thread, so the role can't be added to a Thread that is already going, and a Thread
that starts one helper does not become a Lead.

The Threads a Lead starts are ordinary Threads, titled by Glass like any other. Glass knows which
Lead started each and which Issue it works on. Since no tool starts a Lead, a Thread a Lead started
is never a Lead.

An area can span several repositories, so a Lead belongs to none by default. The user can start it in
one, which gives it a worktree there like any Thread; otherwise it works in a plain folder of its own
under Glass's data folder, with no branch and no Changes. A Lead in a Sandbox needs a repository, since
a Sandbox provider builds one from it. Either way the Mandate lists the repositories the area covers,
as exact names with what each is for, and the Lead sends each Thread to the one its work belongs in, or
asks the user when the Mandate doesn't settle it. Glass doesn't check a Thread's repository against the
Mandate; a Thread on this device is refused only where the user linked no Local checkout. Each Thread
still works in one repository, so a change across several is an Issue and a Thread for each, with what
they must agree on in a Note. A follow-up to work already handed out goes back to the Thread that did it,
under the same Issue, even after its PR merged: that Thread has the context, and the user sees one Issue
for one piece of work. Glass reads the
PRs of every repository a Thread works in, Followed or not, so their Issues move when those PRs do; the
PR lists still show only Followed repositories.

A Lead says where each Issue stands, and Glass derives nothing: no list of conditions for done, and
no recorded ruling on a Thread's work. The one standing Glass sets is one the Lead decided ahead, described
below. What "done" means is the Lead's judgement, stated in its own
words when it tells the user an Issue needs them. An Issue needs the user only for a decision or an
answer. A PR that is ready to merge is neither, since it may still wait for other people's reviews: its
Issue stays in progress, the Lead says in its reply that the PR is ready, and the user merges it from its
page or on GitHub. The Lead also names the PR on the Issue as ready, with the head commit it checked, so its
side panel can list it as ready for the user without asking anything of them. It doesn't wait for the PR's
checks: the panel says they are running, and shows the PR as ready once they pass, without a Turn. If they fail instead, the panel
says so, and an agent wakes to fix them only if it subscribed to the PR. Only the head counts: a new
commit needs a new check, but a merge to the base branch would withdraw every PR at once. An open PR the
Lead hasn't checked says so, however green it is.

When the Lead names a PR as ready, it also says whether merging it finishes the Issue. If it does, Glass
marks the Issue done when the PR merges at the head the Lead checked, and the Lead gets no Update. Most
merges end their Issue, and waking the Lead for each spent a Turn on marking it done. When work waits on
the merge, the head moved, the Lead never named the PR, or the PR closes, the Lead gets an Update and
decides what that means for the Issue, unless it had already marked the Issue done before the merge. Glass
writes the Issue before it lists the PR as merged, so nothing sees one without the other. Since a merge can
pass in silence, `list_started_work` gives each Thread's PRs. The cost is that a Lead can say a merge finishes the Issue and forget a
follow-up, which the user then has to ask for.

The user names a Lead and describes its area in ordinary conversation. The Lead writes a short
description and its own standing instructions in the Mandate, which it reads every Turn. It puts
instructions for new Threads in Rules and confirms changes in chat. A one-off request stays a task.
Describing the area alone does not assign work.

Only the user and the Lead can write these two Notes. A direct edit in Notes protects the saved
text. Glass records its length so the Lead can add to it and refine its additions without changing
the user's words. The Lead reads protected and editable text separately and writes only the
editable part. Earlier user-written instructions get the same protection. If a change conflicts
with protected instructions, the Lead asks the user to edit them. Each write checks the version
the writer read, so concurrent edits cannot silently overwrite each other.

A Lead can change its Mandate or Rules only during a Turn started by a direct user message.
Glass labels messages from other agents to a Lead, including queued messages, and checks the
calling Turn before accepting a change. Updates and background work cannot authorize a change.

A Lead gets two powers a Thread lacks, both only on Threads it started. The first is answering a
Question that such a Thread asks.
Glass wakes it with the Question in an Update, and it answers with a tool when its Mandate, its
Notes or what the user told it settles the Question, or asks the user in its reply and passes the
answer on. The Question stays in the Inbox and on the Thread too, and whoever answers first wins.
The answer reaches the Thread's agent the way the user's does, and Glass records on the Question
that the Lead answered, so the user sees it. Permission requests stay the user's alone, and Glass
doesn't tell a Lead of them: an agent allowing another agent's tool call would bypass the
Permission mode the user chose. Otherwise a Lead starts Threads under the rule every
Thread follows, never work that asks the user less than it does, and nothing stops it from changing
code itself.

The one exception is pi. A Lead on auto starts and messages pi Threads on bypass, since pi has no
auto and would otherwise ask the user about every command, so the Lead's work would stop until they
answered. Those Threads ask nothing, and what they start can ask nothing either, so a user who wants
to be asked puts the Lead on accept edits or default. Other Threads on auto still start pi on accept
edits.

The second is redirecting work in progress: a Lead can Steer a Thread it started or stop its Turn,
so a change of plan doesn't wait for the wrong work to finish. A Steer follows the same permission
rule as any message between Threads and shows in the Thread as the Lead's. Every message a Lead
sends a Thread it started carries the Lead's name and id. A stop also cancels the Lead's own
messages that the agent hasn't taken in, since they would otherwise run after the Lead's next one,
out of date. Messages from the user or other agents stay queued, and the stop tells the Lead how
many. The stop answers once the Turn has ended, because a Turn being stopped starts no Queued
message when it ends, so a message sent before that would wait.

A Lead also picks up again by itself after losing a Turn. When a Turn ends because Glass or its
agent host went away, such as when the device restarts, Glass wakes the Lead with a new Update once
it is idle. The Update says a Turn was cut off and to check what is already done, and gives
back what the Turn was on: its Events, or the message that started it. It goes
ahead of Queued messages, which were written to follow the lost Turn. A message from the user that
arrives first takes the place of the message that was lost, since the user is there to steer, but
not of lost news. After three wakes in a row that were lost too, Glass stops, and tries again once
another Turn runs. Glass reads all of this from the transcript, so there is no second record to keep
in step, and a restart can't reset the count. Every other Thread waits: its Lead hears that it
failed, or the user decides.

An Update that never reached its agent is different, because nothing can have been done twice. Any
subscriber, not only a Lead, is told its Events again by the next Update. That happens when Glass quit
before handing the Update over, or when the agent was busy with a Turn it had started by itself, such as
for background work reporting back. In the first case Glass sends it again once the Thread is idle. In
the second it waits until the agent has run another Turn, unless there is something new to tell, since
the refusal can arrive before Glass knows what the agent is busy with. When that was a Turn Glass had
already ended as cut off, its real end is the sign that the agent is free. An Update that failed for a reason
the user has to fix, such as a harness that isn't signed in, isn't sent again.

Two things a wake doesn't do. It can't change the Mandate or Rules, which still takes a direct
message from the user (an Update also carries news from outside). And it doesn't repeat Steers sent
into the lost Turn: only the message that started it comes back.

A Lead's Notes are text files Glass stores and serves through its tools, not a folder on this
device, because a Thread in a Sandbox can't see this device's disk.

The Lead chooses which learnings its Notes keep. A Thread offers one at the end of its Report, which
reaches the Lead when the Thread finishes, and doesn't write it to a Note itself. A Thread sees only its
own work, so Notes that every Thread adds to fill up with what the code already says.

Finished writing, such as an investigation's findings, is a Doc instead: a markdown file in one folder
under Glass's data folder, which Glass also serves through its tools. Notes go with their Lead, but a
Doc is for the user to keep, open and delete like any other file, and a later Lead can read what an
earlier one left. The files are the only record. The folder isn't split by Lead, because Leads can be
renamed and can share a name, so saving under a taken name is refused unless the agent says it is
replacing that Doc.

## Considered options

- **A Lead that asks for a merge through its Issue**: the user could merge from the Inbox, at the Revision
  the Lead read. But a PR that waits for other people's reviews sat among the decisions only the user can
  make, and Glass had to withdraw the request whenever the PR changed or closed.
- **Sending a Lead's lost Turn again, as for the Global chat**: the Global chat runs only pi, and Glass
  reads pi's session to tell whether the Turn had reached it (ADR 0020). A Lead can run on any Agent
  harness with part of its work done, and the same message again would have it do that part twice.
- **Moving the Subscriptions' cursors back when an Update is lost**: the Events would come again by
  themselves, but a Subscription that ended with its last Event is gone, and a lost message has no
  cursor.
- **Any Thread that started a Thread is a Lead**: nothing to store, but the role would appear on
  Threads with no Mandate, no Issues and no Notes.
- **Turning a Thread into a Lead later**: its earlier Turns ran without the Mandate, and the Threads
  it had already started belong to no Issue.
- **A Lead for one piece of work that ends when the work does**: where this started. The user would
  explain an area again for every task, and nothing learned would carry over.
- **A Brief with Goals, and a Verdict the Lead records against each Revision**: Glass could show
  what was checked and clear "ready" when the work changed. It made every piece of work fit one
  shape, most of it around PRs, and asked the Lead to keep records in step that its own message
  already states.
- **Notes as a folder on disk, or a git repository per Lead**: simple for Threads on this device,
  out of reach for Threads in a Sandbox.
- **A saved list of repositories on each Lead**: Glass could refuse a Thread outside it, but the user
  would keep the list and the Mandate in step, and the Mandate has to say what each repository is for
  anyway. Worth adding if Leads pick the wrong repository from the Mandate.
- **One Thread across several repositories**: one agent would see the whole change, but a Thread's
  branch, Changes, Report and PR all belong to one repository, and an Issue is done when one PR merges.
- **Asking for a repository the Lead calls home**: the user often can't say which, and it made the other
  repositories look out of bounds.
- **Leaving every Question to the user**: the user would answer what the Lead already knows, such
  as a licence its Notes name, and a Question the user answered in the Lead's Thread would still
  need answering again on the Thread.
- **A Lead's stop that cancels every Queued message**: the user's own message would disappear
  without them knowing.
- **A Lead's stop that leaves its own Queued messages**: the Lead would need another tool to cancel
  them, and forgetting to would run an instruction it meant to withdraw.
- **A Lead that also answers Permission requests**: one agent would grant another what the user's
  Permission mode withholds.
- **A Lead that can't change code**: it would need enforcement Glass doesn't have, for something a
  prompt can ask for later.
