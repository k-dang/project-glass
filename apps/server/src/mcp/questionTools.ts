import { QuestionReply } from "@glass/contracts"
import { Context, Effect, Schema } from "effect"
import { Tool, Toolkit } from "effect/ai"
import { Threads } from "../Threads"
import { acting, callingLead, explained, GlassToolFailure } from "./glassTools"
import { forLeads } from "./toolAudience"

const AnswerThreadQuestion = Tool.make("answer_thread_question", {
  description:
    "Answers a Question that a Thread you started asks, as the user would. The user can answer it too, and the first answer wins, so yours may be refused as already answered. It can't answer a Permission request: only the user can.",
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
}).annotateMerge(acting.pipe(Context.merge(forLeads)))

export const QuestionTools = Toolkit.make(AnswerThreadQuestion)

const notALead = new GlassToolFailure({
  message: "Only a Lead answers the Questions of the Threads it started, and you aren't one.",
})

export const QuestionToolHandlers = QuestionTools.toLayer(
  Effect.gen(function* () {
    const threads = yield* Threads

    return QuestionTools.of({
      answer_thread_question: ({ threadId, requestId, answers }) =>
        callingLead(threads, notALead).pipe(
          Effect.flatMap((lead) =>
            threads
              .answerFrom(lead, threadId, requestId, answers)
              .pipe(Effect.as({ answered: true as const }), Effect.mapError(explained)),
          ),
        ),
    })
  }),
)
