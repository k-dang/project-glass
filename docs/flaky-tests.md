# Flaky tests

A flaky test fails in a run, then passes on rerun with no code change. We skip it so it doesn't block development, and list it here to fix later. Every test listed is skipped now, on the platform where it fails.

CI runs only on Linux, so a test skipped there runs nowhere before a merge. Its row must name what is now unprotected.

When a test flakes, skip it, put a one-line `// Flaky: <what you saw>` comment above it, and add a row with the date, the test, and what you saw, including the seed. For a renderer test, add its position in its file's order on that seed, since the first test also pays for whatever the app loads on first use. For an e2e test, add what CI's Playwright report shows, because the report expires. Group tests that fail the same way under a heading, since they often share a cause. When you unskip or delete a test, delete its row.

## A started Thread's finish is never recorded

| Date       | Test                                                                                                                          | What we saw                                                                                                                                                                                                                                                                                       | Unprotected in CI                                                                                       |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| 2027-01-01 | `apps/server/src/GlassSource.test.ts` > still tells a Thread, then its Lead, of a failing check while Glass can't read checks | Linux CI (server shard 1/4, seed 1798839199380) on PR #1267 ([job](https://github.com/k-dang/project-glass/actions/runs/53202892182/job/164753857759)). "Glass hasn't recorded 1 finishes yet" when the 20s wait ran out. The shard passed on rerun, and the file passed on Windows on that seed. | That a Thread, then its Lead, still hears of a failing check while GitHub won't say what its checks are |
