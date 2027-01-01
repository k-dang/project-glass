---
name: verify-glass
description: Verify user-visible Glass behavior or reproduce a bug end to end in an isolated Electron window. Drive the UI, capture screenshots and logs, or check the standalone backend's HTTP surface.
---

# Verify Glass

Read the [feature index](features/README.md) and follow the matching recipe for setup, actions and expected evidence. For [standalone backend access](features/backend-access.md), follow that recipe directly.

## Choose a run

Run from the repo root with dependencies installed. In PowerShell set `$V = ".agents/skills/verify-glass/scripts/glass-verify.ts"`. In Bash use the assignment below.

```sh
V=.agents/skills/verify-glass/scripts/glass-verify.ts
node $V help
```

Choose one launch for the recipe. Never pipe `launch` on Windows. Detached processes can hold the pipe open.

- `node $V launch` starts with fake GitHub and every Agent harness disabled. Use it for ordinary PR flows and GitHub failures.
- `node $V launch --demo` provides local GitHub, git remotes and scripted model responses. Use it for Threads, Tours and Agent reviews. Run `node $V seeded` before relying on live Threads or requests. The Dashboard can paint while seeding is underway.
- Add `--scenario empty` to a demo for first use or `--scenario permission` for a waiting Permission request. See [demo controls](references/demo-controls.md) for offline retries, comments, holding replies and resetting state.

Keep GitHub and providers local unless explicitly authorized. `--github real` can write to live GitHub despite the isolated home. `--real-agents` can incur charges. See [launch options](references/launch-options.md) for setup, fake data, credentials and failure modes.

Save the run ID. Pass `--run <id>` to each command when several runs exist. Only drive a run you launched. Its window stays invisible. Check `node $V doctor` before driving. After changing code, launch a fresh run. `relaunch` preserves the original build and workspace.

## Drive and capture proof

Use the window for the entire user action. Never call `window.glass` or the backend to create the state you're verifying. For example, starting on Dashboard with no PR open, inspect the snapshot before choosing Reviews.

```sh
node $V run - <<'STEPS'
snapshot before
screenshot before
click --role link --name Reviews
wait --text "My PRs"
snapshot after
screenshot after
STEPS
```

`run` stops at the first failed step and saves what the window showed. Prefer it to chaining commands with `;`, where later steps run against the wrong screen. In PowerShell, write the steps to a file and pass its path. Any step also works alone, as `node $V <step>`.

- Target controls by accessible role and name from the snapshot. Avoid coordinates. `click`, `hover` and `type` act at once, so wait for a control that is still loading. After an RPC, wait for the resulting visible text, matching rendered capitalization, or for a control with `wait --role <role> --name <name>`.
- For a [Browser pane](features/browser-pane.md), add `--pane` to `snapshot`, `click`, `type` or `wait`. For a folder picker, follow [Linking a Local checkout](references/local-checkout.md).
- Capture each relevant state and inspect every screenshot. Check layout, copy and selected controls. Snapshots can omit radio and switch state.
- Confirm side effects in the logs. Use `fake-github.log` for ordinary fake GitHub requests and `services.log` for demo services. Report synthetic results as such. They cannot establish live authentication or model quality.

## Finish every run

Run `node $V stop --run <id>` even after a partial launch failure. Check that the backend port closed. Evidence survives under `.verify/<id>/evidence/`. Use `node $V list` to check remaining runs. Never kill Electron by name.

Report the entry point, run ID, observed result and evidence paths. Embed the screenshots that show the result as `![what it shows](<full path>)`, so they appear in the reply, and give the full path of any others. For anything skipped or blocked, include the attempted command and missing precondition. See [troubleshooting](references/troubleshooting.md) for failed checks, stuck processes and platform quirks.
