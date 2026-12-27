# Glass docs

- [How Glass works](architecture/README.md): the parts, and how work moves between them
- [Decisions](adr/): why it is built this way
- [Outside agents](user/outside-agents.md): connecting your own agent
- [Flaky tests](flaky-tests.md): what is skipped, and what we saw

Words come from the [glossary](../GLOSSARY.md).

## Writing an ADR

Write one only when an agent would otherwise propose the rejected option again.

```md
# The decision, as a sentence

**Decision.** What we do.

**Why.** The reason, and what went wrong before.

## Rules

Only those that would undo the decision if broken.

## Accepted costs

What we knowingly live with.

## Rejected

- **An option**: why not, in one line.

## Revisit when

- What would change our mind.
```

- Decision and Why are required. Use the other sections only when they have something to say, in this order.
- Keep it to one page. A longer one has a spec inside it.
- Don't refer to another ADR. Say the one fact you need instead. From other files, link to the ADR rather than giving its
  number, so a broken link shows when it goes.
- When the decision changes, rewrite the ADR in place. Git has the history, so leave out status and dates.
- A feature that only adds behavior doesn't touch an ADR.

## Keeping docs true

- Before adding a paragraph, ask what someone would get wrong without it. If the code answers that, leave it out.
- Leave out numbers, field names and UI details. Link the file that has them.
- The architecture page leads with pictures and adds only what they can't show. They are hand-placed SVGs in one style:
  tinted regions, white cards, black labels. Copy an existing one to start.
