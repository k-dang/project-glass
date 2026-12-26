# Troubleshooting a run

## Doctor

```sh
node $V doctor
```

Read-only. Checks an Electron process serves the run's CDP port, that port belongs to our Electron (prints its version), the window shows the built renderer and its renderer answers, the backend answers `/health` with the run's secret, the folder picker answers `choose-folder`, the helper-owned fake GitHub and the span receiver are up, and the run's server and desktop builds match the checkout's current sources. For `--demo`, it checks the local services process, reports whether the live Threads are seeded or still seeding (a seeding failure is a `FAIL`), and labels agents as local fakes; local fake model APIs answer the pinned real Claude Code and pi, and your installed Codex. Exit code 1 on any `FAIL`. Run it first whenever anything looks off; a build `FAIL` means the sources changed since launch, or `--no-build` used an out-of-date build: start a fresh run without `--no-build`. Relaunch keeps the existing demo services.

For anything not covered, `node $V doctor` prints the CDP port; `http://127.0.0.1:<port>/json/list` gives the page's WebSocket URL for raw CDP.

## Cleanup

```sh
node $V stop        # or: node $V stop --run <id>
node $V list        # runs that still have live state
node $V ps          # this checkout's node and Electron processes
```

`stop` requests app shutdown with CDP `Browser.close` without waiting for a protocol reply. It waits for the CDP port to close and the Electron process to exit. When the verification preload cannot confirm a normal quit, including during an in-app relaunch, it follows replacement windows until the port stays closed for 2s. After 15s it falls back to killing the tree of whichever process serves that port, and if Glass still runs it fails and keeps the run state. Otherwise it kills the run's fake GitHub, span receiver and Pi provider, reports whether the backend port closed, copies logs into `evidence/`, and deletes `.verify/<id>/state/`. Evidence survives. Never kill `electron.exe` by name: the user may have their own Glass or another Electron app running. Delete `.verify/<id>/` yourself only once the proof is no longer needed.

If `launch` fails midway, still run `stop --run <id>` so a half-started Electron doesn't linger.

`ps` lists every node and Electron process whose command line points into this checkout, from any run, test, gallery capture or `pnpm dev`, and tags a live run's Electron and fake GitHub with its id. Use it to find what holds a folder (`EBUSY`, `EPERM`) rather than listing processes yourself. A tagged process goes with `stop --run <id>`. An agent host that Glass has forgotten stops itself within a minute (`apps/server/src/agentHost/forgotten.ts`).

## Gotchas

- `launch` keeps a private copy of the built app under `state/apps/`. Rebuilding the checkout leaves running sessions alone. `relaunch` keeps that copy. To try new code, start a fresh run.
- Never pipe `launch` (`| tail`, `| grep`): on Windows the detached app and fake GitHub inherit the pipe, so the pipeline never ends even though `launch` returned. Run it bare or redirect to a file.
- Don't drive the user's own Glass window; it has no debug port anyway. Only drive runs `launch` started.
- `--no-credentials` hides every PATH directory containing `gh`; anything else in those directories is hidden from the app too.
- `wait --text` matches text as rendered, so a heading styled in capitals (such as a Tour overview's `WHERE TO LOOK FIRST`) needs the capitals; a region's accessible name (such as `Saved Tour`) isn't text at all, so use `wait --role region --name "Saved Tour"`.
- On Windows, run the helper from Git Bash or PowerShell with `node`; it does not depend on a shell. In Git Bash, put `MSYS_NO_PATHCONV=1` before a command with `--text` that starts with `/`, such as `/team:architect`, or it becomes a Windows path.
- A `snapshot` doesn't say which radio or switch is on; look at a screenshot.
