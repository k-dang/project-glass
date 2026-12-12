import { defaultReviewPrompt, type HarnessSettings } from "@glass/contracts"
import { Effect, Layer, Record, Stream } from "effect"
import { type Settings, SettingsStore } from "../src/SettingsStore"
import type { Commands } from "./agentCommands"

export const enabledWith = (commands: Commands): HarnessSettings =>
  Record.map(commands, (command) => ({ enabled: true, command }))

export const fixedSettings = (harnesses: HarnessSettings) => {
  const settings: Settings = {
    followedRepositories: [],
    tourEngine: { harness: "claude-code", model: null, effort: null },
    queueTours: false,
    agentReviewEngine: { harness: "claude-code", model: null, effort: null },
    queueAgentReviews: false,
    reviewPrompt: defaultReviewPrompt,
    harnesses,
  }

  return Layer.succeed(
    SettingsStore,
    SettingsStore.of({
      read: () => Effect.succeed(settings),
      update: () => Effect.die("This test does not change settings"),
      changes: Stream.never,
    }),
  )
}

export const withCommands = (commands: Commands) =>
  Layer.effect(
    SettingsStore,
    Effect.gen(function* () {
      const saved = yield* SettingsStore

      return SettingsStore.of({
        ...saved,
        read: () =>
          saved
            .read()
            .pipe(Effect.map((settings) => ({ ...settings, harnesses: enabledWith(commands) }))),
      })
    }),
  )
