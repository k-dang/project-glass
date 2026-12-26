# Flaky tests

A flaky test fails in a run, then passes on rerun with no code change. We skip it so it doesn't block development, and list it here to fix later. Every test listed is skipped now, on the platform where it fails.

When a test flakes, skip it and add a row with the date, the test, and what you saw, including the seed. Group tests that fail the same way under a heading, since they often share a cause. When you unskip or delete a test, delete its row.

## Renderer tests stall in the full desktop suite

| Date       | Test                                                                                                                                  | What we saw                                                                                                                                                                                                                                                           |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-17 | `apps/desktop/src/renderer/NewThread.test.tsx` > watches the Agent harnesses again on Retry after the watch ends                      | Windows only. The New Thread region never appeared before the Retry step in the full desktop run (seed 1797543285935). All 30 tests in the file passed unchanged on that seed. Two Draft store tests stalled in the same run, so load is suspected but not confirmed. |
| 2026-12-24 | `apps/desktop/src/renderer/Inbox.test.tsx` > brings Glass to the front on a new Check-in's page, but leaves waiting ones in the Inbox | Windows. The page was still empty when the wait for `Stopped on you` ran out, with both desktop shards and the server suite running at once (seed 1798173528068, desktop shard 2/2). The shard passed unchanged on that seed.                                         |
| 2026-12-26 | `apps/desktop/src/renderer/Leads.test.tsx` > shows a Lead's Notes and Issue descriptions as Markdown                                  | Linux CI. The Notes heading never appeared after clicking Notes (seed 1798265555447, desktop shard 2/4). The unchanged Linux shard passed on retry. All 33 tests in the file passed on Windows with the failing seed.                                                 |

## Saves that outlive their test

| Date       | Test                                                                                                        | What we saw                                                                                                                                                                                                                                            |
| ---------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 2026-12-23 | `apps/desktop/src/renderer/OutdatedTour.test.tsx` > reads an outdated Tour against the files the PR has now | Linux CI only. All tests passed, but `ViewedFilesStore` read its state after the registry was disposed, so Vitest reported an unhandled "registry is disposed" error (seed 1798062621345, desktop shard 2/2). The shard passed unchanged on that seed. |

## Server tests stall in the full server suite

| Date       | Test                                                                                                          | What we saw                                                                                                                                                          |
| ---------- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-23 | `apps/server/test/demoControls.test.ts` > releases pending replies even when the next hold starts immediately | macOS. Timed out after 30s in a full server run (seed not kept), probably while 12 Claude Code processes ran beside it. The file passed unchanged three times alone. |
