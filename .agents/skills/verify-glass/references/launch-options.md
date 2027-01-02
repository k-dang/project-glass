# Launch options

Glass is an Electron app (`apps/desktop`) whose window loads its built React renderer (`apps/desktop/dist/renderer`) from `glass://app/index.html` and talks to an Effect backend (`apps/server`) that the main process runs in a `utilityProcess` on a random `127.0.0.1` port.

## Launch

Run from the repo root. First time in a checkout: `mise trust && mise install && pnpm install`.

```sh
V=.agents/skills/verify-glass/scripts/glass-verify.ts
node $V launch                                  # fake GitHub, Agent harnesses off; no model charges
node $V launch --real-agents                    # your Claude Code and pi; may incur charges
node $V launch --github fake --fake-mode 401    # fake GitHub: ok | 401 | 500 | down | busy-500 | lose-draft-replies
node $V launch --no-credentials                 # no token env vars, gh hidden from PATH
node $V launch --github fake --fail-backend-start  # the backend exits as it starts
node $V launch --demo                           # dev:fake --scenario everyday with its live Threads started
                                                # Claude Code runs the pinned claude on a fake Anthropic API
                                                # Codex runs your installed codex on a fake Responses API
node $V launch --demo --scenario empty          # ordinary server, fresh workspace, local providers
node $V launch --demo --scenario permission     # one waiting Claude Code Permission request, after seeded
node $V launch --demo --scale threads=500,turns=40,busy=3   # the everyday demo size
node $V launch --demo --fresh                   # write the demo's history again, not from a saved demo
node $V seeded                                  # wait for a demo's live Threads; prints "Demo ready in …"
```

`launch` rebuilds only the apps (server, desktop) whose sources, config or installed packages changed since `launch` last built them, or whose build output something else has changed since. `--no-build` skips that and uses the checkout's build as it is. It starts Electron with `--remote-debugging-port` and its own `--user-data-dir`. The shared launcher keeps local windows invisible and unfocused. On Linux CI the window paints on the virtual display. `launch` waits for `glass://app/index.html` and a successful backend `/health` response. Demo launches wait for the Dashboard to paint with a connected backend. A fresh everyday demo also waits for its Agent review and To-dos. A demo launch returns before its live Threads are seeded: the everyday requests, the Threads that keep working, the merged PRs and the `busy` Threads, or the permission scenario's request. `seeded` waits until they are, prints the seeding report (everyday's reads "Demo ready in <n> ms from backend connection (…)"), and exits 1 with the seeding error if seeding failed; a failure before the Dashboard paints fails `launch` instead. Run it before relying on that content; `doctor` shows whether seeding is done. Relaunch reuses the same services and home and waits for the renderer to reconnect without requiring the original items. A working Thread may still be active, so `wait` for the UI content you need. It prints `Ready: run <id> ...`; pass `--run <id>` to name the run.

On Windows and macOS the window stays transparent and unfocused, ignores the real mouse and keeps drawing when covered. Wheel scrolls and frame timings still work. On local Linux it stays hidden and draws slowly. Use `screenshot` to see the window.

No agent runs to make the everyday demo's finished history: `demoHistory.ts` plays the demo's scripts. It saves Turns, Updates, Notes, Docs and To-dos through Glass's own services, and writes the other rows, such as Threads and the Agent review, itself. To check agent code, or how Glass creates, settles or reviews with a Thread, use the live Threads, send a message, or run the e2e tests. Later launches, in any checkout on this machine, copy the saved history from `glass-demo-snapshots` in the temp folder until the demo's own code, a migration, or a pinned agent changes. A change to server code doesn't count, so pass `--fresh` after changing one of those services; `pnpm dev:fake` takes it too. `--scale`'s Threads are added after the copy.

See [demo controls](demo-controls.md) for scenario details, retrying requests and resetting the workspace.

Each run is isolated under `.verify/<id>/` (gitignored): its own Electron profile, its own `GLASS_HOME` (so the backend log and data files go to the run, not `~/.project-glass`), its own ports. Several runs can live side by side; then every command needs `--run <id>`.

GitHub defaults to fake. Explicit `--github real` selects live GitHub. With fake GitHub, the backend's `GLASS_GITHUB_API_URL` points at the shared fake in `apps/server/test/fakeGitHub.ts`. It answers `GET /user` as `octocat` (`ok`), HTTP 401, HTTP 500, or a dropped connection (`down`), and `GH_TOKEN` is a dummy. In `ok` mode it also answers the PR list reads (the full read of open PRs, the catch-up search, and checks) with five Needs review PRs (#97–#101, with Passing, Failing, Running, and Unavailable checks), two My PRs (one a draft), and one Reviewing PR per followed repository; a repository named `quiet` has none and one named `busy` supplies 134 Needs review PRs alongside My PRs and Reviewing. `busy-500` answers like `ok` except that every PR list read of the `busy` repository fails with HTTP 500. `lose-draft-replies` carries out each Draft write, then drops the connection instead of replying; everything else answers like `ok`. Listed PRs open into a PR workspace with a one-file diff; `octo-org/glass#101` is the exception, 150 generated files for scroll and memory runs. The Reviewing PR (#94) carries one saved Draft, and the user's own PR #95 has a Review thread, so Drafts, Replies, and submitting a Review run without real GitHub writes. Tours use the shared fake too. That env var is the backend's real GitHub boundary, so everything from the renderer to the HTTP call is production code. Change its answer mid-run with `node $V fake-github <mode>`.

Verify Tours and Agent reviews with `--demo`: they read a checkout, and only the demo workspace’s local GitHub has a git remote. Otherwise every Agent harness is off, to prevent accidental paid calls. See [Tours](../features/tours.md) for the recipe. Choose `--real-agents` explicitly to use your normal Pi configuration and Claude Code installation; this may incur model charges.
