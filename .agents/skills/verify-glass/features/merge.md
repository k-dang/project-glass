# Merge

An open PR's header shows one Merge button, left of Finish Review, when the user can write to its repository. It acts in one click with the user's default merge method, and its label says what GitHub will do now: "Merge" merges now; "Merge when ready" turns on auto-merge while required Checks or Reviews are outstanding; "Add to merge queue" adds the PR to its base branch's merge queue. While GitHub answers, the button is disabled and says so, such as "Merging…". On success the button disappears, a toast names what happened, and the workspace reloads: a merged PR shows the Merged badge, and an "Auto-merge on" or "In merge queue" chip shows otherwise. If GitHub refuses, an error toast gives GitHub's reason and the button stays; if the PR has new commits, the toast offers Reload. A PR whose branch is out of date with a base that requires up-to-date branches shows a "Behind <base>" chip in place of "No conflicts".

A Lead's merge request has the same button in the card above the Lead's message box and in the Inbox. Pressing Merge there takes the request away at once from the card, the Inbox and their counts, and the next one takes its place. The toast says "Merged #<n>" once GitHub has merged. If the merge fails, the request comes back, selected, with an error toast that names the PR. The card or detail ignores clicks for a second after a press, and each click in that time starts the second again, so a repeat click can't merge the next PR. While a Thread on that PR is working, the request stays hidden, since the PR may still change. Turning on auto-merge leaves the request waiting, with an "Auto-merge on" chip in place of the button.

## Sub-features

- `merge-now` merges with the default method and shows the PR merged.
- `merge-when-ready` turns on auto-merge and shows "Auto-merge on".
- `merge-queue` adds the PR to the merge queue and shows "In merge queue".
- `merge-queue-when-ready` turns on auto-merge through the queue and shows "Auto-merge on".
- `merge-request` merges a Lead's PR from the Inbox or the Lead's card.

## How to get to it (user POV)

- Open a PR (see [PR workspace](./pr-workspace.md)) and choose Merge in its header.
- Choose a Lead's merge request in the Inbox, or step to it under "Needs you" above a Lead's message box, and choose Merge.

## Driving it with glass-verify

Fake GitHub only (`node $V launch`); never merge on real GitHub. Open each PR with ⌘L (`press --key l --meta`, `type --role combobox --name "Search actions, or paste a PR" --text "octo-org/glass#<n>"`, `press --key Enter`).

- **`merge-now`:** #97. `click --role button --name Merge`, `wait --text "Merged #97"` (the toast): the snapshot then has `image "Merged"` and no `button "Merge"`.
- **`merge-when-ready`:** #99. `click --role button --name "Merge when ready"`, `wait --text "Auto-merge on #99"` (the toast): the snapshot then has the chip, `StaticText "Auto-merge on"`, and no Merge button.
- **`merge-queue`:** #100. `click --role button --name "Add to merge queue"`, `wait --text "In merge queue"`.
- **`merge-queue-when-ready`:** #98. `click --role button --name "Merge when ready"`, `wait --text "Auto-merge on"`.
- **`merge-request`:** `node $V launch --demo`, `seeded`, open Inbox, and `js-click --selector '[role="option"]' --text "Fix the typo in the README"`. `click --role button --name Merge`, `wait --text "Merged #2"`: the row is gone. For the card, open Threads, then `Greeter`, `click --role button --name "Next request"` until the card shows `link "Review #3"`, and Merge it the same way.
- **Proof.** A snapshot and screenshot of each header before and after.

## Gotchas

- Merging is permanent for the run's fake: relaunch to merge #97 again.
- After a PR merges, Reviews reopens it as the Saved place; switch PRs with ⌘L.
