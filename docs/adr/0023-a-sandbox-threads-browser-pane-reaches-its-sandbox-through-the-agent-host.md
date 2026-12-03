# A Sandbox Thread's Browser pane reaches its Sandbox through the agent host

A Thread in a Sandbox runs its apps inside the Sandbox, so `localhost` in its Browser pane means
the Sandbox. Glass carries each TCP connection the pane makes to a loopback address through the
Sandbox's agent host, which Glass already talks to: the proxy in Electron main hands the connection
to a websocket route on the backend, the backend opens a matching route on the agent host, and the
agent host dials loopback inside the Sandbox and copies bytes both ways. The route sits beside the
agent host's RPC and is protected the same way, but is not part of it, because the RPC's streams
carry JSON from host to Glass only. The agent host refuses its own port, so no page can talk to the
program that runs the agent.

Only loopback goes through the Sandbox: `localhost`, `127.0.0.1`, `[::1]`, names ending in
`.localhost`, and the `0.0.0.0` and `[::]` that dev servers print, on any port. Every other address still loads from this device, public addresses only,
so a public site depends neither on the Sandbox being awake nor on its firewall, and the pane still
can't reach this device or its private network.

Each Sandbox Thread's Browser pane has its own partition, named for the Thread, pointed at its own
proxy listener. The listener a connection arrives on names the Thread, so nothing a page sends
decides which Sandbox is reached. Each listener is an HTTP proxy with its own password, which only
Electron main knows and gives to Chromium when the proxy asks, so another process on this device
can't use the listener to get into a Sandbox. The same partition keeps each Sandbox Thread's
sign-ins apart from every other Thread's, and removing the Thread deletes them.

A page never wakes a Sandbox. The backend uses only the address it holds while it is connected to
the Thread's agent host, and never asks the Sandbox provider where the Sandbox is, because for some
providers that call wakes the Sandbox and restarts its host. With no connection the backend refuses
the tunnel, and the pane says the Sandbox is stopped and that sending a message wakes it. Glass
never reloads a page on its own when the agent host comes back.

## Considered options

- **A Sandbox provider's public address for a port**: no tunnel to build, but not every platform
  has one, it exposes a dev server with no sign-in to the internet, and it would be a second way to
  reach a Sandbox beside the agent host (ADR 0011).
- **The tunnel as agent host RPCs**: one route fewer, but every byte would be wrapped in JSON, and
  the RPC has no stream from Glass to the host.
- **One partition for all Sandbox Threads, with the Thread named by the page**: fewer listeners,
  but a page could then name another Thread's Sandbox, and one Thread's agent could use what the
  user signed in to for another.
- **All of the pane's traffic through the Sandbox**: public sites would stop loading whenever the
  Sandbox sleeps, and would be subject to its firewall.
- **A SOCKS proxy listener**: no HTTP to forward, but Chromium can't send SOCKS a password, so
  any process on this device that found the listener's port could reach the Sandbox's loopback
  without the per-launch secret.
- **Waking the Sandbox when a page opens**: looking at a Thread would start a billed machine.

## Consequences

- Any Sandbox provider works unchanged, since the provider contract gains nothing.
- The pane reaches loopback in the Sandbox only, not the Sandbox's private network.
- A dev server's own reconnect may not notice a replaced agent host, so the user reloads the page.
