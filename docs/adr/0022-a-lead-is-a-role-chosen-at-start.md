# A Lead is a role chosen when the Thread starts

Any Thread can start other Threads, and Glass records who started what, so Glass could have shown
every Thread that started another as a Lead. Instead a Thread is a Lead only when the user or the
Global chat starts it as one. A Lead works differently from the start: its role prompt tells it to
split the work, give each Worker a Brief with Goals, rule on each Worker's work with a Verdict, and
tell the user only about work it would sign off on. That behaviour comes from the prompt a Thread
begins with, so the role can't be added to a Thread that is already going, and a Thread that starts
one helper does not become a Lead.

Every Thread a Lead starts is its Worker, and a Worker is never a Lead. One level keeps it clear
whose Verdict the user is reading.

A Lead gets no powers a Thread lacks. It starts Workers and Agent reviews under the rule every
Thread follows, never work that asks the user less than it does, so a Lead with a Permission mode
can't start an Agent review and leaves that to the user. A Verdict rests on the Goals, not on an
Agent review.

## Considered options

- **Any Thread that started a Thread is a Lead**: nothing to store, but the role would appear on
  Threads that never got the prompt, with Briefs and Verdicts nobody wrote.
- **Turning a Thread into a Lead later**: its earlier Turns ran without the role prompt, and the
  Threads it had already started have no Briefs.
- **Workers that are Leads too**: a tree of Verdicts, where "ready for review" from a Worker's own
  Lead says nothing about the Lead above it.
- **Glass starting an Agent review on every Revision of a Worker's PR**: any Lead could then rely
  on one, at the cost of a review for each Revision, including those the Lead sends back. Most
  work doesn't need one, and some Workers have no PR.
- **Letting a Lead start Agent reviews whatever its Permission mode**: an exception to the rule for
  one role, for something the user can start from the PR workspace.
