# Settings: sections, Appearance, Fonts, Storage, Local checkouts and Worktrees

Settings lists its sections in a panel, grouped under Code, Agents and Glass, beside the open one; each has its own route, `#/settings/<section>`. Choosing Settings in the rail opens Repositories, or Agent harnesses while one is outdated. Search lists the settings and sections that match; choosing one opens its section, scrolls to the setting and highlights it for a moment. Each change saves at once, and one kept in the backend shows "Saved" in the section's header for a moment. Appearance picks a Color scheme (System, Light or Dark) and a Theme, which repaint the whole window, code and diffs included, and stay after a restart. Its "Show CPU and memory" switch adds live readings along the bottom of the window, under the page, which open a table by process. Fonts picks the text font (Geist or Inter) and the code font (the system's monospace, Geist Mono or JetBrains Mono), which stay the same in every Theme and after a restart. Repositories lists each followed repository and Local checkout once, and gives each Local checkout a Setup command, which runs in every new worktree before the agent starts. A followed repository without one has "Choose folder…", which links a clone of that repository and refuses any other folder. Its Worktrees folder is where new Threads' worktrees go; empty means `<Glass home>/.project-glass/worktrees`. Storage shows the size of Glass's database, the largest Storage group, and a row for each, largest first, that opens to the tables in it.

## Sub-features

- `settings-search` finds a setting by name and takes you to it.
- `appearance-theme` changes the Color scheme and Theme and keeps them after a restart.
- `fonts` changes the text and code fonts and keeps them after a restart.
- `appearance-usage` shows CPU and memory under the page.
- `storage-groups` shows what the database takes up, by Storage group and table.
- `setup-command` runs a command in a new Thread's worktree, live in the transcript.
- `worktrees-folder` makes new Threads' worktrees in a chosen folder and leaves existing ones where they are.

## How to get to it (user POV)

- Choose Settings in the left icon rail, then a section in the panel beside it.

## Driving it with glass-verify

Preconditions: `node $V launch --demo`, doctor, then `node $V seeded`.

1. **Theme (`settings-search`, `appearance-theme`).** Choose Settings, `type --role combobox --name "Search settings" --text "dark theme"`, and snapshot: Color scheme is the only result. `press --key Enter` and screenshot: Appearance opens with Color scheme highlighted. `press --key Escape` in the search box brings the sections back. `click --role radio --name Dark` and screenshot, then `click --role radio --name Light`, `click --role radio --name Catppuccin`, and screenshot: the window turns pale with purple accents, and both cards are outlined.
2. **Fonts (`fonts`).** Choose Fonts, `click --role radio --name Inter`, wait a second, `click --role radio --name "JetBrains Mono"`, and screenshot: text changes from Geist to Inter, both cards are outlined, and the other samples keep their own fonts.
3. **CPU and memory (`appearance-usage`).** Choose Appearance, `click --role switch --name "Show CPU and memory"`, `click --role button --name "Show Glass resource usage"`, and snapshot: `table "Resource usage by process"` lists Main, Renderer and Backend. Screenshot, then `press --key Escape`.
4. **Restart (`appearance-theme`, `fonts`).** `node $V relaunch`, then screenshot: Dashboard opens in the same colors and fonts, with the readings still under the page.
5. **Storage (`storage-groups`).** Choose Settings, then Storage, and `wait --text "on disk"`. `js-click --selector 'button[aria-expanded]' --text Threads`, then `wait --text "thread_turn_part"`: the Threads row has opened to its tables, each with its share and size. Screenshot.
6. **Setup command (`setup-command`).** Choose Settings, then `type --role textbox --name "Setup command for octo-org/hello-world" --text "echo no lockfile & exit 1"` and `press --key Enter`. Start a New Thread and `wait --text "failed with exit code 1"`: the red line stays open on `no lockfile` above the agent's reply, before and after the Turn finishes. Use a command that prints for a few seconds to see it run, then stop the Turn: the line goes away.
7. **Worktrees folder (`worktrees-folder`).** Choose Settings, `type --role textbox --name "Worktrees folder" --text worktrees`, `press --key Enter` and `wait --text "isn't a full path"`. Type a full path to a folder that exists and press Enter: the alert goes away. Start a New Thread: its worktree is at `<folder>/<owner>/<repo>/agent/…`. Settle and remove it: the worktree is gone at once, and its `….removed-…` sibling goes once its files are deleted.

## Gotchas

- Colors only show in the screenshots; look at them.
- A click during the 200 ms cross-fade after a Color scheme, Theme or font change is lost. Wait a second between choices, and before a screenshot.
- The System scheme follows the computer's own setting, which the helper can't change, so switching with it isn't covered.
- Sizes and their order change from run to run, and SQLite overhead shrinks on a restart; assert on the group and table names.
- Only a Glass on the normal home checks harness versions, so Agent harnesses shows none, and no upgrades, in any run here. The tests in `HarnessUpgrades.test.ts` and `HarnessSettings.test.tsx` cover them.
