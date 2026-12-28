import * as NodeServices from "@effect/platform-node/NodeServices"
import { assert, it } from "@effect/vitest"
import { type AgentHarness, UpgradeFailed, UpgradeIdle } from "@glass/contracts"
import { Context, Effect, Layer, Predicate } from "effect"
import { FetchHttpClient } from "effect/http"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { enabledWith, fixedSettings } from "../test/fixedSettings"
import { isolatedHome } from "../test/harness"
import { realHome } from "../test/isolateHome"
import { testConfig } from "../test/testConfig"
import { until } from "../test/until"
import { HarnessUpgrades } from "./HarnessUpgrades"
import { Threads } from "./Threads"

const latest = new Map(
  Object.entries({
    "https://downloads.claude.ai/claude-code-releases/latest": "2.1.358\n",
    "https://pi.dev/api/latest-version": JSON.stringify({ ok: true, version: "1.12.0" }),
    "https://releases.openai.com/codex/channels/latest": JSON.stringify({
      assets: [{ name: "codex-0.1.0" }],
      tag_name: "rust-v0.180.0",
    }),
  }),
)

const releaseServer: typeof globalThis.fetch = (input) =>
  Promise.resolve(new Response(latest.get(input instanceof Request ? input.url : String(input))))

const start = Effect.fnUntraced(function* (
  scripts: Partial<Record<AgentHarness, { readonly version: string; readonly upgrade?: string }>>,
  glassHome = realHome(),
) {
  const home = yield* isolatedHome
  const refreshed: Array<AgentHarness> = []

  const commands = Object.fromEntries(
    Object.entries(scripts).map(([harness, { version, upgrade = "" }]) => {
      const command = join(home, `${harness}.cjs`)
      const installed = join(home, `${harness}.version`)
      writeFileSync(installed, version)
      writeFileSync(
        command,
        `const fs = require("node:fs")
const installed = ${JSON.stringify(installed)}
const args = process.argv.slice(2).join(" ")
if (args === "--version") console.log("cli " + fs.readFileSync(installed, "utf8"))
else { ${upgrade} }
`,
      )

      return [harness, command]
    }),
  )

  const context = yield* Layer.build(
    HarnessUpgrades.layer.pipe(
      Layer.provide(fixedSettings(enabledWith(commands))),
      Layer.provide(
        Layer.mock(Threads)({
          refreshHarness: (harness) => Effect.sync(() => void refreshed.push(harness)),
        }),
      ),
      Layer.provide(testConfig({ GLASS_TOKEN: "unused", GLASS_HOME: glassHome })),
      Layer.provide(NodeServices.layer),
      Layer.provide(Layer.succeed(FetchHttpClient.Fetch, releaseServer)),
    ),
  )

  return { upgrades: Context.get(context, HarnessUpgrades), refreshed, home }
})

const idle = UpgradeIdle.make({})

it.live("reads each enabled harness's installed and latest versions", () =>
  Effect.gen(function* () {
    const { upgrades } = yield* start({
      "claude-code": { version: "2.1.90" },
      codex: { version: "0.180.0" },
    })

    const versions = yield* until(
      upgrades.versions,
      (all) => all["claude-code"] !== undefined && all.codex !== undefined,
    )

    assert.deepStrictEqual(versions, {
      "claude-code": { installed: "2.1.90", latest: "2.1.358", upgrade: idle },
      codex: { installed: "0.180.0", latest: "0.180.0", upgrade: idle },
    })
  }).pipe(Effect.scoped),
)

it.live("leaves the harnesses alone in a Glass with its own home", () =>
  Effect.gen(function* () {
    const { upgrades } = yield* start({ pi: { version: "1.11.0" } }, yield* isolatedHome)

    yield* upgrades.check("pi")

    assert.deepStrictEqual(yield* until(upgrades.versions, () => true), {})
  }).pipe(Effect.scoped),
)

it.live("upgrades with the harness's own updater, then lists its models again", () =>
  Effect.gen(function* () {
    const { upgrades, refreshed } = yield* start({
      pi: {
        version: "1.11.0",
        upgrade: `if (args === "update --self") fs.writeFileSync(installed, "1.12.0")`,
      },
    })

    yield* until(upgrades.versions, ({ pi }) => pi?.installed === "1.11.0")
    yield* upgrades.upgrade("pi")
    yield* until(upgrades.versions, ({ pi }) => Predicate.isTagged(pi?.upgrade, "Upgrading"))

    const { pi } = yield* until(upgrades.versions, (all) =>
      Predicate.isTagged(all.pi?.upgrade, "Idle"),
    )

    assert.deepStrictEqual(pi, { installed: "1.12.0", latest: "1.12.0", upgrade: idle })
    assert.deepStrictEqual(refreshed, ["pi"])
  }).pipe(Effect.scoped),
)

it.live("counts an upgrade that lands as done even when the updater exits with an error", () =>
  Effect.gen(function* () {
    const { upgrades, refreshed } = yield* start({
      pi: {
        version: "1.11.0",
        upgrade: `fs.writeFileSync(installed, "1.12.0"); process.exitCode = 1`,
      },
    })

    yield* until(upgrades.versions, ({ pi }) => pi !== undefined)
    yield* upgrades.upgrade("pi")

    const { pi } = yield* until(
      upgrades.versions,
      (all) => refreshed.length > 0 && !Predicate.isTagged(all.pi?.upgrade, "Upgrading"),
    )

    assert.deepStrictEqual(pi, { installed: "1.12.0", latest: "1.12.0", upgrade: idle })
  }).pipe(Effect.scoped),
)

it.live("forgets a failed upgrade once the harness is upgraded outside Glass", () =>
  Effect.gen(function* () {
    const { upgrades, home } = yield* start({
      codex: { version: "0.179.0", upgrade: `console.log("Disk is full")` },
    })

    yield* until(upgrades.versions, ({ codex }) => codex !== undefined)
    yield* upgrades.upgrade("codex")
    yield* until(upgrades.versions, ({ codex }) => Predicate.isTagged(codex?.upgrade, "Failed"))

    writeFileSync(join(home, "codex.version"), "0.180.0")
    yield* upgrades.check("codex")

    const { codex } = yield* until(upgrades.versions, () => true)

    assert.deepStrictEqual(codex, { installed: "0.180.0", latest: "0.180.0", upgrade: idle })
  }).pipe(Effect.scoped),
)

for (const [updater, upgrade, installed] of [
  [
    "fails",
    `console.error("Downloading\\n\\u001b[31mDisk is full\\u001b[0m\\n"); process.exitCode = 1`,
    "0.179.0",
  ],
  ["exits cleanly but leaves the old version", `console.log("Disk is full")`, "0.179.0"],
  [
    "exits cleanly but leaves a broken command",
    `fs.rmSync(installed); console.log("Disk is full")`,
    null,
  ],
] as const)
  it.live(`says why when the updater ${updater}`, () =>
    Effect.gen(function* () {
      const { upgrades } = yield* start({ codex: { version: "0.179.0", upgrade } })

      yield* until(upgrades.versions, ({ codex }) => codex !== undefined)
      yield* upgrades.upgrade("codex")

      const { codex } = yield* until(upgrades.versions, (all) =>
        Predicate.isTagged(all.codex?.upgrade, "Failed"),
      )

      assert.deepStrictEqual(codex, {
        installed,
        latest: "0.180.0",
        upgrade: UpgradeFailed.make({ problem: "Disk is full" }),
      })
    }).pipe(Effect.scoped),
  )
