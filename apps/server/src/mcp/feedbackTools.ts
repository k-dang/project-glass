import { GLASS_FEEDBACK_FOLDER, glassFeedbackFile } from "@glass/contracts/glassFeedback"
import { Context, DateTime, Effect, FileSystem, Predicate, Schema } from "effect"
import { Tool, Toolkit } from "effect/ai"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { warn } from "../diagnosticLog"
import { ServerConfig } from "../ServerConfig"
import { acting, GlassToolFailure } from "./glassTools"
import { GlobalChatCaller, McpCaller, ThreadCaller } from "./McpCredentials"
import { forThreadsAndTheGlobalChat } from "./toolAudience"

const MAX_SUMMARY_CHARS = 200

const MAX_DETAILS_CHARS = 10_000

const GiveFeedback = Tool.make("give_feedback", {
  description:
    "Gives feedback on Glass itself, for whoever improves it. Use it when one of Glass's tools, its description, or Glass's instructions misled you, or when Glass lacks something you needed, and when the user tells you something about Glass is broken or could be better. It isn't for problems in the user's repository, in other tools, or for a failed call whose message told you what to do. Give each problem once, then carry on: nobody answers it, and it changes nothing about your work. Glass keeps it on the user's device with the id of your Thread or chat, so leave out secrets and what the transcript already shows.",
  parameters: Schema.Struct({
    summary: Schema.Trimmed.check(
      Schema.isNonEmpty(),
      Schema.isMaxLength(MAX_SUMMARY_CHARS),
      Schema.isPattern(/^[^\r\n]*$/),
    ).annotate({
      description:
        "The problem in one plain line, naming the Glass tool if there is one, such as: subscribe doesn't say it refuses a draft PR.",
    }),
    details: Schema.Trimmed.check(
      Schema.isNonEmpty(),
      Schema.isMaxLength(MAX_DETAILS_CHARS),
    ).annotate({
      description:
        "What you or the user tried, what happened, with the exact error if there was one, and what you expected instead.",
    }),
  }),
  success: Schema.Struct({ saved: Schema.Literal(true) }),
  failure: GlassToolFailure,
}).annotateMerge(acting.pipe(Context.merge(forThreadsAndTheGlobalChat)))

export const FeedbackTools = Toolkit.make(GiveFeedback)

const encodeFrom = Schema.encodeEffect(Schema.Union([ThreadCaller, GlobalChatCaller]))

export const FeedbackToolHandlers = FeedbackTools.toLayer(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const { dataDirectory } = yield* ServerConfig
    const directory = join(dataDirectory, GLASS_FEEDBACK_FOLDER)

    return FeedbackTools.of({
      give_feedback: ({ summary, details }) =>
        Effect.gen(function* () {
          const from = yield* McpCaller.current

          if (Predicate.isTagged(from, "OutsideAgent"))
            return yield* new GlassToolFailure({
              message: "Glass takes feedback only from its own Threads and Global chat.",
            })

          const now = yield* DateTime.nowAsDate

          yield* Effect.gen(function* () {
            const { name, text } = glassFeedbackFile(now, `${summary}\n\n${details}`, {
              from: yield* encodeFrom(from),
            })

            const file = join(directory, `${name}-${randomUUID().slice(0, 8)}.md`)

            yield* fs.makeDirectory(directory, { recursive: true })
            yield* fs.writeFileString(file, text, { flag: "wx" })
          }).pipe(
            Effect.tapError((cause) => warn("Couldn't save feedback on Glass", cause)),
            Effect.mapError(
              () =>
                new GlassToolFailure({
                  message: "Couldn't save the feedback. Carry on with your work.",
                }),
            ),
          )

          return { saved: true as const }
        }),
    })
  }),
)
