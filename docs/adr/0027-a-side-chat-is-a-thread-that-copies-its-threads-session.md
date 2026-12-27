# A side chat is a Thread that copies its Thread's session

**Decision.** A side chat is stored as a Thread pointing at the one it sits beside. Its harness session starts as a copy
of that Thread's, up to the last finished Turn, made when the first message is sent.

**Why.** Being a Thread gives it Turns, Questions, Permission requests and restarts without new code. Copying the session
means the agent knows what the Thread knows.

## Accepted costs

- Code that goes over all Threads has to decide about side chats.
- None during a Thread's first Turn, when there is nothing to copy.
- None in a Sandbox, whose agent host serves one Thread.

## Rejected

- **Starting from a summary**: the agent knows only what the summary kept.
- **Copying when the tab opens**: misses Turns that finish before the user writes, and leaves files behind.
- **Telling the side chat everything the Thread does next**: it can read the transcript when a question needs it.
