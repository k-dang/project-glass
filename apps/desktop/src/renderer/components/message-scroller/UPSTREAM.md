# Upstream

- Source: https://github.com/shadcn-ui/ui, `packages/react/src/message-scroller/`
- Commit: `968d8cb9dc42ae5d52e8fd356cf84596ec832a26`
- License: MIT; see [`LICENSE`](LICENSE).
- Vendored so Glass can change how the transcript scrolls.

## Local deviations

- `useHoldScrollPosition`, `holdPosition` and the `"holding-position"` mode keep the viewport still while a disclosure in the transcript opens or closes, until the reader scrolls, jumps, or a new turn arrives. Away from the end there is nothing to hold, so it only stops following. Holding turns off the browser's scroll anchoring: closing a disclosure at the end forces the viewport up, and anchoring would undo that when it opens again, moving the row off the pointer.
- `useKeepFollowingEnd` is for a disclosure that is still growing at the end, such as the working steps of a running Turn. Opening or closing it at the end keeps following, even if another disclosure was holding the viewport, so its newest steps stay clear of the composer. Away from the end it does nothing.
- A new Turn is never pinned near the top, so there is no tail spacer, `"anchored-to-message"` mode or `"last-anchor"` opening position. With `autoScroll`, a new scroll anchor scrolls to the end, and the reply is followed from there, unless the reader has scrolled away. A new anchor is one that differs from the last, since a Turn can replace another without changing the row count. Pinning dropped the transcript when the reserved space went away.
- Where the viewport goes decides whether it follows the end, so there are no wheel, key or touch handlers, `userScrollIntent` or `data-autoscrolling` flag. Following starts at the very end and stops when `scrollTop` drops while the content height stays the same. A drop together with a height change is treated as the browser clamping or anchoring the scroll, so a reader's scroll in the same frame as new content is lost.
- `scrollPreviousItemPeek` only offset pinned Turns, so `scrollMargin` alone places the reading line.
- The end is measured from `scrollHeight`, since no spacer has to be left out. That includes the viewport's bottom padding, which Glass allows for in `scrollEdgeThreshold`.
- A visible jump target stays current even if the end of the transcript prevents it from reaching the reading line. Opening details preserves that selection until the reader scrolls or navigates elsewhere.
- `scrollToMessage` is always instant and enters `"holding-jump"`. Until the reader scrolls, each resize re-places the target, because rows that have never rendered sit at their estimated `contain-intrinsic-size` until the jump brings them near the viewport. A new scroll anchor arriving meanwhile leaves the reader where they jumped to. There is no `"settling-jump"` mode.
- The resize observers call `handleResize` during delivery instead of on the next animation frame, so content growing above the end, such as transcript items rendering their real height when a Thread opens, never paints a frame away from the end.
- A prepend is detected from the first message rather than the first child, since the "Show earlier Turns" row or a Lead's intro can stay above the messages.
- ui-sdk's `mergeProps`/`renderElement` replace upstream's `useRender` copy, and `assignRef` replaces `composeRefs`.
- Optional props take `| undefined` for `exactOptionalPropertyTypes`.
- Tests run in happy-dom.
- The formatter's blank lines.
- Glass's own comments are left out; upstream's are kept so syncs stay easy. Oxlint rules that would force rewriting upstream code are turned off for this folder in the root `vite.config.ts`.
