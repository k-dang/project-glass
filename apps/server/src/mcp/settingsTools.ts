import {
  EngineFeature,
  EngineSettings,
  FollowedRepository,
  localPlace,
  ReviewPrompt,
} from "@glass/contracts"
import { Context, Effect, Match, Schema } from "effect"
import { Tool, Toolkit } from "effect/ai"
import { FollowedRepositories } from "../FollowedRepositories"
import { Queue } from "../Queue"
import {
  engineSettingsOf,
  queueWorkOf,
  type Settings,
  SettingsStore,
  withEngineSettings,
} from "../SettingsStore"
import { Threads } from "../Threads"
import { acting, GlassToolFailure, readOnly } from "./glassTools"
import { checkOffered } from "../offeredModels"
import { asGlobalChat } from "./globalChatCaller"
import { forTheGlobalChat } from "./toolAudience"

const FeatureSettings = Schema.Struct({
  engine: EngineSettings.annotate({
    description:
      "The Agent harness that runs it on this device, with its model and Effort. A null model or effort is the harness's default.",
  }),
  queueWork: Schema.Boolean.annotate({
    description: "Whether Glass starts one by itself for each PR in the Queue.",
  }),
})

const ChangeableSettings = Schema.Struct({
  tours: FeatureSettings,
  agentReviews: FeatureSettings,
  reviewPrompt: Schema.String,
  followedRepositories: Schema.Array(FollowedRepository),
})

const changeable = (settings: Settings): typeof ChangeableSettings.Type => {
  const featureSettings = (feature: EngineFeature) => ({
    engine: engineSettingsOf(settings, feature),
    queueWork: queueWorkOf(settings, feature),
  })

  return {
    tours: featureSettings("tours"),
    agentReviews: featureSettings("agentReviews"),
    reviewPrompt: settings.reviewPrompt,
    followedRepositories: settings.followedRepositories,
  }
}

export const EngineChange = Schema.TaggedStruct("Engine", {
  feature: EngineFeature,
  engine: EngineSettings.annotate({
    description:
      "The whole engine. Use null for the harness's default model or Effort. A model or Effort it doesn't offer is refused with the ones it does.",
  }),
})

export const QueueWorkChange = Schema.TaggedStruct("QueueWork", {
  feature: EngineFeature,
  enabled: Schema.Boolean.annotate({
    description: "False also stops the ones Glass is writing for the Queue now.",
  }),
})

export const ReviewPromptChange = Schema.TaggedStruct("ReviewPrompt", {
  prompt: ReviewPrompt.annotate({
    description:
      "The whole new prompt: how the user reviews, given to every Agent review. It replaces the old one, so keep what the user didn't ask to change.",
  }),
})

export const FollowRepository = Schema.TaggedStruct("FollowRepository", {
  repository: Schema.String.annotate({ description: "The GitHub repository, as owner/repo." }),
})

export const UnfollowRepository = Schema.TaggedStruct("UnfollowRepository", {
  repository: FollowedRepository,
})

const SettingChange = Schema.Union([
  EngineChange,
  QueueWorkChange,
  ReviewPromptChange,
  FollowRepository,
  UnfollowRepository,
])

const ReadSettings = Tool.make("read_settings", {
  description:
    "Reads the Glass settings you can change: the engines for Tours and Agent reviews, whether Glass starts each for the Queue, the review prompt, and the followed repositories.",
  success: ChangeableSettings,
  failure: GlassToolFailure,
}).annotateMerge(readOnly.pipe(Context.merge(forTheGlobalChat)))

const ChangeSetting = Tool.make("change_setting", {
  description:
    "Changes one Glass setting, as the user would in Settings, and returns the settings as they are now. Read them first when you change part of one. The user changes every other setting in Settings.",
  parameters: Schema.Struct({ change: SettingChange }),
  success: ChangeableSettings,
  failure: GlassToolFailure,
}).annotateMerge(acting.pipe(Context.merge(forTheGlobalChat)))

export const SettingsTools = Toolkit.make(ReadSettings, ChangeSetting)

export const SettingsToolHandlers = SettingsTools.toLayer(
  Effect.gen(function* () {
    const settings = yield* SettingsStore
    const queue = yield* Queue
    const repositories = yield* FollowedRepositories
    const threads = yield* Threads

    const current = settings.read().pipe(Effect.map(changeable))

    const chooseEngine = Effect.fnUntraced(function* (
      feature: EngineFeature,
      engine: EngineSettings,
    ) {
      const models = yield* threads.models(engine.harness, localPlace)
      yield* checkOffered(models, engine)
      const listed = models.models.some(({ id }) => id === engine.model)
      const chosen = { ...engine, model: listed ? engine.model : null }
      yield* settings.update((saved) => withEngineSettings(saved, feature, chosen))
    })

    const make = (change: typeof SettingChange.Type) =>
      Match.valueTags(change, {
        Engine: ({ feature, engine }) => chooseEngine(feature, engine),
        QueueWork: ({ feature, enabled }) => queue.setEnabled(feature, enabled),
        ReviewPrompt: ({ prompt }) =>
          settings.update((saved) => ({ ...saved, reviewPrompt: prompt })),
        FollowRepository: ({ repository }) => repositories.follow(repository),
        UnfollowRepository: ({ repository }) => repositories.unfollow(repository),
      })

    return SettingsTools.of({
      read_settings: () => asGlobalChat(current),
      change_setting: ({ change }) => asGlobalChat(Effect.andThen(make(change), current)),
    })
  }),
)
