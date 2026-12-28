# Glass

A desktop work hub for reviewing GitHub pull requests and working with coding agents.

- **Single user**: Kevin is Glass's only user, with one install and no releases. A migration only has to carry his one database forward; backward-compatibility shims and tests for already-run migrations protect nobody.
- **Domain words** come from [`GLOSSARY.md`](GLOSSARY.md); use them in code, UI copy, and specs.
- **Decisions** are recorded in [`docs/adr/`](docs/adr/). Check there before changing a design. Edit an ADR in place only when the decision itself changes; new behavior doesn't belong in one. Follow the format in [`docs/README.md`](docs/README.md#writing-an-adr), even when a skill gives another.
- **How the parts work** is drawn in [`docs/architecture.md`](docs/architecture.md). When you move a box or an arrow in one of its pictures, update it in the same PR.

## Comments

- Write a `// WARNING:` only when a reasonable-looking edit would silently cause a security hole, data loss or a race, or break a platform workaround, and no name, type or test already prevents it. Say what goes wrong. Otherwise leave the comment out: put the meaning in the code and the reason in the PR.

## Effect 4

The repo uses Effect 4, whose APIs differ from the Effect 3 most examples show (`effect/rpc`, `effect/http`, `effect/process` subpaths; `Context.Service`). Read the installed source and its `AGENTS.md` and `ai-docs/` under `node_modules/.pnpm/effect@*/node_modules/effect/` as the truth.

- Expected failures are tagged errors in the error channel; services stay transport-agnostic and RPC handlers stay thin (`apps/server/src/handlers.ts`).

## ui-sdk

Before using ui-sdk (`@ui-sdk/react`, `@ui-sdk/core` in `apps/desktop`), read `apps/desktop/node_modules/@ui-sdk/react/docs/llms.txt`. To build a new component, also search `docs/core.md` there by heading, and read `docs/rendering.md` next to it.

- Renderer font sizes come from the theme scale (`text-2xs`, `text-xs`, `text-sm`, …); when none fits, add a `--text-*` token to `@theme inline` in `apps/desktop/src/renderer/styles.css` instead of an arbitrary `text-[Npx]` (`glass/text-sizes` rejects those).
- Build renderer controls from the `components/ui` parts, not raw elements: a pressed control is `Toggle`, a fold is `CollapsibleTrigger`, and a clickable row, card or inline link is `<Button variant="bare">` with its own classes (`glass/shared-buttons` rejects a raw `<button>`).
- Don't put `:has()` on the parent of a `*` or `:not()` selector: Chromium then restyles the whole page each time any element is inserted. Tailwind's `group-has-*` compiles to that (`glass/group-has` rejects it). Style from a prop or an `in-*` variant, or add a flat `@custom-variant` like `row-action-focused` in `styles.css`.

## Gotchas

- Run `pnpm dev:fake` with `--background`, which keeps its window invisible and unfocused so it never covers Kevin's windows.
- The per-launch secret travels in the `token` query parameter, so request logging stays off (`disableLogger` in `apps/server/src/server.ts`), HTTP spans redact it (`UrlParams.CurrentRedactedNames` there), and `hideFromLog` (`apps/server/src/logSecrets.ts`) replaces it in `backend.log`. Pass any new credential that an error message could carry to `hideFromLog` too.
- If a temporary Glass home that you created for a test or demo won't delete (`EBUSY`, `EPERM`), its agent host is probably still running. `removeGlassHome` (`apps/server/test/glassHome.ts`) stops that host, then deletes the folder.

## Tests

- After a change, run the test files that cover it, or `pnpm test --since-last-run` in the app when you can't name them, then `pnpm check`, which includes the type check. CI runs the full suites and all of e2e on every PR, so leave those to it.
- When you change a flow or wording that an e2e test covers (`apps/desktop/e2e/`), run that one file: `pnpm test:e2e e2e/review.test.ts`, which builds first.
- Run an app's full suite locally only for what CI or `--since-last-run` misses: code that runs in a spawned bundle (`src/agentHost.ts`, the scripted hosts), files read from disk (`test/recordings/`), and Windows-specific behavior such as paths, processes and file locks, since CI runs on Linux.
- Pass test arguments without `--`: `pnpm --filter @glass/server test src/Threads.test.ts`. After a `--`, Vitest ignores the file and flags and runs the whole suite.
- Wait on the event, not on time: `until` (`apps/server/test/until.ts`) for a stream, and Testing Library's `waitFor` or the app's `test/eventually.ts` for the DOM or a file. They set the time limit, so don't add your own. Never assert elapsed time, and set product deadlines in success-path tests far above the test timeout.
- When what Glass sends an agent changes, or a pinned agent version moves, re-record with `pnpm --filter @glass/server record:sessions` or `record:runners`. They use Kevin's logins and cost a few cents.
- Vitest shuffles test order. Before calling a failure flaky, rerun with the printed `--sequence.seed`; a test that fails on that seed or alone with `-t` depends on an earlier test, so fix it.
- Server test files share worker processes, so module state outlives a file. Undo what a test changes. `vi.stubEnv` is undone for you (`apps/server/test/restoreEnv.ts`). In a shared test helper, a top-level `afterEach` registers only for the first file that imports it, so put it in a setup file.
- When a test turns out flaky (fails, then passes on a quick rerun with no code change), skip it so it stops blocking work, put a one-line `// Flaky: <what you saw>` comment above it, and list it in [`docs/flaky-tests.md`](docs/flaky-tests.md).
