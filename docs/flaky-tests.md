# Flaky tests

A flaky test fails in a run, then passes on rerun with no code change. Every test listed here is skipped so it doesn't block development. Fix the ones with the most sightings first.

When a test flakes, add 1 to its sightings and update the last-seen date, or add a row with 1 for a test not listed yet. Keep the table sorted by sightings, highest first. Delete a test's row once it is fixed and unskipped, or deleted.

| Sightings | Last seen  | Test                                                                                                                                      | Notes                                                                                                                           |
| --------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| 1         | 2026-12-10 | `apps/desktop/e2e/sandboxThread.test.ts` › lets a Sandbox Thread's agent picture its Browser page while the user looks elsewhere in Glass | `page.screenshot` of the Browser page timed out after 30s in a full e2e run; passed alone three times and in the next full run. |
