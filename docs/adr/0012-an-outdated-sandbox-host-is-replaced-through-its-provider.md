# An outdated Sandbox host is replaced through its provider

**Decision.** Each connection to a Sandbox's agent host starts with a handshake naming the host's instance
and protocol version. Glass ends a host that speaks another protocol, and the provider starts Glass's own
with `startHost`, the call every new Sandbox goes through too.

**Why.** A Sandbox outlives Glass upgrades, so its host can be older than Glass. Upgrading runs the same
code as creating. The harness keeps its session on the Sandbox's disk, so the agent remembers its work and
only the running Turn is lost.

## Rules

- The token header, health and shutdown routes and the `Hello` handshake never change, so Glass can
  always identify and stop an older host.
- Raise `HOST_PROTOCOL` only when a change is worth interrupting running Turns.

## Rejected

- **The host replaces itself**: how a process outlives the command that started it differs by platform.
- **The Thread stays read-only**: every protocol change stranded every Sandbox Thread.
