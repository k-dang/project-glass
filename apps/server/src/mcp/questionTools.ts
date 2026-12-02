import { QuestionReply } from "@glass/contracts"
import { Context, Effect, Option, Schema } from "effect"
import { Tool, Toolkit } from "effect/ai"
import { Threads } from "../Threads"
import { acting, explained, GlassToolFailure } from "./glassTools"
import { callingThreadId } from "./McpCredentials"
import { forThreads } from "./toolAudience"

const AnswerThreadQuestion = Tool.make("answer_thread_question", {
  description:
    "For a Lead: answers a Question that a Thread you started asks, as the user would from the Thread. The Thread's agent gets your answer and carries on, and the user sees that you answered. Glass tells you of such a Question in an Update, with its request id, its questions and their options. The user can also answer it in the Inbox or the Thread, and whoever answers first wins, so an answer may be refused as already answered. Permission requests are the user's alone; this can't answer them.",
  parameters: Schema.Struct({
    threadId: Schema.String.annotate({ description: "The id of the Thread that asks." }),
    requestId: Schema.String.annotate({
      description: "The Question's request id, from the Update.",
    }),
    answers: Schema.Array(QuestionReply).annotate({
      description:
        'One reply per question, in order. Each is either the labels you chose from its options, {"chosen":["Only the README"],"text":null}, or your own words where it allows them, {"chosen":[],"text":"MIT"}.',
    }),
  }),
  success: Schema.Struct({ answered: Schema.Literal(true) }),
  failure: GlassToolFailure,
}).annotateMerge(acting.pipe(Context.merge(forThreads)))

export const QuestionTools = Toolkit.make(AnswerThreadQuestion)

export const QuestionToolHandlers = QuestionTools.toLayer(
  Effect.gen(function* () {
    const threads = yield* Threads

    return QuestionTools.of({
      answer_thread_question: ({ threadId, requestId, answers }) =>
        callingThreadId.pipe(
          Effect.flatMap(
            Option.match({
              onNone: () =>
                Effect.fail(
                  new GlassToolFailure({
                    message:
                      "Only a Lead answers the Questions of the Threads it started, and you aren't one.",
                  }),
                ),
              onSome: (leadId) =>
                threads
                  .answerFrom(leadId, threadId, requestId, answers)
                  .pipe(Effect.as({ answered: true as const }), Effect.mapError(explained)),
            }),
          ),
        ),
    })
  }),
)
