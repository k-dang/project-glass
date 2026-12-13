import { assert, describe, it } from "@effect/vitest"
import { defaultReviewPrompt } from "@glass/contracts"
import { Effect } from "effect"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { isolatedHome, startBackend } from "../test/harness"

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
      yield* startBackend({}, home)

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

        yield* Effect.scoped(
          Effect.gen(function* () {
            const { client } = yield* startBackend({}, home)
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
          }),
        )

        const { client } = yield* startBackend({}, home)
        assert.deepStrictEqual(yield* client.GetEngineSettings({ feature: "tours" }), tourSettings)
        assert.deepStrictEqual(
          yield* client.GetEngineSettings({ feature: "agentReviews" }),
          agentReviewSettings,
        )
      }),
  )

  it.live("is left untouched at startup when it can't be read", () =>
    Effect.gen(function* () {
      const home = yield* isolatedHome
      const path = join(home, ".project-glass", "settings.json")
      yield* Effect.promise(() => mkdir(join(home, ".project-glass")))
      yield* Effect.promise(() => writeFile(path, "invalid json"))
      yield* startBackend({}, home)

      assert.equal(yield* Effect.promise(() => readFile(path, "utf8")), "invalid json")
    }),
  )
})
