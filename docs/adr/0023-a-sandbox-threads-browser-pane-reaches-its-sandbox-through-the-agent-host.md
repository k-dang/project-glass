# A Sandbox Thread's Browser pane reaches its Sandbox through the agent host

**Decision.** In a Sandbox Thread's Browser pane, `localhost` means the Sandbox. Glass carries those connections
through the agent host it already talks to. Every other address loads from this device, public addresses only.

**Why.** A Thread's apps run in its Sandbox. Going through the host needs nothing from the provider and exposes no dev
server to the internet.

## Rules

- **The listener names the Thread**, so nothing a page sends decides which Sandbox it reaches. Its password keeps
  other processes on this device out.
- **The host refuses its own port**, so no page can talk to the program that runs the agent.
- **A page never wakes a Sandbox.** Looking at a Thread shouldn't start a billed machine.

## Accepted costs

- The pane can't reach the Sandbox's private network.
- After the host is replaced, the user may have to reload the page.

## Rejected

- **A provider's public address for a port**: not every platform has one, and it has no sign-in.
- **Tunnelling over the host's RPC**: wraps every byte in JSON, and has no stream towards the host.
- **One partition for all Threads**: a page could name another Thread's Sandbox and share its sign-ins.
- **All traffic through the Sandbox**: public sites stop loading while it sleeps.
- **SOCKS**: Chromium can't send it a password.
