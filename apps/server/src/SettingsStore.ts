import {
  type AgentHarness,
  defaultReviewPrompt,
  type EngineFeature,
  type EngineHarness,
  EngineSettings,
  FollowedRepository,
  harnessDefinitions,
  ReviewPrompt,
  SettingsError,
} from "@glass/contracts"
import {
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  PubSub,
  Schema,
  type Scope,
  Semaphore,
  Stream,
} from "effect"
import { join } from "node:path"
import { writeDataFile } from "./dataFiles"
import { piModelId } from "./piModelId"
import { ServerConfig } from "./ServerConfig"

const savedEngine = (harness: EngineHarness) =>
  EngineSettings.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed({ harness, model: null, effort: null })),
  )

const savedHarness = (harness: AgentHarness) =>
  Schema.Struct({
    enabled: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
    command: Schema.String.pipe(
      Schema.withDecodingDefaultKey(Effect.succeed(harnessDefinitions[harness].command)),
    ),
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed({})))

const Settings = Schema.Struct({
  followedRepositories: Schema.Array(FollowedRepository).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([])),
  ),
  tourEngine: savedEngine("claude-code"),
  queueTours: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  agentReviewEngine: savedEngine("pi"),
  queueAgentReviews: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  reviewPrompt: ReviewPrompt.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(defaultReviewPrompt)),
  ),
  harnesses: Schema.Struct({
    "claude-code": savedHarness("claude-code"),
    pi: savedHarness("pi"),
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
})

export type Settings = typeof Settings.Type

const featureKeys = {
  tours: { engine: "tourEngine", queue: "queueTours" },
  agentReviews: { engine: "agentReviewEngine", queue: "queueAgentReviews" },
} as const satisfies Record<EngineFeature, { engine: keyof Settings; queue: keyof Settings }>

export const queueWorkOf = (settings: Settings, feature: EngineFeature): boolean =>
  settings[featureKeys[feature].queue]

export const withQueueWork = (
  settings: Settings,
  feature: EngineFeature,
  enabled: boolean,
): Settings => ({ ...settings, [featureKeys[feature].queue]: enabled })

export const engineSettingsOf = (settings: Settings, feature: EngineFeature): EngineSettings =>
  settings[featureKeys[feature].engine]

export const withEngineSettings = (
  settings: Settings,
  feature: EngineFeature,
  engine: EngineSettings,
): Settings => ({ ...settings, [featureKeys[feature].engine]: engine })

const EngineBeforeOneModel = Schema.Struct({
  harness: Schema.Literals(["claude-code", "pi"]),
  models: Schema.Struct({
    "claude-code": Schema.String,
    pi: Schema.Struct({ provider: Schema.String, modelId: Schema.String }),
  }),
})

const engineBeforeOneModel = Schema.decodeUnknownOption(EngineBeforeOneModel)

const SavedFile = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json))

const carriedOver = (saved: typeof SavedFile.Type) => {
  const engine = (harnessKey: string, modelsKey: string) =>
    Option.match(engineBeforeOneModel({ harness: saved[harnessKey], models: saved[modelsKey] }), {
      onNone: () => ({}),
      onSome: ({ harness, models }) => ({
        [harnessKey]: {
          harness,
          model:
            harness === "pi"
              ? piModelId({ provider: models.pi.provider, id: models.pi.modelId })
              : models[harness],
          effort: null,
        },
      }),
    })

  return {
    ...saved,
    ...engine("tourEngine", "tourModels"),
    ...engine("agentReviewEngine", "agentReviewModels"),
  }
}

const decodeSettings = Schema.decodeUnknownEffect(Schema.fromJsonString(Settings))

const decodeCarriedOver = (contents: string) =>
  Schema.decodeUnknownEffect(SavedFile)(contents).pipe(
    Effect.map(carriedOver),
    Effect.flatMap(Schema.decodeUnknownEffect(Settings)),
  )

const encodeSettings = Schema.encodeEffect(Settings)

export class SettingsStore extends Context.Service<
  SettingsStore,
  {
    readonly read: () => Effect.Effect<Settings, SettingsError>
    readonly update: (
      change: (settings: Settings) => Settings,
    ) => Effect.Effect<Settings, SettingsError>
    readonly subscribe: Effect.Effect<Stream.Stream<Settings>, never, Scope.Scope>
  }
>()("@glass/server/SettingsStore") {
  static readonly layer = Layer.effect(
    SettingsStore,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const lock = yield* Semaphore.make(1)
      const updated = yield* PubSub.unbounded<Settings>()
      const { dataDirectory } = yield* ServerConfig
      const path = join(dataDirectory, "settings.json")

      const loadWith = (decode: typeof decodeCarriedOver) =>
        fs.readFileString(path).pipe(
          Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed("{}")),
          Effect.flatMap(decode),
          Effect.tapError((cause) => Effect.logWarning("Couldn't read the settings file", cause)),
          Effect.mapError(
            () =>
              new SettingsError({
                message: `Couldn't read settings from ${path}. Check that the file is valid and readable, then retry.`,
              }),
          ),
        )

      const load = Effect.fn("SettingsStore.load")(() => loadWith(decodeSettings))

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

      yield* loadWith(decodeCarriedOver).pipe(
        Effect.flatMap(write),
        Effect.catch((error) => Effect.logWarning("Couldn't fill in the settings file", error)),
      )

      return SettingsStore.of({
        read: Effect.fn("SettingsStore.read")(() => lock.withPermit(load())),
        update: Effect.fn("SettingsStore.update")(
          function* (change) {
            const next = change(yield* load())
            yield* write(next)
            yield* PubSub.publish(updated, next)

            return next
          },
          Effect.uninterruptible,
          lock.withPermits(1),
        ),
        subscribe: PubSub.subscribe(updated).pipe(Effect.map(Stream.fromSubscription)),
      })
    }),
  )
}

export class AgentCommands extends Context.Service<
  AgentCommands,
  { readonly command: (harness: AgentHarness) => Effect.Effect<string> }
>()("@glass/server/AgentCommands") {
  static readonly layer = Layer.effect(
    AgentCommands,
    Effect.gen(function* () {
      const settings = yield* SettingsStore

      return AgentCommands.of({
        command: (harness) =>
          settings.read().pipe(
            Effect.map(({ harnesses }) => harnesses[harness].command),
            Effect.orElseSucceed(() => harnessDefinitions[harness].command),
          ),
      })
    }),
  )
}
