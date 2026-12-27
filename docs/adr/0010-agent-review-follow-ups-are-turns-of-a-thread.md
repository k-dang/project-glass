# An Agent review is the first Turn of a Thread, and its Follow-ups are the next ones

**Decision.** Every Agent review runs as the first Turn of a Thread of its own, and each Follow-up is a
later Turn of it. The agent hands in the review, and any Suggested draft, by calling a Glass tool.

**Why.** Following up is a conversation, so the agent should still have what it read. Being a Thread brings
streaming, Steer and Stop. A tool call can be checked and refused, so the agent fixes a bad answer within
its Turn instead of failing the review.

Nothing reaches GitHub until the user adds a Suggested draft as a Draft.

## Accepted costs

- A review in progress ends when Glass quits; it is quick to start again.
- The checkout is dropped after the review and made again at the same path for a Follow-up, since
  harnesses find a session by its folder.
- Follow-ups run only while the review is current, so that a suggested line is one the user is reading.

## Rejected

- **One run per Follow-up**: replays everything as text, forgets what it read, and can't stream.
- **Seeding a new Thread with the finished review**: the agent answers about a review it never wrote.
- **A one-shot review resumed as a Thread**: runner and host must agree on session folder, format and prompt.
- **Reading the review from the last message**: too late for the agent to fix it.
- **Keeping a review running across a relaunch**: more saved state than a quick restart is worth.
- **Keeping every checkout**: most reviews get no Follow-up.
- **A separate Follow-up prompt**: the agent switches roles mid-conversation.
- **A single drafting pass, or a Draft button on each point**: neither lets the user question the review.
