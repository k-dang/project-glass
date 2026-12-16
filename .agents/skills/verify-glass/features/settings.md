# Settings: Appearance and Storage

Settings is one page of sections, and each change saves at once. Appearance picks a Color scheme (System, Light or Dark) and a Theme, which repaint the whole window, code and diffs included, and stay after a restart. Its "Show CPU and memory" switch adds live readings to the bottom of the rail, which open a table by process. Storage shows the size of Glass's database, the largest Storage group, and a row for each, largest first, that opens to the tables in it.

Other sections have their own recipes: [GitHub connection](./github-connection.md), [PR list](./pr-list.md) for Followed repositories, [Outside agents](./outside-agents.md), [Schedules](./schedules.md), and [Skill packs](./skill-packs.md).

## Sub-features

- `appearance-theme` changes the Color scheme and Theme and keeps them after a restart.
- `appearance-usage` shows CPU and memory in the rail.
- `storage-groups` shows what the database takes up, by Storage group and table.

## How to get to it (user POV)

- Choose Settings in the left icon rail and scroll to Appearance, or to Storage at the end.

## Driving it with glass-verify

Preconditions: `node $V launch --demo`, doctor, then `node $V seeded`.

1. **Theme (`appearance-theme`).** Choose Settings. `click --role radio --name Dark` and screenshot, then `click --role radio --name Light`, `click --role radio --name Catppuccin`, and screenshot: the window turns pale with purple accents, and both cards are outlined.
2. **CPU and memory (`appearance-usage`).** `click --role switch --name "Show CPU and memory"`, `click --role button --name "Show Glass resource usage"`, and snapshot: `table "Resource usage by process"` lists Main, Renderer and Backend. Screenshot, then `press --key Escape`.
3. **Restart (`appearance-theme`).** `node $V relaunch`, then screenshot: Dashboard opens in the same colors, with the readings still in the rail.
4. **Storage (`storage-groups`).** Choose Settings and `wait --text "on disk"`. `js-click --selector 'button[aria-expanded]' --text Threads`, then `wait --text "thread_turn_part"`: the Threads row has opened to its tables, each with its share and size. `scroll --by 9000` and screenshot.

## Gotchas

- A snapshot doesn't say which radio or switch is on, and can't show colors; look at the screenshots.
- The System scheme follows the computer's own setting, which the helper can't change, so switching with it isn't covered.
- Sizes and their order change from run to run, and SQLite overhead shrinks on a restart; assert on the group and table names.
