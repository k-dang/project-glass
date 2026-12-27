# Agent reviews are Markdown read beside the diff, with optionally placed Hotspots

**Decision.** An Agent review is the agent's own Markdown, read beside the diff, plus a few ranked
Hotspots: the places to read most closely. Only a Hotspot may name lines, and one whose lines aren't in
the diff loses its link but keeps its text.

**Why.** Reviews used to return Findings, each placed on the diff. Placement was the costliest part to keep
working: one wrong line failed the whole review. Hotspots keep the useful part, and the agent hands them
in through a tool (ADR 0010), so a malformed one costs another call instead of the review.

## Rejected

- **Findings with a flatter placement**: half the schema, but the same validation and the same failures.
- **Plain text parsed into Findings**: a parser any heading could break.
- **Dropping malformed parts**: needed only while a refusal could do nothing but fail the review.
- **No Hotspots**: the reader can't jump to the risky lines, and the Tour can't say where to look first.
- **Hotspots written by the Tour**: it guides a first reading and is told not to review.
