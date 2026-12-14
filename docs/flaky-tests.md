# Flaky tests

A flaky test fails in a run, then passes on rerun with no code change. Every test listed here is skipped so it doesn't block development. Fix the ones with the most sightings first.

When a test flakes, add 1 to its sightings and update the last-seen date, or add a row with 1 for a test not listed yet. Keep the table sorted by sightings, highest first. Delete a test's row once it is fixed and unskipped, or deleted.

| Sightings | Last seen  | Test                                                                                                                                    | Notes                                                                                                                                                                             |
| --------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1         | 2026-12-14 | `apps/desktop/src/renderer/TourOrder.test.tsx` › announces a Tour that finishes writing, but not one already saved, cancelled or failed | Timed out after 30s in a full run beside the server suite; passed with the same seed 1797271806427.                                                                               |
| 1         | 2026-12-14 | `apps/desktop/src/renderer/OutdatedTour.test.tsx` › keeps the old Tour readable through a rewrite until its replacement arrives         | Timed out after 30s in a full desktop run, then twice more alone, stuck importing a module mid-test; passed alone once the transform cache was warm. Runs close to the 30s limit. |
| 1         | 2026-12-14 | `apps/desktop/src/renderer/TourOrder.test.tsx` › opens Changes in Path order, and remembers Tour order across workspace tabs            | Timed out after 30s in a full desktop run; passed with the same seed 1797227513250.                                                                                               |
