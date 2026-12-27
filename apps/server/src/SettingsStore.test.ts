import * as NodeServices from "@effect/platform-node/NodeServices"
import { assert, describe, it } from "@effect/vitest"
import { defaultHarnessSettings, defaultReviewPrompt } from "@glass/contracts"
import { Effect, Fiber, Layer, Stream } from "effect"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { isolatedHome, restartableBackend } from "../test/harness"
import { testConfig } from "../test/testConfig"
import { SettingsStore } from "./SettingsStore"

const defaultEngine = (harness: "claude-code" | "pi") => ({ harness, model: null, effort: null })

describe("settings file", () => {
  it.live("gains missing settings at startup and keeps everything already set", () =>
    Effect.gen(function* () {
      const home = yield* isolatedHome
      const path = join(home, ".project-glass", "settings.json")
      const followedRepositories = [{ owner: "octo-org", repo: "glass" }]
      const tourEngine = { harness: "pi", model: "openai/gpt-test", effort: "high" }
      yield* Effect.promise(() => mkdir(join(home, ".project-glass")))
      yield* Effect.promise(() =>
        writeFile(path, JSON.stringify({ followedRepositories, tourEngine, queueTours: true })),
      )
      yield* restartableBackend({}, home)

      assert.deepStrictEqual(JSON.parse(yield* Effect.promise(() => readFile(path, "utf8"))), {
        followedRepositories,
        tourEngine,
        queueTours: true,
        agentReviewEngine: defaultEngine("pi"),
        queueAgentReviews: false,
        reviewPrompt: defaultReviewPrompt,
        harnesses: {
          "claude-code": { enabled: true, command: "claude" },
          pi: { enabled: true, command: "pi" },
          codex: { enabled: true, command: "codex" },
        },
        worktreesFolder: null,
        pastWorktreesFolders: [],
      })
    }),
  )

  it.live(
    "saves the Tour and Agent review engines chosen in Settings apart, across backend restarts",
    () =>
      Effect.gen(function* () {
        const home = yield* isolatedHome

        const tourSettings = {
          harness: "claude-code" as const,
          model: "claude-opus-5-5",
          effort: "high",
        }

        const agentReviewSettings = {
          harness: "pi" as const,
          model: "litellm/deepseek-test",
          effort: null,
        }

        const { client, restart } = yield* restartableBackend({}, home)
        assert.deepStrictEqual(
          yield* client.GetEngineSettings({ feature: "tours" }),
          defaultEngine("claude-code"),
        )
        assert.deepStrictEqual(
          yield* client.GetEngineSettings({ feature: "agentReviews" }),
          defaultEngine("pi"),
        )
        assert.deepStrictEqual(
          yield* client.SetEngineSettings({ feature: "tours", engineSettings: tourSettings }),
          tourSettings,
        )
        assert.deepStrictEqual(
          yield* client.SetEngineSettings({
            feature: "agentReviews",
            engineSettings: agentReviewSettings,
          }),
          agentReviewSettings,
        )

        const restarted = (yield* restart).client
        assert.deepStrictEqual(
          yield* restarted.GetEngineSettings({ feature: "tours" }),
          tourSettings,
        )
        assert.deepStrictEqual(
          yield* restarted.GetEngineSettings({ feature: "agentReviews" }),
          agentReviewSettings,
        )
      }),
  )

  it.effect("announces changed harnesses only, not other settings", () =>
    Effect.gen(function* () {
      const settings = yield* SettingsStore

      const announced = yield* settings.harnessChanges.pipe(
        Stream.take(1),
        Stream.runCollect,
        Effect.forkChild({ startImmediately: true }),
      )

      const harnesses = {
        ...defaultHarnessSettings,
        pi: { ...defaultHarnessSettings.pi, enabled: false },
      }

      yield* settings.update((saved) => ({ ...saved, queueTours: true }))
      yield* settings.update((saved) => ({ ...saved, harnesses }))

      assert.deepStrictEqual([...(yield* Fiber.join(announced))], [harnesses])
    }).pipe(
      Effect.provide(
        Layer.unwrap(
          Effect.map(isolatedHome, (home) =>
            SettingsStore.layer.pipe(
              Layer.provide(testConfig({ GLASS_TOKEN: "settings-test-token", GLASS_HOME: home })),
              Layer.provide(NodeServices.layer),
            ),
          ),
        ),
      ),
    ),
  )

  it.live("is left untouched at startup when it can't be read", () =>
    Effect.gen(function* () {
      const home = yield* isolatedHome
      const path = join(home, ".project-glass", "settings.json")
      yield* Effect.promise(() => mkdir(join(home, ".project-glass")))
      yield* Effect.promise(() => writeFile(path, "invalid json"))
      yield* restartableBackend({}, home)

      assert.equal(yield* Effect.promise(() => readFile(path, "utf8")), "invalid json")
    }),
  )
})
