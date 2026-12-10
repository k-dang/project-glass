# Flaky tests

A flaky test fails in a run, then passes on rerun with no code change. Every test listed here is skipped so it doesn't block development. Fix the ones with the most sightings first.

When a test flakes, add 1 to its sightings and update the last-seen date, or add a row with 1 for a test not listed yet. Keep the table sorted by sightings, highest first. Delete a test's row once it is fixed and unskipped, or deleted.

| Sightings | Last seen  | Test                                                                                                              | Notes                                                                                                                                                                                                          |
| --------- | ---------- | ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1         | 2026-12-10 | `apps/server/src/Changes.test.ts` › reads a renamed file and a changed binary file, and nothing on a clean branch | Failed once in CI (server shard 1, PR #588): listed only the rename, not `logo.bin`. Passed on rerun. Suspect: the same-size rewrite lands in the second git last stat it, so git takes the file as unchanged. |
