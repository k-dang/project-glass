# A Lead is a role chosen when the Thread starts

Any Thread can start other Threads, and Glass records who started what, so Glass could have shown
every Thread that started another as a Lead. Instead a Thread is a Lead only when the user starts
it as one, from the New Lead dialog in the Threads list; no tool can start one, and it starts with no first message. A Lead is kept for one area of the user's work: it has a name, a mark
and a Mandate, it files an Issue for each piece of work it takes on, and it keeps Notes. All of
that begins with the Thread, so the role can't be added to a Thread that is already going, and a
Thread that starts one helper does not become a Lead.

The Threads a Lead starts are ordinary Threads with no name of their own. Glass knows which Lead
started each and which Issue it works on. Since no tool starts a Lead, a Thread a Lead started is
never a Lead.

A Lead says where each Issue stands, and Glass derives nothing: no list of conditions for done, and
no recorded ruling on a Thread's work. What "done" means is the Lead's judgement, stated in its own
words when it tells the user an Issue needs them.

A Lead gets no powers a Thread lacks. It starts Threads and Agent reviews under the rule every
Thread follows, never work that asks the user less than it does, and nothing stops it from changing
code itself.

A Lead's Notes are text files Glass stores and serves through its tools, not a folder on this
device, because a Thread in a Sandbox can't see this device's disk.

## Considered options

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
- **A Lead that can't change code**: it would need enforcement Glass doesn't have, for something a
  prompt can ask for later.
