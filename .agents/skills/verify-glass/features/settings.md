# Settings: Appearance, Storage, Local checkouts and Worktrees

Settings is one page of sections, and each change saves at once. Appearance picks a Color scheme (System, Light or Dark) and a Theme, which repaint the whole window, code and diffs included, and stay after a restart. Its "Show CPU and memory" switch adds live readings to the bottom of the rail, which open a table by process. Local checkouts gives each Local checkout a Setup command, which runs in every new worktree before the agent starts. Worktrees picks the folder new Threads' worktrees go in; empty means `<Glass home>/.project-glass/worktrees`. Storage shows the size of Glass's database, the largest Storage group, and a row for each, largest first, that opens to the tables in it.

## Sub-features

- `appearance-theme` changes the Color scheme and Theme and keeps them after a restart.
- `appearance-usage` shows CPU and memory in the rail.
- `storage-groups` shows what the database takes up, by Storage group and table.
- `setup-command` runs a command in a new Thread's worktree, live in the transcript.
- `worktrees-folder` makes new Threads' worktrees in a chosen folder and leaves existing ones where they are.

## How to get to it (user POV)

- Choose Settings in the left icon rail and scroll to Appearance, or to Storage at the end.

## Driving it with glass-verify

Preconditions: `node $V launch --demo`, doctor, then `node $V seeded`.

1. **Theme (`appearance-theme`).** Choose Settings. `click --role radio --name Dark` and screenshot, then `click --role radio --name Light`, `click --role radio --name Catppuccin`, and screenshot: the window turns pale with purple accents, and both cards are outlined.
2. **CPU and memory (`appearance-usage`).** `click --role switch --name "Show CPU and memory"`, `click --role button --name "Show Glass resource usage"`, and snapshot: `table "Resource usage by process"` lists Main, Renderer and Backend. Screenshot, then `press --key Escape`.
3. **Restart (`appearance-theme`).** `node $V relaunch`, then screenshot: Dashboard opens in the same colors, with the readings still in the rail.
4. **Storage (`storage-groups`).** Choose Settings and `wait --text "on disk"`. `js-click --selector 'button[aria-expanded]' --text Threads`, then `wait --text "thread_turn_part"`: the Threads row has opened to its tables, each with its share and size. `scroll --by 9000` and screenshot.
5. **Setup command (`setup-command`).** Choose Settings, then `type --role textbox --name "octo-org/hello-world" --text "echo no lockfile & exit 1"` and `press --key Enter`. Start a New Thread and `wait --text "failed with exit code 1"`: the red line stays open on `no lockfile` above the agent's reply, before and after the Turn finishes. Use a command that prints for a few seconds to see it run, then stop the Turn: the line goes away.
6. **Worktrees folder (`worktrees-folder`).** Choose Settings, `type --role textbox --name "Worktrees folder" --text worktrees`, `press --key Enter` and `wait --text "isn't a full path"`. Type a full path to a folder that exists and press Enter: the alert goes away. Start a New Thread: its worktree is at `<folder>/<owner>/<repo>/agent/…`. Settle and remove it: the worktree is gone at once, and its `….removed-…` sibling goes once its files are deleted.

## Gotchas

- Colors only show in the screenshots; look at them.
- The System scheme follows the computer's own setting, which the helper can't change, so switching with it isn't covered.
- Sizes and their order change from run to run, and SQLite overhead shrinks on a restart; assert on the group and table names.
- Only a Glass on the normal home checks harness versions, so Agent harnesses shows none, and no upgrades, in any run here. The tests in `HarnessUpgrades.test.ts` and `HarnessSettings.test.tsx` cover them.
