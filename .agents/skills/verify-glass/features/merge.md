# Merge

An open PR's header shows one Merge button, left of Finish Review, when the user can write to its repository. It acts in one click with the user's default merge method, and its label says what GitHub will do now: "Merge" merges now; "Merge when ready" turns on auto-merge while required Checks or Reviews are outstanding; "Add to merge queue" adds the PR to its base branch's merge queue. While GitHub answers, the button is disabled and says so, such as "Merging…". On success the button disappears, a toast names what happened, and the workspace reloads: a merged PR shows the Merged badge, and an "Auto-merge on" or "In merge queue" chip shows otherwise. If GitHub refuses, an error toast gives GitHub's reason and the button stays; if the PR has new commits, the toast offers Reload. The "Auto-merge on" chip opens to "Turn off auto-merge", which turns it off on GitHub, says so in a toast and brings the Merge button back; "In merge queue" is only a status. If auto-merge was no longer on, an error toast says whether the PR merged, joined the merge queue or had it turned off. A PR whose branch is out of date with a base that requires up-to-date branches shows a "Behind <base>" chip in place of "No conflicts".

## Sub-features

- `merge-now` merges with the default method and shows the PR merged.
- `merge-when-ready` turns on auto-merge and shows "Auto-merge on".
- `auto-merge-off` turns auto-merge off from its chip, in the PR workspace and the PR pane beside a Thread.
- `merge-queue` adds the PR to the merge queue and shows "In merge queue".
- `merge-queue-when-ready` turns on auto-merge through the queue and shows "Auto-merge on".

## How to get to it (user POV)

- Open a PR (see [PR workspace](./pr-workspace.md)) and choose Merge in its header.

## Driving it with glass-verify

Fake GitHub only (`node $V launch`); never merge on real GitHub. Open each PR with ⌘L (`press --key l --meta`, `type --role combobox --name "Search actions, or paste a PR" --text "octo-org/glass#<n>"`, `press --key Enter`).

- **`merge-now`:** #97. `click --role button --name Merge`, `wait --text "Merged #97"` (the toast): the snapshot then has `image "Merged"` and no `button "Merge"`.
- **`merge-when-ready`:** #99. `click --role button --name "Merge when ready"`, `wait --text "Auto-merge on #99"` (the toast): the snapshot then has the chip, `StaticText "Auto-merge on"`, and no Merge button.
- **`auto-merge-off`:** #99, after `merge-when-ready`. `click --role button --name "Auto-merge on"`, `click --role button --name "Turn off auto-merge"`, `wait --text "Auto-merge off #99"` (the toast): "Merge when ready" is back. For the PR pane, use a `--demo` run and `octo-org/hello-world#1`, opened as in [Review threads](./review-threads.md).
- **`merge-queue`:** #100. `click --role button --name "Add to merge queue"`, `wait --text "In merge queue"`.
- **`merge-queue-when-ready`:** #98. `click --role button --name "Merge when ready"`, `wait --text "Auto-merge on"`.
- **Proof.** A snapshot and screenshot of each header before and after.

## Gotchas

- Merging is permanent for the run's fake: relaunch to merge #97 again.
- After a PR merges, Reviews reopens it as the Saved place; switch PRs with ⌘L.
