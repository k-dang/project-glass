# Glass

A desktop work hub for reviewing GitHub pull requests and working with coding agents.

[`docs/`](docs/README.md) draws how the parts fit together and records why they were built this way.

## Layout

| Path                 | What it is                                                                     |
| -------------------- | ------------------------------------------------------------------------------ |
| `apps/cli`           | The `glass` command for working with the running app as its owner.             |
| `apps/desktop`       | Electron app: main, preload, and React renderer, built separately.             |
| `apps/server`        | Effect backend: RPC over WebSocket on `127.0.0.1`, behind a per-launch secret. |
| `apps/evals`         | Evals of the prompts Glass gives its agents, run on real models.               |
| `apps/gallery`       | Screenshots every app state into one page, and compares two captures.          |
| `packages/contracts` | Effect Schema RPC definitions and errors shared by every app.                  |
| `packages/plugin`    | The types a Plugin implements to add a kind of Sandbox.                        |
| `examples`           | Sandbox provider Plugins and a prompt for writing your own.                    |
| `tools/oxlint`       | Lint rules `pnpm check` runs, including Glass's import and test-wait policies. |
| `tools/tla`          | The runner for the TLA+ models the `verify-*` skills keep.                     |

## Requirements

Node 24.11+ and pnpm 11, pinned in [`mise.toml`](mise.toml): run `mise install`.

Tooling is [Vite+](https://viteplus.dev) (`vp`), configured in each package's `vite.config.ts`.
`pnpm check` and `pnpm fix` run it through [`effect-tsgo`](https://github.com/Effect-TS/tsgo), which adds Effect's type-aware lint rules; plain `vp check` doesn't know them and fails.

Glass signs in to GitHub with `GH_TOKEN`, `GITHUB_TOKEN`, or your GitHub CLI login (`gh auth login`).

Tours, Agent reviews, and Threads use an authenticated Claude Code CLI, an installed pi CLI, or a signed-in Codex CLI.
Tours and questions about a line need Codex 0.177.3 or later, the first Glass has checked it can keep to reading the PR's files.
If Glass can't find one on your `PATH`, set its command to the full path under Agent harnesses in Settings, where you can also turn off a harness this device doesn't have.
pi reuses the credentials and model configuration in `~/.pi/agent` (or `PI_CODING_AGENT_DIR`).

## Docker cloud sandbox for T3 Code

To run T3 Code threads on Glass in a [Docker cloud sandbox](https://docs.docker.com/sandboxes-cli/cloud/), store a
GitHub token limited to this repository and sign in to Claude, then create the sandbox and set it up:

```sh
sbx --cloud secret set github --sandbox glass-box
sbx --cloud secret set anthropic --oauth
sbx --cloud create --name glass-box --type medium --ttl 1h --on-timeout stop claude
sbx --cloud exec glass-box git clone https://github.com/k-dang/project-glass.git
sbx --cloud exec glass-box project-glass/scripts/docker-sandbox-t3code-setup.sh
```

[`scripts/docker-sandbox-t3code-setup.sh`](scripts/docker-sandbox-t3code-setup.sh) installs mise, Node, pnpm,
Electron's libraries and the T3 Code server. Your cloud network policy has to allow `deb.debian.org:80`, `dhi.io:80`,
and on port 443 `registry.npmjs.org`, `nodejs.org`, `github.com`, `api.github.com`,
`release-assets.githubusercontent.com` and Claude's hosts.

Then run `sbx --cloud setup ssh` and add `<sandbox-id>@sbx_cloud` to T3 Code as an SSH environment, with
`/home/agent/workspace/project-glass` as the project. `sbx --cloud ls` shows the ID.

## instabox machine for T3 Code

To run T3 Code threads on Glass in an [instabox](https://instabox.sh) machine, install its CLI and sign in with
`npx instabox@latest`. Save a GitHub token limited to this repository and the token `claude setup-token` prints, then
create the machine and set it up:

```sh
instabox secrets set GH_TOKEN --host api.github.com --host github.com
instabox secrets set CLAUDE_CODE_OAUTH_TOKEN --host api.anthropic.com
instabox create --name glass-box --no-vault --secrets GH_TOKEN,CLAUDE_CODE_OAUTH_TOKEN
instabox exec glass-box -- "git clone https://github.com/k-dang/project-glass.git /data/workspace/project-glass"
instabox exec --timeout 600 glass-box -- "cd /data/workspace/project-glass && scripts/instabox-t3code-setup.sh"
```

[`scripts/instabox-t3code-setup.sh`](scripts/instabox-t3code-setup.sh) installs mise, Node, pnpm, Electron's libraries
and the T3 Code server. The machine holds only placeholders for the two tokens; instabox's proxy adds the real ones to
requests to those hosts.

Then add the output of `instabox ssh-config glass-box` to `~/.ssh/config`, below this line, which renews its one-hour
certificate on each connection:

```
Match originalhost instabox-glass-box exec "instabox ssh-cert glass-box"
```

Add `instabox-glass-box` to T3 Code as an SSH environment, leaving the user and port empty, with
`/data/workspace/project-glass` as the project. The raw `ssh.instabox.sh` address skips the certificate, so T3 Code
asks for a password that doesn't exist.

## Commands

```sh
mise install         # Node and pnpm at the pinned versions
pnpm install
pnpm dev             # Vite + watch builds + Electron, restarted on main/preload/backend changes
pnpm dev:fake        # pnpm dev on a local GitHub with scripted agents, in fresh data with no seeded workspace
pnpm dev:fake --scenario everyday  # seeded with demo PRs, model-free Tours, Threads and Leads
pnpm dev:fake --scenario permission  # one Claude Code Thread waiting for approval
pnpm start           # build everything and run the app as it ships
pnpm dist            # package an installer into apps/desktop/release
pnpm test            # backend and renderer tests, at once on a quarter of the cores each
pnpm test:e2e        # build, then drive the Electron app with Playwright
pnpm gallery:capture [dir] [--only <regex>]  # build, then screenshot and record the accessibility tree of every app state, and record each interaction, on the demo data into .gallery (or dir); --only keeps the matching states and interactions
pnpm gallery:diff <before> <after>  # compare two captures (taken with the same --only) pixel by pixel and tree by tree into .gallery-diff/index.html, with the interaction videos side by side
pnpm gallery:show                   # open the last gallery in your browser
pnpm check           # format check, type-aware lint, and type check
pnpm fix             # apply format and lint fixes
```

The default `pnpm dev:fake` scenario is `empty`, which opens on first use without waiting for demo Threads. Open
`https://github.com/octo-org/hello-world/pull/1` in Reviews to try a Tour or Agent review.
Use `--scenario permission` to try a single Permission request. Open its Thread and allow or deny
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

Use `--scenario everyday` for a seeded workspace. Its first launch, and the first after the demo data changes, takes longer while it seeds. To explore Leads, open **Threads** and select **Greeter** or **Docs**.
Open **background updates** for routine completions and merges, or page through **Needs you** above the composer.
In Docs, choose `docs/` or `guides/` in **Needs you** and watch the Lead start the next Thread, then check the guides.md Note.
The window opens on finished history with no Thread running. Start or continue a Thread yourself, or
choose **Start live Threads** in the demo controls for waiting Claude Code requests,
outside agent questions in the Inbox, a working Thread, a failed Turn and a Global chat question.
The demo replies are scripted. Restart the command or reset the demo for fresh data.

On Windows, closing the window of `pnpm start` or the installed app leaves Glass running in the tray,
where **Quit Glass** stops it. `pnpm dev` quits when its window closes.

The backend runs on its own: `GLASS_PORT=4000 GLASS_TOKEN=secret node apps/server/dist/bin.mjs`.

To profile the backend, see the [backend tracing guide](.agents/skills/profile-glass/references/tracing.md).

## Command line

Run `pnpm start` to build and open Glass. In a second terminal, try `pnpm glass status`
or `pnpm glass --help` from this repository. On Windows the CLI also works while Glass is
in the tray. Quitting Glass stops the backend. For an isolated instance, set `GLASS_HOME`
to the same directory in both terminals.

To use `glass` in any checkout, run `npm install --global --install-links ./apps/cli` after
the build. This copies the bundled command into npm's global prefix. Repeat after rebuilding
to update it.

```powershell
glass inbox
glass prs
glass pr show 42                         # infer the repository from this checkout
glass pr review "owner/repo#42"          # start a private Agent review
glass queue
glass todos
glass activity --limit 10 --json

glass thread list
$threadId = glass thread start "Explain the failing test" --harness codex
glass thread wait $threadId --json
glass thread show $threadId
glass thread send $threadId "Run it again" --wait
```

- Use `--repo owner/repo` (`-R`) outside a checkout, or to override the inferred GitHub
  remote. PR commands also take a GitHub URL or `owner/repo#number`.
- `thread start` prints the new Thread ID. It uses the Local checkout linked in Glass,
  the repository's default branch and Claude Code. Use `--base` or `--harness` to override
  those defaults. Pass `-` as the message to read stdin for `start` or `send`.
- `--wait` on either command waits until work finishes or needs your input. Ctrl+C ends
  the wait. `thread stop` stops the current Turn and leaves queued messages in place.
- Use `--json` for one JSON result on stdout. Exit code 1 means the command failed and
  2 means a usage error. A successful wait reports the Turn outcome in `turn.ended.ending`
  or signals a pending request with `waiting`.

The CLI acts **as you**. Any process that can read `~/.project-glass/cli.json` while
Glass is running can use the same owner RPCs. Keep this file private. Give outside agents
their own MCP credentials.

Run `pnpm --filter @glass/server test src/cli.test.ts` for the CLI integration tests.
They use temporary Glass homes, a local GitHub fixture and a scripted agent host.

## Storage

Glass keeps its data in `~/.project-glass`, with its database in `glass.db`.
