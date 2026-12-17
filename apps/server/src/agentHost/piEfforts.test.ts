import { RpcClient } from "@earendil-works/pi-coding-agent"
import { assert, it } from "@effect/vitest"
import { Effect } from "effect"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { vi } from "vite-plus/test"
import { bundledPi } from "../../test/demoThread"
import { isolatedHome, stubHome } from "../../test/harness"
import { writePiLogin } from "../../test/piLogin"
import { freshThinkingLevel, supportedThinkingLevels, userEffortSettings } from "./piEfforts"

it.live("offers the levels pi reports and restores the model's own default", () =>
  Effect.gen(function* () {
    const home = yield* isolatedHome
    stubHome(home)
    vi.stubEnv("PI_OFFLINE", "1")
    writePiLogin(home, "glass-test", "test-key")
    const agent = join(home, ".pi", "agent")
    writeFileSync(
      join(agent, "models.json"),
      JSON.stringify({
        providers: {
          "glass-test": {
            api: "openai-completions",
            baseUrl: "http://127.0.0.1:9",
            models: [
              { id: "thinking", reasoning: true, thinkingLevelMap: { low: null, xhigh: "high" } },
            ],
          },
        },
      }),
    )
    writeFileSync(
      join(agent, "settings.json"),
      JSON.stringify({
        defaultProvider: "glass-test",
        defaultModel: "thinking",
        defaultThinkingLevel: "minimal",
        modelThinkingLevels: { "glass-test/thinking": "high" },
      }),
    )

    const pi = new RpcClient({ cliPath: bundledPi, cwd: home, args: ["--no-session"] })
    yield* Effect.addFinalizer(() => Effect.promise(() => pi.stop()))
    yield* Effect.promise(() => pi.start())

    const { model, thinkingLevel } = yield* Effect.promise(() => pi.getState())
    const available = yield* Effect.promise(() => pi.getAvailableThinkingLevels())
    assert.isDefined(model)
    assert.strictEqual(model.id, "thinking")
    assert.notInclude(available, "low")
    assert.include(available, "xhigh")
    assert.deepStrictEqual(supportedThinkingLevels(model), available)
    assert.strictEqual(thinkingLevel, "high")
    assert.strictEqual(freshThinkingLevel(userEffortSettings(home), model), thinkingLevel)
  }).pipe(Effect.scoped),
)
