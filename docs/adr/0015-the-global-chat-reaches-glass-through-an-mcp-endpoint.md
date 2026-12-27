# The Global chat reaches Glass through the backend's own MCP endpoint

The Global chat's tools read and act on state owned by backend services (ADR 0001), while
its Agent harness runs in the agent host (ADR 0007). So the backend serves the tools itself, over an
MCP endpoint that Claude Code and pi both reach, with a credential of its own rather than the
renderer's.

Every other Thread working on a branch reaches Glass's tools through its agent host, on this
device or in a Sandbox (ADR 0007); an Agent review's Thread gets none. A Thread isn't offered the
user's own lists (PRs, the Queue, To-dos, the Inbox, Activity), recent Events, Inbox requests or
Agent reviews: they don't serve a Thread's work and would crowd its context, and a Thread's
Subscriptions already bring it Events.

Only an Outside agent asks in the Inbox, because Glass has no other place to show what it asks. A
Thread and the Global chat ask with a Question, answered where they work, and a Lead asks through its
Issue. In a Thread, asking never needs a Permission request: Claude Code and Codex have their own tools for it, and the
host gives pi `glass_ask_user`. Outside plan mode Codex refuses its tool unless a feature it marks as under
development is on, so Glass turns that on for its own Threads and tells them to use the tool. A Codex
without that feature ignores the setting and refuses the tool, which leaves asking in a reply.

The host serves an MCP endpoint of its own on loopback, with a credential it issues each Thread when
its agent starts and drops when the agent stops. It handles no tool itself: it relays each call over
the connection Glass already holds to it, and the backend answers it with the same handlers, as that
Thread.

Among Threads, only Leads are offered the tools only a Lead can use: those for its Issues, for
answering a Question and for stopping a Thread. They would only crowd another Thread's context. The
Global chat is still offered the Issue tools, though each refuses it. Threads share one MCP client
name, so that can't tell a Lead apart. Each such tool is marked where it is defined, the backend sends
the mark along when it offers its tools, and the host shows a marked one only to a credential it
issued a Lead. A Lead stays one for good (ADR 0022), so what a Thread is offered doesn't depend on
when it asks. Hiding a tool is not the check: the backend still refuses a call from a Thread that
isn't a Lead.

Glass decides which Thread a call comes from per connection, never from the host's word alone: a
Sandbox's host can call only as its own Thread, and a Thread in a Sandbox can create and message
only Threads in a Sandbox. It can still read local Threads' transcripts: the limit is on acting on
this device, not on what a Sandbox may see. That limit is why a Thread on auto can create and message
Threads in a Sandbox, though agents there never ask: what they run stays off this device. They can
still push with the user's GitHub login and cost money, so a Thread on default or accept edits,
whose user wants to be asked before commands, can't. A call is delivered at most once, so one that
loses its connection midway says it may or may not have happened rather than running twice.

A Thread attaches images to a message it sends another Thread by naming files. The backend reads them
and sends their bytes with the message, as it does the user's, so they reach a Sandbox and outlive the
file. Since the backend reads without asking the user, only a Thread on this device on auto or bypass
can name files. Glass refuses a network path, which would make Windows sign in to another machine as the
user, and a file that is a link or has a second hard link, whose name doesn't say what it really is. It
follows a linked folder on the way to a file, since an agent on auto or bypass could open that itself.

## Considered options

- **Uploading an image, then sending its id**, as T3 Code does: it takes three calls, and pending
  uploads that need an owner and a cleanup, to carry files Glass can already read.
- **One Inbox for Glass's own requests too**: every request had a second copy beside the Thread, Lead
  or Global chat that asked, with its own reply box and its own way to clear it. The user answered
  where the work was, and the copies only had to be kept in step.
- **Tools defined in the agent host**, as the Suggested draft tool is (ADR 0010): the host serves
  the endpoint for its Threads, but defining the tools and their handlers there would need
  its own path to every backend service, and Claude Code's SDK tools and a pi extension would each
  need their own copy of the tools. So the backend offers its tools to each host it connects to,
  and answers the calls.
- **Exposing the tools over the renderer's Effect RPC**: one transport, but the Agent harness would
  hold the renderer's secret and with it access to everything the renderer can do.
