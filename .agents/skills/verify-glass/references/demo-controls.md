# Demo controls

`launch --demo` defaults to `everyday`; `pnpm dev:fake` defaults to `empty`. Choose `empty` for a first-use workspace with no seeded Threads, Leads or Review queue. Try `https://github.com/octo-org/hello-world/pull/1` in Reviews. Choose `permission` for one Claude Code Thread waiting to run `touch notes.txt`. All three run the ordinary backend with a separate local GitHub and scripted providers. `relaunch` preserves the workspace and services. `stop` removes both. Only everyday supports scale. Omit GitHub, credential and real-agent overrides for all three.

After a demo launch is ready, use `node $V fake-github down --run <id>` to drop local GitHub
requests and `fake-github ok` to reconnect. Click **Try again** in Glass. Check the failed request
and successful retry in `.verify/<id>/evidence/services.log`. Demos support `ok` and `down` for connectivity.
Use `fake-github comment` to queue a comment on **Rate-limit the public API** for the next online
GraphQL request. Reload the PR to see it. See [Submitting a Review](../features/submit-review.md).
Use `fake-github push` to queue its author's rebase onto a moved `main` with one fixed line in `bucket.ts`.
See [Since you looked](../features/changed-files.md).
Use `fake-model hold` before a Turn and wait for "Holding a model response" in that log.
`fake-model release` lets pending Claude Code, pi and Codex replies finish. The hold also affects naming Threads.
Both controls survive relaunch. Check them with `doctor`. Dev exposes the same controls in the
**Demo** menu in its left rail. `pnpm dev:fake --scenario everyday` opens without live Threads; its **Start live Threads** control runs the setup a demo launch runs.

Use `relaunch` to keep edits, permission decisions and controls. Use `reset --run <id>` to
discard them and reopen the original demo scenario and scale with the existing build. Evidence
stays under the same run ID. Each reset archives the Electron and backend logs under
`evidence/before-reset-<launch timestamp>/`. To change scenarios, launch a separate run.
