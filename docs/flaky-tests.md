# Flaky tests

A flaky test fails in a run, then passes on rerun with no code change. Every test listed here is skipped so it doesn't block development. Fix the ones with the most sightings first.

When a test flakes, add 1 to its sightings and update the last-seen date, or add a row with 1 for a test not listed yet. Keep the table sorted by sightings, highest first. Delete a test's row once it is fixed and unskipped, or deleted.

| Sightings | Last seen  | Test                                                                                                                                      | Notes                                                                                                                                                                       |
| --------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1         | 2026-11-30 | `apps/desktop/e2e/sandboxThread.test.ts` › removes a Sandbox Thread after pi has run, deleting its Sandbox and stopping its host          | Failed once in a full e2e run on Windows, error not kept; passed in 17 reruns. Suspect: a diff read the Thread's Details start as the Turn ends, racing the Sandbox delete. |
| 1         | 2026-11-30 | `apps/server/src/QueueAgentReviews.test.ts` › runs no Agent review for the Queue until turned on, then two at a time for PRs added after  | Failed once in a full server run (`--maxWorkers=6`), error not kept; passed alone and in a full rerun on the same seed.                                                     |
| 1         | 2026-11-30 | `apps/server/src/QueueAgentReviews.test.ts` › turning Agent reviews off cancels the Queue's reviews but not Tours or one the user started | Failed once in a full server run (`--maxWorkers=6`), error not kept; passed alone and in a full rerun on the same seed.                                                     |
