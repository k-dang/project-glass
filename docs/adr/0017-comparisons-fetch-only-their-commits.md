# Comparing with your last look fetches only the commits it needs, never a clone

**Decision.** To show what changed since you last looked at a PR, Glass fetches the trees of four commits (each
Revision's head and merge base) into a bare store per repository, and git gets the few files it has to read. GitHub's
API answers what the merge base is. This runs when a refresh finds a new Revision of a PR you looked at, so the answer
is there when you open it.

**Why.** Reading a PR must stay quick in very large repositories, and a clone there can take minutes, even a blobless
one that agent tasks later reuse. Comparing in git leaves out what came from the base branch, which a plain diff of the
two heads shows as the author's.

## Accepted costs

- Glass keeps two kinds of git store, and one API request goes to each Revision it compares for the first time.
- The stores have no size limit.

## Rejected

- **Agent tasks' clones**: the first comparison would wait for the whole history, and later ones for running checkouts.
- **GitHub's compare API between the two heads**: mixes in the base branch after a rebase.
- **Saving each Revision's diff when you look**: nothing to compare for looks Glass already recorded, and GitHub still
  serves the old commits.

## Revisit when

- GitHub stops serving commits that a force-push replaced.
- The stores get too large.
