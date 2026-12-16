# Activity log

The Activity icon in the rail opens the Activity log: everything the signed-in user did in Glass, newest first, under Today, Yesterday, then dated headings. Each read-only row names what happened, what it was done to, and the time. PR rows read Opened, Viewed with the file path, Approved, Requested changes, or Reviewed with any Drafts counted, or Replied, then the PR title and owner/repo#number; a Review summary or Reply body shows beneath it, clipped to two lines. To-do rows read Added to-do or Marked done, then the to-do's title. Started Thread rows name the Thread, its repository, and where it runs, with its first message beneath. The newest 100 load on first entering, with Load more for the next 100 while older Activity exists, and Refresh above the list reloads. With nothing logged it reads "No Activity yet"; a failed load shows why, with Retry: GitHub's own problem, such as "GitHub rejected your token", when the Connection can't be checked, else "Couldn't read your Activity log".

## Sub-features

- `activity-list` lists logged Activity by day, newest first, for the current Connection only.
- `activity-to-dos` lists adding a to-do and each time one is marked done.
- `activity-threads` lists each Thread the user, a Lead, or another Thread started.
- `activity-more` loads older Activity with Load more.

## How to get to it (user POV)

- Choose Activity in the left icon rail, or Go to Activity on Dashboard's Activity card.
- Open a PR, view a file in Changes, submit a Review, send a Reply, or add or finish a to-do first to have something to list.

## Driving it with glass-verify

- **List (`activity-list`).** `node $V launch --github fake`, choose Activity, and `wait --text "No Activity yet"`. Choose Reviews, `type --role textbox --name "Open a PR" --text "octo-org/glass#100"`, `press --key Enter`, then the Changes tab and `click --role treeitem --name greet.ts`. Wait about three seconds with a `wait` for text that never appears and a `--timeout 3500`, then choose Activity, `click --role button --name Refresh`, and `wait --text "Viewed"`. The snapshot has `region "Today"` with read-only list items showing "Viewed greet.ts Retry Draft saves after a dropped connection octo-org/glass#100 …" above "Opened Retry Draft saves after a dropped connection …". Capture both states.
- **To-dos (`activity-to-dos`).** `node $V launch --github fake`. Add "Write the release notes" in To-dos as in [`to-dos.md`](to-dos.md), tick its checkbox, and `wait --text "Done (1)"`. Choose Activity, Refresh if you visited it earlier in the run, and `wait --text "Marked done"`: `region "Today"` lists "Marked done Write the release notes …" above "Added to-do Write the release notes …".
- **Threads (`activity-threads`).** `node $V launch --demo`, start a Thread, choose Activity, and `wait --text "Started Thread"`.
- **Failed load.** On fake GitHub, `fake-github 401`, then choose Activity: the `alert` says "GitHub rejected your token"; `fake-github ok` and Retry bring the list back.
- **Load more (`activity-more`).** Needs more than 100 logged Activities for the Connection; the renderer test covers it. Report it unreached otherwise.

## Gotchas

- Activity is logged under the signed-in Connection; with no Connection nothing is logged.
- A file counts as viewed after staying on screen for two seconds; leaving Changes sooner records nothing.
- The log is per run: each run has its own home, so earlier runs' Activity doesn't show.
- The list loads on first entering Activity and on Refresh. Leaving and coming back within a few minutes shows the list as it was, so choose Refresh to see Activity logged meanwhile.
