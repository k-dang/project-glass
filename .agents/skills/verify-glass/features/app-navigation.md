# App navigation

The icon rail opens Dashboard, Inbox, Reviews, To-dos, Threads, Activity, and Settings, in that order, directly beside it; Glass opens on Dashboard. Each area has one title inside its page; an open PR uses the PR's title. Threads is the exception: the open Thread's title sits in the strip across the top, which drags the window and holds the Back and Forward buttons. ⌘1 to ⌘7 (Ctrl elsewhere) open the areas in rail order, and ⌘← and ⌘→ go Back and Forward. Threads has a dot, read as "Needs you", while a Thread waits on you or didn't finish, or a Lead asks you something or has a plan for you to approve. Rail links have accessible names and tooltips, and the active link has `aria-current="page"`. Routes use `#/dashboard`, `#/inbox`, `#/reviews` (the PR list, with `?list=` and `?view=`), `#/reviews/<owner>/<repo>/<number>` (an open PR), `#/to-dos`, `#/threads` (which opens `#/threads/new`), `#/activity`, and `#/settings/<section>`; Back and Forward follow navigation, and leaving an open PR for the list asks first if unpublished feedback would be lost, as Back to PRs does. While another area shows, Reviews keeps its open PR workspace and unfinished feedback, and the Reviews link returns to that PR on its tab and file. The Command menu button above the seven areas opens the same menu as ⌘K or Ctrl+K. Search for Keyboard shortcuts there or press ? outside a text field. Dashboard always shows two cards under Continue where you left off. The PR card comes first. Each card opens its area's Saved place when available. Otherwise Browse pull requests opens Needs review and Start a Thread opens the composer. Threads opens its composer and Thread list; Settings opens on Repositories, which shows the real GitHub connection and offers Try again after a connection failure.

## Sub-features

- `nav-areas` changes the main content and active icon with the route.
- `nav-history` restores app areas through Back, Forward, and reload.
- `nav-preserve-review` keeps the PR workspace, its tab and file, and unfinished feedback across area changes.
- `nav-connection` shows the connection in Settings and updates it after Try again.
- `nav-attention` opens the next thing waiting on you with ⌘. or Ctrl+., its answer focused, and names the following one after an answer.
- `nav-continue` returns to the Saved place from Dashboard after visiting another area or restarting Glass.

## How to get to it (user POV)

- Choose Dashboard, Inbox, Reviews, To-dos, Threads, Activity, or Settings in the left icon rail.
- In Reviews, open a PR and select a tab or changed file before leaving and returning.

## Driving it with glass-verify

- **Areas (`nav-areas`).** Launch with `--github fake`, run doctor, and snapshot: `navigation "App areas"` lists seven links and `main "Dashboard"` shows. `click --role link --name Threads`, then `wait --text "What should we work on?"`. Choose Inbox and `wait --text "No outside agent is waiting on you."`. Choose Settings and wait for `GitHub connection`; it shows `@octocat` and "Signed in with GH_TOKEN.". Capture each area.
- **History (`nav-history`).** After visiting Inbox and Settings, `click --role button --name Back`: the snapshot shows `main "Inbox"` again, and `Forward` goes the other way. Reload Settings and confirm it opens there.
- **Preservation (`nav-preserve-review`).** Launch `--demo`. In Reviews, `type --role textbox --name "Open a PR" --text "https://github.com/octo-org/hello-world/pull/1"`, `click --role button --name Open`, `wait --text "PR overview"`, then `click --role tab --name Changes` and `click --role treeitem --name default.json`. Visit Settings and Activity, then Reviews: Changes and the selected file return. Capture before and after. Finish Review's unsent summary can also be checked across area changes without choosing a submit action.
- **Connection failure (`nav-connection`).** Launch with `--github fake --fake-mode 401`, open Settings, capture its alert, set `fake-github ok`, and choose Try again. Wait for `@octocat`, then capture the updated connection.
- **Attention queue (`nav-attention`).** Launch `--demo` and run `seeded`. Press Ctrl+. over raw CDP (`Input.dispatchKeyEvent`, key `.`, modifiers 2) from Dashboard: a request in a Lead's Needs you, a plan or a Thread's Question opens with its first answer focused. Press Space, then Enter: the page stays, and a button at the top of the window names what comes next and how many wait. Press Ctrl+. again and that one opens. Capture each.
- **Continue (`nav-continue`).** In the same demo run, open Threads and snapshot. Choose the seeded Thread `Look around the repository`, then `wait --text "the real pi CLI"`. Visit Settings and Activity, then Dashboard. Snapshot and screenshot `both-places`: links `Continue octo-org/hello-world#1` and `Continue Look around the repository` both appear, PR first. Choose the PR Continue link: Changes and default.json return. Choose Dashboard, then the Thread Continue link: its transcript returns. Reload Dashboard through raw CDP `Page.reload`, wait for `Continue where you left off`, then repeat both links. Neither Settings nor Activity replaces either Saved place.
- **Continue a Tour (`nav-continue`).** Use a saved Tour with multiple files. Select a later file in a later Chapter when available, visit Dashboard, and reload. Choose Continue and capture the restored Chapter and selected file after the Tour loads. Scrolling there should keep that file selected rather than return to the beginning. The focused renderer test holds the Tour response until after the workspace mounts to exercise delayed loading.

## Gotchas

- The Saved place restores the last work destination's tab, file, and reading order across reloads and restarts. Each area remembers its own Saved place: the last PR and the last Thread. Dashboard, Settings, Activity, and the PR list leave them unchanged. Unsaved feedback is still held in memory.
- Returning from another area rebuilds the workspace view: diff scroll, collapsed files, and the split or unified choice start over.
- The URL field belongs to Reviews. Every area shares the top strip with Back and Forward.
- Use `--demo` for the seeded demo Thread when demonstrating both Continue cards.
