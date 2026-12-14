# Flaky tests

A flaky test fails in a run, then passes on rerun with no code change. Every test listed here is skipped so it doesn't block development. Fix the ones with the most sightings first.

When a test flakes, add 1 to its sightings and update the last-seen date, or add a row with 1 for a test not listed yet. Keep the table sorted by sightings, highest first. Delete a test's row once it is fixed and unskipped, or deleted.

| Sightings | Last seen  | Test                                                                                                              | Notes                                                                                                                                                                                                                                                     |
| --------- | ---------- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2         | 2026-12-14 | `apps/server/src/QueueTours.test.ts` › cancels the Tour of a PR leaving the Queue and starts the next one waiting | The first two runs omitted the removed PR and passed on the same seed. After `until`, a full root run (seed 1797227437460) reported waiting 20s for a count of 2 runner starts and seeing 1: the second queued Tour never started. Passed six other runs. |
