# Tests replay recordings of the real Agent harnesses

**Decision.** Tests of how Glass uses Claude Code, pi and Codex replay recordings of the real harnesses,
message by message. A change in what Glass sends fails until it is recorded again, and so does moving a
pinned harness version. Glass's own rules are tested at seams Glass owns.

**Why.** Glass first had a hand-written fake `claude`. It encoded wrong beliefs about the CLI while its tests
passed. Recordings also capture model behaviour a fake can't. Fakes remain only for failures a real
harness won't produce on demand.

## Accepted costs

- Recording needs a real login and a small model cost.

## Revisit when

- Recording becomes costly or flaky enough that people avoid changes.
- A harness publishes a test kit of its own.
