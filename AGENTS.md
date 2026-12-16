# Glass

A desktop work hub for reviewing GitHub pull requests and working with coding agents.

- **Single user**: Kevin is Glass's only user, with one install and no releases. A migration only has to carry his one database forward; backward-compatibility shims and tests for already-run migrations protect nobody.
- **Domain words** come from [`GLOSSARY.md`](GLOSSARY.md); use them in code, UI copy, and specs.
- **Decisions** are recorded in [`docs/adr/`](docs/adr/). Check there before changing a design; when the decision itself changes, edit its ADR in place.
- **Before you finish**, run `pnpm fix`, then fix what it still reports.

## Effect 4

The repo uses Effect 4, whose APIs differ from the Effect 3 most examples show (`effect/rpc`, `effect/http`, `effect/process` subpaths; `Context.Service`). Read the installed source and its `AGENTS.md` and `ai-docs/` under `node_modules/.pnpm/effect@*/node_modules/effect/` as the truth.

- Expected failures are tagged errors in the error channel; services stay transport-agnostic and RPC handlers stay thin (`apps/server/src/handlers.ts`).
- A write to state that outlives the call goes through `WriteLock.step`. `WriteLock.exclusive` is for reads and external work and provides no `Held`. `glass/architecture` rejects a direct `Semaphore` import in the server.

## ui-sdk

Before using ui-sdk (`@ui-sdk/react`, `@ui-sdk/core` in `apps/desktop`), follow the `ui-sdk` skill if it's installed, and read `apps/desktop/node_modules/@ui-sdk/react/docs/llms.txt`. To build a new component, also search `docs/core.md` there by heading, and read `docs/rendering.md` next to it.

- Renderer font sizes come from the theme scale (`text-2xs`, `text-xs`, `text-sm`, …); when none fits, add a `--text-*` token to `@theme inline` in `apps/desktop/src/renderer/styles.css` instead of an arbitrary `text-[Npx]` (`glass/text-sizes` rejects those).
- Build renderer controls from the `components/ui` parts, not raw elements: a pressed control is `Toggle`, a fold is `CollapsibleTrigger`, and a clickable row, card or inline link is `<Button variant="bare">` with its own classes (`glass/shared-buttons` rejects a raw `<button>`).

## Gotchas

- Run `pnpm dev:fake` with `--background`, which keeps its window invisible and unfocused so it never covers Kevin's windows.
- The per-launch secret travels in the `token` query parameter, so request logging stays off (`disableLogger` in `apps/server/src/server.ts`) and HTTP spans redact it (`UrlParams.CurrentRedactedNames` there).
- The backend and agent host take every `GLASS_` variable out of `process.env` at start (`takeGlassVariables`), so read them through `Config`, and pass a child the ones it needs explicitly.
- When a leftover process holds a folder (`EBUSY`, `EPERM`), run `node .agents/skills/verify-glass/scripts/glass-verify.ts ps` to see what holds it. Tear down a Glass home with `removeGlassHome` from `apps/server/test/glassHome.ts`.

## Tests

- After a change, `vp test run --since-last-run` in the app runs only the test files that import what changed, plus last run's failures. It can't see code that only runs in a spawned bundle (`src/agentHost.ts`, the scripted hosts) or files read from disk (`test/recordings/`): for those, and once before you finish, run the full suite.
- Never wait a fixed time or poll for something to appear; wait on the event. Every wait for a first or matching value on a stream goes through `until` (`apps/server/test/until.ts`), which fails after 20s naming what it waited for and the last value it saw. Don't add your own `Effect.timeout`. No elapsed-time assertions, and product deadlines in success-path tests set far above the test timeout.
- When what Glass sends Claude Code, pi or Codex changes, or a pinned SDK, bundled pi or pinned Codex version moves, recording tests fail until you run `pnpm --filter @glass/server record:sessions [claude|pi|codex] --pi-model <provider/model>` or `pnpm --filter @glass/server record:runners --pi-model <provider/model>`, which use your own logins.
- Vitest shuffles test order. Before calling a failure flaky, rerun with the printed `--sequence.seed`; a test that fails on that seed or alone with `-t` depends on an earlier test, so fix it.
- When a test turns out flaky (fails, then passes on a quick rerun with no code change), skip it so it stops blocking work, put a one-line `// Flaky: <what you saw>` comment above it, and log the sighting in [`docs/flaky-tests.md`](docs/flaky-tests.md).
- Where there is no stream to watch (the DOM, a file on disk), wait with Testing Library's `waitFor` in desktop tests with a DOM, or `eventually` from each app's `test/eventually.ts`; both share `until`'s 20s limit. Don't use `Effect.repeat` on a `Schedule`, which stalls under the `TestClock`.
