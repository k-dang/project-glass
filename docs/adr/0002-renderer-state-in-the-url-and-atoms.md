# Where the user is lives in the URL; shared state lives in Effect atoms

**Decision.** State has one home, chosen by what it is:

| State                                                     | Home                                      |
| --------------------------------------------------------- | ----------------------------------------- |
| Where the user is: the area, the open PR, the list's view | The address, through TanStack Router      |
| Read in several places, or outlives a component           | Effect atoms, through one backend runtime |
| Unsent work and the open PR workspace                     | A kept-alive atom that the routes drive   |
| Everything else                                           | The component                             |

**Why.** Back, Forward and reload land where the user was, a change re-renders only what reads it, and
leaving an area loses no unsent work.

## Accepted costs

- Returning from another area resets diff scroll, collapsed files and the split or unified choice.

## Rejected

- **Extending the hand-rolled hash router**: typed links, defaults and navigation blocking by hand.
- **Keeping Reviews mounted and hidden**: every new area inherits the special case.
- **The PR's tab and file in the address**: led to three copies of one fact, and scrolling the diff
  changes the file constantly.
- **Route loaders for opening a PR**: a cache's lifetime is not that of unsent work.
- **Zustand or hand-written stores**: async status, retry and cancellation would still be hand-built.

## Revisit when

- A tab or file needs an address of its own, such as a link to share.
- Shared state stops being mostly Effect calls.
