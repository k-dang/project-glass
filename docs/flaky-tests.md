# Flaky tests

A flaky test fails in a run, then passes on rerun with no code change. Every test listed here is skipped so it doesn't block development. Fix the ones with the most sightings first.

When a test flakes, add 1 to its sightings and update the last-seen date, or add a row with 1 for a test not listed yet. Keep the table sorted by sightings, highest first. Delete a test's row once it is fixed and unskipped, or deleted.

| Sightings | Last seen  | Test                                                                                                                    | Notes                                                                                                                                                                                                                                                |
| --------- | ---------- | ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2         | 2026-12-13 | `apps/server/src/Updates.test.ts` › after a restart sends nothing twice, and tells what happened while Glass was closed | Timed out after 30s in a full local root run; passed with the same seed. Under load in an eight-file run (seeds 11 and 33) it ran past 30s across its two backend restarts, once with `until` reporting 20s waiting for settled Turns; passes alone. |
