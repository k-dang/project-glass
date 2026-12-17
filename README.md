# Glass

TBD

## Layout

| Path                 | What it is                                                                     |
| -------------------- | ------------------------------------------------------------------------------ |
| `apps/desktop`       | Electron app: main, preload, and React renderer, built separately.             |
| `apps/server`        | Effect backend: RPC over WebSocket on `127.0.0.1`, behind a per-launch secret. |
| `packages/contracts` | Effect Schema RPC definitions and errors shared by every app.                  |
| `packages/plugin`    | The types a Plugin implements to add a kind of Sandbox (ADR 0011).             |
| `examples`           | A fake Sandbox provider Plugin and a prompt for writing your own.              |
| `tools/oxlint`       | Lint rules `pnpm check` runs, including Glass's import and test-wait policies. |

## Requirements

Node 24.11+ and pnpm 11, pinned in [`mise.toml`](mise.toml): run `mise install`.

Tooling is [Vite+](https://viteplus.dev) (`vp`), configured in each package's `vite.config.ts`.

Glass signs in to GitHub with `GH_TOKEN`, `GITHUB_TOKEN`, or your GitHub CLI login (`gh auth login`).

Tours, Agent reviews, and Threads use either an authenticated Claude Code CLI or an installed pi CLI.
Threads can also run on a signed-in Codex CLI.
If Glass can't find one on your `PATH`, set its command to the full path under Agent harnesses in Settings, where you can also turn off a harness this device doesn't have.
pi reuses the credentials and model configuration in `~/.pi/agent` (or `PI_CODING_AGENT_DIR`);

## Commands

```sh
mise install         # Node and pnpm at the pinned versions
pnpm install
pnpm dev             # Vite + watch builds + Electron, restarted on main/preload/backend changes
pnpm dev:fake        # pnpm dev on a fake GitHub with demo PRs and model-free Tours, in fresh data
pnpm dev:fake --scenario empty  # ordinary backend, local GitHub and scripted agents, no seeded workspace
pnpm dev:fake --scenario permission  # one Claude Code Thread waiting for approval in Inbox
pnpm start           # build everything and run the app as it ships
pnpm dist            # package an installer into apps/desktop/release
pnpm test            # backend, renderer, and verification helper tests, at once on half the cores each
pnpm test:e2e        # build, then drive the Electron app with Playwright
pnpm gallery:capture [dir] [--only <regex>]  # build, then screenshot and record the accessibility tree of every app state, and record each interaction, on the demo data into .gallery (or dir); --only keeps the matching states and interactions
pnpm gallery:diff <before> <after>  # compare two captures (taken with the same --only) pixel by pixel and tree by tree into .gallery-diff/index.html, with the interaction videos side by side
pnpm gallery:show                   # open the last gallery in your browser
pnpm check           # format check, type-aware lint, and type check
pnpm fix             # apply format and lint fixes
```

Use `--scenario empty` to explore first use without waiting for demo Threads. Open
`https://github.com/octo-org/hello-world/pull/1` in Reviews to try a Tour or Agent review.
Use `--scenario permission` to try a single Permission request. Open **Inbox** and allow or deny
`touch notes.txt`. Allow creates the file in the Thread's disposable worktree. Both scenarios use the
ordinary backend with local services that stay up through Electron rebuilds. Closing dev removes the workspace.

In a demo window click **Demo** near the bottom of the left rail for demo controls. The button shows
how many controls are on.
Toggle **GitHub API offline** to drop requests. Turn it off and click **Try again** in Glass.
Choose **Queue comment on Rate-limit the public API** and reload that PR to see a new comment
from monalisa. The local GitHub adds it on the next online GraphQL request.
**Hold model responses** pauses new scripted Claude, pi and Codex replies, including naming Threads.
Uncheck it to release waiting replies. These settings apply to this workspace and survive Electron
rebuilds. In `everyday`, **Start live Threads** runs once per workspace. Choose **Reset demo…** and confirm to discard changes, clear both controls and reopen
the same scenario without restarting the build watchers. The dev terminal prints the path to the local services log.

The default `pnpm dev:fake` scenario is `everyday`. To explore Leads, open **Threads** and select **Greeter** or **Docs**.
In Greeter, expand a blue **Report** below the Lead’s reply to see what the Thread changed and left unchecked.
Open **background updates** for routine completions and merges, or page through **Needs you** above the composer.
In Docs, choose `docs/` or `guides/` in **Needs you** and check Issue 2 and the guides.md Note.
The window opens on finished history with no Thread running. Start or continue a Thread yourself, or
choose **Start live Threads** in the demo controls to fill the Inbox: waiting Claude Code requests,
outside agent questions, a working Thread, a failed Turn and a Global chat question. Greeter then
reviews the health check PR again after a push and asks you to merge the new Revision.
The demo replies are scripted. Restart the command or reset the demo for fresh data.

On Windows, closing the window of `pnpm start` or the installed app leaves Glass running in the tray,
where **Quit Glass** stops it. `pnpm dev` quits when its window closes.

The backend runs on its own: `GLASS_PORT=4000 GLASS_TOKEN=secret node apps/server/dist/bin.mjs`.

To profile the backend, see the Performance section of the
[`verify-glass` skill](.agents/skills/verify-glass/SKILL.md#performance).

## Storage

The backend keeps the Activity log in `~/.project-glass/glass.db`.
