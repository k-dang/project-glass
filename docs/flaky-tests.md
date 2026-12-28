# Flaky tests

A flaky test fails in a run, then passes on rerun with no code change. We skip it so it doesn't block development, and list it here to fix later. Every test listed is skipped now, on the platform where it fails.

When a test flakes, skip it and add a row with the date, the test, and what you saw, including the seed. Group tests that fail the same way under a heading, since they often share a cause. When you unskip or delete a test, delete its row.

## Renderer tests stall in the full desktop suite

| Date       | Test                                                                                                                                  | What we saw                                                                                                                                                                                                                                                           |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-17 | `apps/desktop/src/renderer/NewThread.test.tsx` > watches the Agent harnesses again on Retry after the watch ends                      | Windows only. The New Thread region never appeared before the Retry step in the full desktop run (seed 1797543285935). All 30 tests in the file passed unchanged on that seed. Two Draft store tests stalled in the same run, so load is suspected but not confirmed. |
| 2026-12-24 | `apps/desktop/src/renderer/Inbox.test.tsx` > brings Glass to the front on a new Check-in's page, but leaves waiting ones in the Inbox | Windows. The page was still empty when the wait for `Stopped on you` ran out, with both desktop shards and the server suite running at once (seed 1798173528068, desktop shard 2/2). The shard passed unchanged on that seed.                                         |

## e2e tests wait for a frame that never settles

| Date       | Test                                                                                  | What we saw                                                                                                                                                                                                                                                                                                                                         |
| ---------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-28 | `apps/desktop/e2e/lifecycle.test.ts` > keeps a Visualization's WebRTC off the network | Linux CI (e2e shard 1/2). The `about:blank` frame still read "gathering" after 20s: it never reported finishing, and its process never showed as ended. Nothing reached the test's TCP or UDP listeners. The shard passed unchanged on retry. It was skipped before for a different error, "Render frame was disposed", which the test now handles. |
