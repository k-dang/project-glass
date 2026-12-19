# Glass

A desktop work hub for reviewing GitHub pull requests and working with coding agents.

- **Single user**: Kevin is Glass's only user, with one install and no releases. A migration only has to carry his one database forward; backward-compatibility shims and tests for already-run migrations protect nobody.
- **Domain words** come from [`GLOSSARY.md`](GLOSSARY.md); use them in code, UI copy, and specs.
- **Decisions** are recorded in [`docs/adr/`](docs/adr/). Check there before changing a design; when the decision itself changes, edit its ADR in place.

## Effect 4

The repo uses Effect 4, whose APIs differ from the Effect 3 most examples show (`effect/rpc`, `effect/http`, `effect/process` subpaths; `Context.Service`). Read the installed source and its `AGENTS.md` and `ai-docs/` under `node_modules/.pnpm/effect@*/node_modules/effect/` as the truth.

- Expected failures are tagged errors in the error channel; services stay transport-agnostic and RPC handlers stay thin (`apps/server/src/handlers.ts`).
- A write to state that outlives the call goes through `WriteLock.step`. `WriteLock.exclusive` is for reads and external work and provides no `Held`.

## ui-sdk

Before using ui-sdk (`@ui-sdk/react`, `@ui-sdk/core` in `apps/desktop`), read `apps/desktop/node_modules/@ui-sdk/react/docs/llms.txt`. To build a new component, also search `docs/core.md` there by heading, and read `docs/rendering.md` next to it.

- Renderer font sizes come from the theme scale (`text-2xs`, `text-xs`, `text-sm`, …); when none fits, add a `--text-*` token to `@theme inline` in `apps/desktop/src/renderer/styles.css` instead of an arbitrary `text-[Npx]` (`glass/text-sizes` rejects those).
- Build renderer controls from the `components/ui` parts, not raw elements: a pressed control is `Toggle`, a fold is `CollapsibleTrigger`, and a clickable row, card or inline link is `<Button variant="bare">` with its own classes (`glass/shared-buttons` rejects a raw `<button>`).

## Gotchas

- Run `pnpm dev:fake` with `--background`, which keeps its window invisible and unfocused so it never covers Kevin's windows.
- The per-launch secret travels in the `token` query parameter, so request logging stays off (`disableLogger` in `apps/server/src/server.ts`) and HTTP spans redact it (`UrlParams.CurrentRedactedNames` there).
- If a temporary Glass home that you created for a test or demo won't delete (`EBUSY`, `EPERM`), its agent host is probably still running. `removeGlassHome` (`apps/server/test/glassHome.ts`) stops that host, then deletes the folder.

## Tests

- After a change, run `pnpm test --since-last-run` in the app. It misses code that runs in a spawned bundle (`src/agentHost.ts`, the scripted hosts) and files read from disk (`test/recordings/`), so run the full suite for those, and once before you finish.
- Wait on the event, not on time: `until` (`apps/server/test/until.ts`) for a stream, and Testing Library's `waitFor` or the app's `test/eventually.ts` for the DOM or a file. They set the time limit, so don't add your own. Never assert elapsed time, and set product deadlines in success-path tests far above the test timeout.
- When what Glass sends an agent changes, or a pinned agent version moves, re-record with `pnpm --filter @glass/server record:sessions` or `record:runners`. They use Kevin's logins and cost a few cents.
- When the Lead's instructions change, run `/claude-api hillclimb` on `.claude/hillclimb/lead-prompt`, or `pnpm --filter @glass/server eval:lead --variant v<N>` for one round. Both play a real Lead on Kevin's Claude login, so ask first, and only he approves `--approve-harness`. `eval:lead:scripted` checks that the eval itself still works, without a model.
- Vitest shuffles test order. Before calling a failure flaky, rerun with the printed `--sequence.seed`; a test that fails on that seed or alone with `-t` depends on an earlier test, so fix it.
- When a test turns out flaky (fails, then passes on a quick rerun with no code change), skip it so it stops blocking work, put a one-line `// Flaky: <what you saw>` comment above it, and log the sighting in [`docs/flaky-tests.md`](docs/flaky-tests.md).
