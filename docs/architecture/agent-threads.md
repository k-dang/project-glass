# How Threads run

Every Thread runs in an agent host. The host is a small Node server built from Glass's own code. It drives Claude Code,
pi or Codex, keeps a journal of numbered events, and serves Effect RPC over WebSocket. The backend keeps the transcript of record.

## Where the host runs

![How Glass runs Threads locally and in Sandboxes made by provider plugins](../../packages/plugin/agent-host.svg)

The host ships as one self-contained bundle. For local Threads, the backend spawns the bundle detached
and records its port, token and fingerprint in `agent-host.json` in the data directory. On the next launch,
Glass reattaches to a host with the same fingerprint (ADR 0016). For a Sandbox Thread, the
provider's `create` makes the Sandbox. Glass then hands its `startHost` the bundle's path and an environment
carrying port 7310 and `GLASS_HOST_TOKEN`, and the provider copies the bundle into the Sandbox and starts it (ADR 0011). From then on, local and Sandbox Threads differ only in where their
host runs (ADR 0007).

The backend and the host each take the `GLASS_` variables they start with out of their environment before
they run, so nothing either one starts, an agent included, inherits their tokens.

The host closes a Thread's harness session once it has gone 10 minutes with no Turn and no background
work (`releaseIdleAfter`), and opens it again for the Thread's next message.

## When a host is gone or outdated

A local host rereads its record every `RECORD_CHECK_INTERVAL` and stops if the record is gone or
names another host while no backend follows its journal. At launch, a host that refuses the
connection is gone; one slow to answer is busy with its Turns, not dead. The host writes its logs
to the backend log file itself, because a pipe through the backend would break once the backend
quits.

The local host keeps unacknowledged events in `agent-host.json.db` beside its record. If the
host dies, Glass reads that outbox before cutting off unfinished Turns. Only events newer than
each Thread's saved position for that host are applied. The transcript stays in `glass.db`.

A host, local or in a Sandbox, has a budget of 64 Mi characters of events Glass hasn't acknowledged
(`JournalBudget`). When an event takes the journal past it, the host stops that event's Turn as
failed. The budget is not a cap: the host keeps that event and the Turn's ending too.

When a Sandbox's host speaks another protocol, Glass saves that a replacement is under way before
it ends the old host, so one that fails part-way is tried again, even after a relaunch. Calls to a
provider stay bounded: Glass stops retrying a Sandbox it can't reach until the user or a relaunch
starts over (ADR 0012).

## How agents reach Glass's tools

![Outside agents and the Global chat call the backend's MCP endpoint; Threads call their host's MCP endpoint, which relays to the backend](glass-tools.svg)

The backend defines Glass's tools once. It answers them on two paths:

- **Directly**: the backend's own MCP endpoint serves the Global chat, with a credential of its own,
  and Outside agents, with an OAuth token.
- **Through the host**: every Thread calls the MCP endpoint its host serves on loopback, except an
  Agent review's. The host defines no tools of its own there. It forwards each call over the
  WebSocket connection Glass already holds to it, so a Sandbox opens no new way into this device
  (ADR 0015). It lists the tools only a Lead can use to Leads alone.

## One relayed call

![Sequence of one Glass tool call from the agent harness through the agent host to the backend and back](tool-call-sequence.svg)

The backend never takes the host's word for which Thread is calling. A call on a Sandbox host's
connection may act only as that Sandbox's Thread. A call on the local host's connection must name a
local Thread that isn't running an Agent review.

## What each kind of agent gets

![Harness, tools, skills and instructions for Threads, Agent reviews' Threads and the Global chat](thread-capabilities.svg)

`StartThread` names the harness, folder and skills, and an Agent review's brief when the Thread runs
one; `StartGlobalChat` starts the Global chat. The host writes Local skills
into a folder beside the Thread's folder. Claude Code loads them as plugins, pi loads them with
`--skill`, and Codex takes their folders as extra skill roots. Tools that need nothing from the backend,
`submit_review`, `suggest_draft` and `glass_ask_user`, are defined in the host and answered there.

## Agent reviews' Threads

An Agent review runs as the first Turn of its Thread (ADR 0010). The agent hands the review
in with `submit_review`, which the host checks against the review's schema; the backend reads the
call it accepted from the saved Turn once the Turn ends. Until the review is saved, the review in
progress owns the Thread and removes it if it ends unsaved; at launch, the backend removes every
Agent review's Thread and checkout no saved review keeps. The Thread's checkout of the Revision is
dropped when that Turn ends, and the Thread's review hosting checks the Revision out again at the
same path before its next Turn starts, since both harnesses find a session by its folder.

## Side chats

A side chat is a Thread row whose `side_chat_of` names the Thread it sits beside, so it reuses Turns,
transcripts, Questions and restarts as they are (ADR 0027). Opening one only adds the row. Its first message sends
`StartThread` with `sideChatOf`, and the host starts the harness from a copy of that Thread's session,
cut before the Turn the Thread is running:

- **Claude Code** resumes the Thread's session with `forkSession`, up to the last message before that Turn.
- **Codex** calls `thread/fork` with the last finished Turn.
- **pi** starts with `--fork` on a copy of the session file, trimmed while a Turn runs.

A copied Claude Code or Codex session keeps the instructions it was recorded with. So the host tells
those agents that they are in a side chat in the conversation itself, and pi in its system prompt.

When the first message is sent during the Thread's Turn, the copy lacks that Turn. The prompt then carries
a `<glass_running_turn>` block with its message and what the agent has said and done so far, cut to the
newest 20 steps (`runningTurnBlock` in `prompt.ts`).

"Ask in side chat" on text selected in a reply opens the side chat, or the unused one already open, and
adds the text to its unsent message as a quote. The quote names the Thread, so its chip leads back there.

## Removing a Thread

Removing a Thread first waits for messages already being delivered to its host, so none can start a
Turn later. It then saves `removing` on its row before anything is torn down, and the Thread leaves
the list. Glass then stops its Turn on the host, deletes its worktree, plain folder (never the user's
own), Sandbox or review checkout, and deletes its transcript, its row and its other rows in one
transaction. Each step can run again, so the saved flag is the whole
state: a removal that fails is listed under "Couldn't remove" until you retry it, and one Glass
quit in the middle of runs again at the next launch, once the local agent host is reattached. A
Thread is never listed again half removed.

A Thread's side chats are removed before it. Removing a side chat stops it on the host and deletes its
rows, but never touches the folder, which is its Thread's.
