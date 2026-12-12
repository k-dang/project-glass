import {
  AgentHarness,
  defaultReviewPrompt,
  type EngineFeature,
  EngineModels,
  type EngineSettings,
  FollowedRepository,
  ReviewPrompt,
  SettingsError,
} from "@glass/contracts"
import { Context, Effect, FileSystem, Layer, Schema } from "effect"
import { join } from "node:path"
import { writeDataFile } from "./dataFiles"
import { ServerConfig } from "./ServerConfig"
import { WriteLock } from "./writeLock"

const settingsLock = WriteLock.keyed("SettingsStore.settings")

const settingsKey = "settings"

const holdingSettings = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.andThen(settingsLock.held, effect)

const defaultAgentCommands = { claudeCommand: "claude", piCommand: "pi" }

const defaultPiModel = Effect.succeed({ provider: "anthropic", modelId: "claude-sonnet-5-5" })

const SavedModels = Schema.Struct({
  "claude-code": EngineModels.fields["claude-code"].pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("claude-sonnet-5-5")),
  ),
  pi: EngineModels.fields.pi.pipe(Schema.withDecodingDefaultKey(defaultPiModel)),
}).pipe(Schema.withDecodingDefaultKey(Effect.succeed({})))

const Settings = Schema.Struct({
  followedRepositories: Schema.Array(FollowedRepository).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([])),
  ),
  tourModels: SavedModels,
  tourEngine: AgentHarness.pipe(Schema.withDecodingDefaultKey(Effect.succeed("claude-code"))),
  queueTours: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  agentReviewModels: SavedModels,
  agentReviewEngine: AgentHarness.pipe(Schema.withDecodingDefaultKey(Effect.succeed("pi"))),
  queueAgentReviews: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  reviewPrompt: ReviewPrompt.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(defaultReviewPrompt)),
  ),
  claudeCommand: Schema.String.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(defaultAgentCommands.claudeCommand)),
  ),
  piCommand: Schema.String.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(defaultAgentCommands.piCommand)),
  ),
})

export type Settings = typeof Settings.Type

const featureKeys = {
  tours: { harness: "tourEngine", models: "tourModels", queue: "queueTours" },
  agentReviews: {
    harness: "agentReviewEngine",
    models: "agentReviewModels",
    queue: "queueAgentReviews",
  },
} as const satisfies Record<
  EngineFeature,
  { harness: keyof Settings; models: keyof Settings; queue: keyof Settings }
>

export const queueWorkOf = (settings: Settings, feature: EngineFeature): boolean =>
  settings[featureKeys[feature].queue]

export const withQueueWork = (
  settings: Settings,
  feature: EngineFeature,
  enabled: boolean,
): Settings => ({ ...settings, [featureKeys[feature].queue]: enabled })

export const engineSettingsOf = (settings: Settings, feature: EngineFeature): EngineSettings => {
  const keys = featureKeys[feature]

  return { harness: settings[keys.harness], models: settings[keys.models] }
}

export const withEngineSettings = (
  settings: Settings,
  feature: EngineFeature,
  { harness, models }: EngineSettings,
): Settings => {
  const keys = featureKeys[feature]

  return { ...settings, [keys.harness]: harness, [keys.models]: models }
}

const decodeSettings = Schema.decodeUnknownEffect(Schema.fromJsonString(Settings))

const encodeSettings = Schema.encodeEffect(Settings)

export class SettingsStore extends Context.Service<
  SettingsStore,
  {
    readonly read: () => Effect.Effect<Settings, SettingsError>
    readonly update: (
      change: (settings: Settings) => Settings,
    ) => Effect.Effect<Settings, SettingsError>
  }
>()("@glass/server/SettingsStore") {
  static readonly layer = Layer.effect(
    SettingsStore,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { dataDirectory } = yield* ServerConfig
      const path = join(dataDirectory, "settings.json")

      const load = Effect.fn("SettingsStore.load")(() =>
        fs.readFileString(path).pipe(
          Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed("{}")),
          Effect.flatMap(decodeSettings),
          Effect.tapError((cause) => Effect.logWarning("Couldn't read the settings file", cause)),
          Effect.mapError(
            () =>
              new SettingsError({
                message: `Couldn't read settings from ${path}. Check that the file is valid and readable, then retry.`,
              }),
          ),
        ),
      )

      const write = Effect.fn("SettingsStore.write")(
        function* (settings: Settings) {
          const contents = JSON.stringify(yield* encodeSettings(settings), null, 2)
          yield* writeDataFile(fs, path, `${contents}\n`)
        },
        Effect.tapError((cause) => Effect.logWarning("Couldn't save the settings file", cause)),
        Effect.mapError(
          () =>
            new SettingsError({
              message: `Couldn't save settings to ${path}. Check that the directory is writable and has free space, then retry.`,
            }),
        ),
      )

      yield* load().pipe(
        Effect.flatMap(write),
        Effect.catch((error) => Effect.logWarning("Couldn't fill in the settings file", error)),
      )

      return SettingsStore.of({
        read: Effect.fn("SettingsStore.read")(() => settingsLock.exclusive(settingsKey, load())),
        update: Effect.fn("SettingsStore.update")(
          (change: (settings: Settings) => Settings): Effect.Effect<Settings, SettingsError> =>
            settingsLock.step<Settings, Settings, Settings, SettingsError, never, SettingsError>(
              settingsKey,
              {
                check: Effect.map(load(), change),
                save: (updated) => holdingSettings(write(updated).pipe(Effect.as(updated))),
                apply: (updated) => holdingSettings(Effect.succeed(updated)),
              },
            ),
        ),
      })
    }),
  )
}

export class AgentCommands extends Context.Service<
  AgentCommands,
  { readonly claudeCommand: string; readonly piCommand: string }
>()("@glass/server/AgentCommands") {
  static readonly layer = Layer.effect(
    AgentCommands,
    Effect.gen(function* () {
      const settings = yield* SettingsStore

      const { claudeCommand, piCommand } = yield* settings
        .read()
        .pipe(Effect.orElseSucceed(() => defaultAgentCommands))

      return AgentCommands.of({ claudeCommand, piCommand })
    }),
  )
}
