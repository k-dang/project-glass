# Glass boundary and wait checks

`pnpm check` runs `glass/architecture`, `glass/backend-restarts`, `glass/effect-concurrency`, `glass/effect-runners`,
`glass/module-casing`, `glass/page-restyles`, `glass/shared-buttons`, `glass/test-waits`, `glass/text-sizes`, and `glass/theme-colors` through the root
Vite+/Oxlint configuration.

## Imports

[architecture.ts](architecture.ts) checks import/export declarations, literal dynamic
imports, import types, TypeScript import-equals, and unshadowed literal `require` calls
(including template literals without substitutions). Oxc Resolver resolves
relative paths, TypeScript `paths` (including the renderer's `@/`), package exports,
and symlinks before checking the destination. Existing paths are canonicalized so
Windows casing differences cannot bypass a boundary. `.js` specifiers resolve TypeScript
source as in the app's bundler configuration.

- Production desktop, server, contracts and plugin code cannot import test fixtures or Gallery.
  The demo launcher can use Glass services. Glass cannot depend on the launcher or its fakes.
- Production renderer code cannot import server, main or preload implementations,
  Electron, or Node builtins (including bare names such as `fs/promises`). Use
  `@glass/contracts` and the renderer RPC client.
- Contracts cannot import anything under `apps/`.
- `apps/server/src/gitEnv.ts` imports nothing at runtime: the verify-glass helper loads it under
  plain Node, which can't resolve the server's extensionless imports.
- Backend production code cannot import the transport entry points listed in
  `entryPoints`, or runtime HTTP/RPC implementations, unless it is a named transport
  owner. This reserves transport imports explicitly rather than treating every Effect
  service or every file in a subdirectory as domain logic.

`transportOwners` in [architecture.ts](architecture.ts) lists the owners. Those missing from `entryPoints`, such as
`LocalAgentHost.ts` and `sandboxCalls.ts`, are adapters that services may call; `HostGlassTools` and `GlassToolRelay`
carry Glass's tool calls between a host's MCP endpoint and the backend's. Other code cannot import
the entry points or socket implementation directly.
`github/GitHubClient.ts` and `HarnessReleases.ts` may import the named outbound Effect HTTP client modules in
`httpClient`, but cannot import inbound routing/server implementations.

External type-only imports remain valid. Runtime RPC schema/error modules (`Rpc`,
`RpcGroup`, `RpcSchema`, `RpcMessage`, `RpcClientError`) and HTTP error/method modules
(`HttpClientError`, `HttpServerError`, `HttpMethod`) remain available, including the
Agent host's protocol definitions. Namespace runtime transport imports are rejected
because they expose implementation APIs too. Effect HTTP, HTTP API, RPC, Node HTTP,
the Node platform's HTTP exports, and `effect/ai`'s `McpServer` and `McpProtocol` are covered;
`effect/ai`'s `Tool`, `Toolkit` and `McpSchema` remain available for tool contracts.

`*.test.*` files and files under `apps/*/test/` or `apps/*/e2e/` may import across
tiers. This preserves fixtures such as `apps/desktop/e2e/glass.ts`.

## Checkout git

[architecture.ts](architecture.ts) also rejects a literal git argument list whose command is `fetch`
or `worktree` (after any leading `--git-dir <path>` or `-C <path>`) in production code under
`apps/server/src/`. Git fails a worktree add or remove that overlaps a fetch or another worktree change
on the same checkout. Only `apps/server/src/checkoutGit.ts` builds these commands. It locks the
checkout for a complete operation, including fetching and creating a worktree together.
`Checkouts.ts` uses the separate `fetchIntoBareClone` operation under its own `repositoryLock`.
The rule checks literal argument lists.

## Write locks

Only `writeLock.ts` can allocate arbitrary semaphores in server code. The rule allows specific
bindings for GitHub requests, PR prefetch, Local skill reads, background job slots and HostLink
connections. Each binding name is allowed once per module.

A write needs a `WriteLock` when it must stay in step with memory, or with a check made just before it. A single
statement or transaction that depends on neither needs no lock, since SQLite already makes it atomic.

`WriteLock.exclusive` is for reads and external work. The rule rejects an `INSERT`, `UPDATE`, `REPLACE` or `DELETE`
written directly inside it. It can't see a write inside a helper, so a helper that writes guarded state should require
`Held`, which only `save` and `apply` provide.

`WriteLock.step` runs a write in phases, all under the lock:

- `check` reads, refuses and calls hosts. Nothing is written yet, so it can be interrupted. If it couldn't, a host
  that never answers would hang a shutdown.
- `save` makes the one durable write, and `apply` updates memory and tells watchers. The two can't be interrupted,
  so memory never lags what was saved.
- `after` does slow follow-up work. If it fails, the save stays, because undoing it could fail too.

## Backend restarts

[backend-restarts.ts](backend-restarts.ts) rejects a `startBackend` call from `apps/server/test/harness.ts`
that passes a Glass home, in tests and app test helpers other than the harness itself. A test that holds the
home can start a second backend on the same data, so it starts through `restartableBackend` instead: that
fixture's `restart` quits the running backend before it starts the next, and every start runs under the
services the first start had, such as a gated `Clock` or `Deadlines` override. Passing `undefined` for the home
stays valid; `startBackend` then makes its own.

## Effect runners

[effect-runners.ts](effect-runners.ts) rejects any reference to `Effect.runFork`, `runPromise`,
`runPromiseExit`, `runSync`, `runSyncExit` and `runCallback` in production code under
`apps/server/src/`, so calls, `pipe(effect, Effect.runPromise)`, named and namespace imports from
`effect/Effect`, local aliases and destructuring declarations are all caught. These run with an empty
context, so their logs go to Effect's console logger instead of the JSON `lineLogger` in
`apps/server/src/wideEvents.ts` and lose the unit's trace ID. The server's stdout is piped into
`backend.log`, so they write the plain-text lines that
[the backend log](../../../docs/adr/0011-the-backend-log-is-one-line-per-unit-of-work.md) doesn't allow. Use
`FiberSet.makeRuntime()` or `makeRuntimePromise()` inside a scope, or `Effect.runForkWith(context)`
with a captured context; the `*With` runners are allowed.

`ManagedRuntime.make` is rejected there too: it builds a second runtime from its own layer, which
lacks the logger and the unit's trace unless it re-provides them, and the server's services all
live in one layer.

The desktop renderer and `apps/desktop/src/main/backend.ts` are outside this rule: their runners
are deliberate bridges from React and Electron. Tests run Effects through `@effect/vitest`.

## Effect concurrency

[effect-concurrency.ts](effect-concurrency.ts) rejects `Effect.forEach`, `all`, `filter`, `partition`,
`validate`, `replicateEffect` and `filterMapEffect` in `apps/server/src/` production code unless an
argument is an object with `concurrency` (inline, spread, or a `const` bound to one). Effect 4 runs these
one item at a time by default, so a call over independent I/O is slow and nothing fails. `{ concurrency: 1 }`
says the order, a lock, or a transaction is intended. The rule does not see independent effects written as
consecutive `yield*` lines.

## Module casing

[module-casing.ts](module-casing.ts) rejects a source file whose name, without its
extension, differs only in case from a sibling's, such as `inbox.ts` beside
`Inbox.tsx`. Linux resolves each import to its own file, but macOS's case-insensitive
file system can load the wrong one, so the renderer build failed only on macOS.

## Shared buttons

[shared-buttons.ts](shared-buttons.ts) rejects a raw `<button>` in renderer code outside
`components/ui/`. Use the part that fits: `Toggle` for a pressed control, `CollapsibleTrigger`
for a fold, otherwise `Button`, so every control carries the same behavior and tooltip.
`variant="bare"` drops Button's look for a clickable row, card or inline link that styles itself. Tests may render raw buttons as fixtures.

## Test waits

[test-waits.ts](test-waits.ts) checks tests and app test/e2e helpers for:

- Direct `vi.waitFor`/`vitest.waitFor` from `vitest`, `vite-plus/test`, or `@effect/vitest`,
  including renamed imports, namespace imports, static property access, and immutable local aliases or
  destructuring. Unshadowed global `vi`/`vitest` are covered too. Diagnostics point to
  that app's `test/eventually.ts`, and desktop DOM tests to Testing Library's `waitFor`.
- Directly awaited/yielded `Effect.sleep` or Node `timers/promises.setTimeout` calls,
  including import/local aliases. These forms sequence work by waiting on time.
- Directly awaited/yielded Promises whose executor only schedules a native/Node
  `setTimeout`, passing its resolver or a zero-argument arrow that only calls that
  resolver. These are recognizable Promise sleeps; event waits with fallback timers
  remain valid.

- An `it.effect` test (including `.skip`, `.only` and `.each`) that starts a live backend: it uses
  `startBackend`, `threadsFixture` or `threadsFixtureWith`, a fixture in the same file whose body sets
  `GLASS_AGENT_HOST_BUNDLE`, or a top-level name in the same file that uses one of those. TestClock
  freezes every wait inside the backend, its retries, timeouts and shutdown, so the test hangs when
  one is needed. Run it with `it.live`, and hold the deadline it waits for on a gate the test opens:
  `gateDeadline`, `withGatedDeadline` or `withSkippableWaits` in `apps/server/test/deadlines.ts`. Fixtures imported from
  another file are seen only through those three names.

The exact files `apps/desktop/test/eventually.ts` and `apps/server/test/eventually.ts`
are exempt: they own the generous polling limit and native polling timer. Scheduled
fake responses, timeout configuration, fake timer advancement and `TestClock.adjust`
remain valid. Forked simulated work may contain sleeps; tests can wait for it to become
stuck and then advance the clock.

These checks prevent the short-default Vitest wait removed from the Review thread tests by
`3511ddf`, without blocking the clock-controlled deadline tests from `86fe313`.
Testing Library's `waitFor` is the desktop DOM tests' wait and is outside this rule; its
generous limit comes from `asyncUtilTimeout` in `apps/desktop/test/domSetup.ts`. It needs a DOM,
so tests in the Node environment use `eventually`.

## Text sizes

[text-sizes.ts](text-sizes.ts) rejects arbitrary font sizes such as `text-[11px]` or
`text-[0.8rem]`, with or without a variant prefix, in any string or template literal under
`apps/desktop/src/renderer/`. Sizes come from the theme scale; a size the scale lacks becomes a
`--text-*` token in `@theme inline` in `apps/desktop/src/renderer/styles.css`.

## Page restyles

[page-restyles.ts](page-restyles.ts) rejects `:has()` on the parent of a `*` or `:not()` selector under
`apps/desktop/src/renderer/`, which makes Chromium restyle the whole page each time any element is inserted.
It checks string and template literals, including the Tailwind variants that compile to such a selector
(`group-has-*`, `has-[…]:*:`), and each CSS file a module imports. It reports a CSS file at its import.
It reads one selector at a time, so it misses a `*` nested in its own block under a `:has()` parent, and CSS
reached only through `@import`.

## Theme colors

[theme-colors.ts](theme-colors.ts) rejects Tailwind palette color classes, such as `text-sky-600` or
`hover:bg-amber-500/10`, in string literals and template text under `apps/desktop/src/renderer/`.
Those colors stay the same in every theme, so a status drawn with one ignores catppuccin's or
linear's own colors. Use the tokens in `styles.css` (`added`, `modified`, `deleted`, `viewed`,
`info`, `destructive`, …), or add a token to every theme and expose it through `@theme inline`.

`components/ui/` (vendored components) and `leadMark.tsx` are exempt: lead colors only tell
Leads apart and mean nothing about status. `white` and `black` overlays are allowed. Arbitrary
values such as `text-[#6251b7]` are outside the rule, so review them by hand.

## Review still required

The rules inspect static imports and local binding syntax, not arbitrary data flow.
Computed module names, user-defined wait wrappers, re-exported test APIs, reassigned
aliases, and composed/piped sleeps need review. Unresolved imports remain the type
checker's responsibility. Vite-only aliases must also be represented in TypeScript
`paths` to participate in this resolver; the current `@/` alias is.
