# A side chat is a Thread that copies its Thread's session

A side chat lets the user ask a Thread's agent about its work without interrupting it. It is stored as a
Thread with `side_chat_of` set, and its harness session starts as a copy of that Thread's, up to the last
finished Turn. The agent host makes the copy when the first message is sent, so opening a side chat and
closing it unused costs one row.

Being a Thread gives it Turns, Questions, Permission requests and restarts without new code. The price is
that code going over all Threads has to decide about side chats: lists, `list_threads`, settling, Reports,
Subscriptions and PRs leave them out, and only the Thread's own removal deletes the folder they share.

## Considered options

- **Start fresh with a summary of the Thread**: works the same for every harness, but the agent knows only
  what the summary kept.
- **Copy when the tab opens**: the copy would miss Turns that finish before the user writes, and every tab
  opened and closed would leave a session file behind.
- **Keep telling the side chat what the Thread did since the copy**: it can read the Thread's current state
  with `read_thread_transcript` when a question needs it. Only its first message says what the running
  Turn has done so far, because the user often asks about that Turn and the copy leaves it out.

## Consequences

- There is nothing to copy during a Thread's first Turn, so a side chat is unavailable until it ends.
- A Sandbox's agent host serves one Thread, so Threads in a Sandbox have no side chats.
