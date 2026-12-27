# Agents reach Glass's tools over MCP, and the backend answers every call

**Decision.** The backend defines Glass's tools once and answers every call. The Global chat and Outside
agents call its MCP endpoint directly, each with a credential of its own. A Thread calls an endpoint its
agent host serves, which relays the call over the connection Glass already holds.

**Why.** The tools act on state the backend owns (ADR 0001). Relaying gives a Sandbox no new way into this
device.

## Rules

- **The connection says who is calling, never the host's word alone.** A Sandbox's host can call only as
  its own Thread, and that Thread can act only on Threads in a Sandbox. It can still read local
  transcripts: the limit is on acting on this device.
- **A call runs at most once.** One that loses its connection says it may or may not have happened.
- **An agent is offered only tools that serve its work.** Hiding a tool isn't the check; the backend still
  refuses the call.
- **Agents ask where they work.** Only an Outside agent asks in the Inbox, since Glass has no other place
  to show it.
- **Only a local Thread on auto or bypass can attach files by name**, because the backend reads them without
  asking the user.
- **A Thread on auto can start and message Threads in a Sandbox**, though those never ask, since what they
  run stays off this device. They can still push with the user's login and cost money, so Threads on
  stricter modes can't.

## Rejected

- **Tools defined in the agent host**: needs a path to every backend service, and a copy per harness.
- **Tools over the renderer's RPC**: the harness would hold everything the renderer can do.
- **One Inbox for Glass's own requests too**: every request had a second copy to keep in step.
- **Uploading an image, then sending its id**: three calls and a cleanup for files Glass can already read.
