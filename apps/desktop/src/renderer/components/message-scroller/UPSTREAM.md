# Upstream

- Source: https://github.com/shadcn-ui/ui, `packages/react/src/message-scroller/`
- Commit: `968d8cb9dc42ae5d52e8fd356cf84596ec832a26`
- License: MIT; see [`LICENSE`](LICENSE).
- Vendored so Glass can change how the transcript scrolls.

## Local deviations

- `useHoldScrollPosition`, `holdPosition` and the `"holding-position"` mode keep the viewport still while a disclosure in the transcript opens or closes, until the reader scrolls, jumps, or a new turn anchors. The controller's comment on deliberate gestures also lists the held position.
- With `autoScroll`, a new scroll anchor leaves the reader in place once they have scrolled away from the end (`"free-scrolling"`, with the appended items starting below the viewport), instead of jumping to it.
- Completed rows never reserve space below the transcript. When a reply finishes, its spacer disappears even if a gesture or disclosure already released the scroll position.
- A visible instant jump target stays current even if the end of the transcript prevents it from reaching the reading line. Opening details preserves that selection until the reader scrolls or navigates elsewhere.
- An instant `scrollToMessage` enters `"holding-jump"` rather than `"settling-jump"`. Until the reader scrolls, each resize re-places the target, because rows that have never rendered sit at their estimated `contain-intrinsic-size` until the jump brings them near the viewport. A new scroll anchor arriving meanwhile leaves the reader where they jumped to. A smooth jump still enters `"settling-jump"`; Glass makes no smooth jumps.
- While following the end, the resize observers scroll to the end during delivery (`followEndBeforePaint`) instead of on the next animation frame, so content growing above the end, such as transcript items rendering their real height when a Thread opens, never paints a frame away from the end. It skips while a tail spacer is set: `scrollToEnd` would then resize the observed content during delivery and trip the browser's "ResizeObserver loop" error.
- ui-sdk's `mergeProps`/`renderElement` replace upstream's `useRender` copy, and `assignRef` replaces `composeRefs`.
- Optional props take `| undefined` for `exactOptionalPropertyTypes`.
- Tests run in happy-dom.
- The formatter's blank lines.
- Glass's own comments are left out; upstream's are kept so syncs stay easy. Oxlint rules that would force rewriting upstream code are turned off for this folder in the root `vite.config.ts`.
