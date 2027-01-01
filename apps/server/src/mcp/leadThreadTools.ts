import {
  Decision,
  Plan,
  PresentedPlan,
  PRESENT_PLAN_TOOL,
  visualizationsIn,
} from "@glass/contracts"
import { Context, Effect, Option, Schema } from "effect"
import { Tool, Toolkit } from "effect/ai"
import { GlassDocs } from "../GlassDocs"
import { Threads } from "../Threads"
import { NOT_UNDER_A_LEAD } from "../leadQuestions"
import { Visualizations } from "../Visualizations"
import { acting, callingLead, callingThread, explained, GlassToolFailure } from "./glassTools"
import { forLeads, forThreads } from "./toolAudience"

const actingForLeads = acting.pipe(Context.merge(forLeads))

const AskUser = Tool.make("ask_user", {
  description:
    "Asks the user something only they can answer. Glass shows it in Needs you until they answer there, and their answer reaches you as a message, so end your Turn or go on with other work meanwhile. You can ask one thing about each Thread you started, and one about no Thread. Asking again replaces what you asked there. A null decision withdraws it.",
  parameters: Schema.Struct({
    threadId: Schema.optionalKey(Schema.String).annotate({
      description:
        "The id of the Thread you started that it is about. Leave out when it is about none.",
    }),
    decision: Schema.NullOr(Decision).annotate({
      description:
        'What the user must decide or answer, such as {"questions":[{"ask":"Which name should the setting have?","options":[{"label":"Quiet hours"},{"label":"Do not disturb"}]}]}, or null to withdraw it. Ask everything about no Thread together, as several questions.',
    }),
  }),
  success: Schema.Struct({ asking: Schema.Boolean }),
  failure: GlassToolFailure,
}).annotateMerge(actingForLeads)

const PresentPlan = Tool.make(PRESENT_PLAN_TOOL, {
  description:
    "Shows the user the plan you wrote, for them to answer its questions and approve it. Only for a Thread whose Lead asked it for a plan. Presenting again replaces the plan they see. Once they approve, another Thread builds it.",
  parameters: Schema.Struct({
    doc: Schema.String.annotate({
      description:
        "The name, without .md, of the Doc that holds the whole plan, saved with save_glass_doc: what it recommends, the questions only the user can answer with what each option gains and costs, the steps, what it settled itself, what stays untouched, and the risks, in enough detail for an agent that sees only the Doc to build it.",
    }),
    plan: Plan.annotate({
      description:
        'The short plan the user decides from. It needs an answer, and on every question a lean and options with one recommended, such as {"answer":"Save failed webhooks to a queue and retry them with backoff.","figures":[{"mermaid":"flowchart LR\\n  A[Webhook fails] --> B[Saved to queue] --> C[Retried with backoff] --> D[Inbox]","caption":"What happens to a failed webhook"}],"questions":[{"ask":"How should a failed webhook retry?","lean":"I would use a queue, because Glass restarts often.","options":[{"label":"Retry from a queue","recommended":true,"tradeoffs":[{"quality":"Survives a restart","level":"High","because":"retries are saved"},{"quality":"Small change","level":"Low","because":"a table and two PRs"}]},{"label":"Retry inline","tradeoffs":[{"quality":"Survives a restart","level":"Low","because":"a restart loses retries"},{"quality":"Small change","level":"High","because":"one small PR"}]}]},{"ask":"When should it give up?","lean":"I would stop after a day, because a late webhook helps nobody.","skippable":true,"options":[{"label":"After a day","recommended":true},{"label":"Never"}]}],"ownChoices":["Retries keep the order the webhooks arrived in."]}.',
    }),
  }),
  success: Schema.Struct({ ...PresentedPlan.fields, message: Schema.String }),
  failure: GlassToolFailure,
}).annotateMerge(acting.pipe(Context.merge(forThreads)))

export const LeadThreadTools = Toolkit.make(AskUser, PresentPlan)

const PLAN_SHOWN =
  "The user sees the plan beside your chat. End your Turn, and don't build it. If they ask for a change, replace the Doc and present the plan again before you say it's changed. If they only ask a question, just answer it."

const notALead = new GlassToolFailure({
  message:
    "Only a Lead does this, and you aren't one. A Lead is a Thread the user starts as one from Threads.",
})

const notUnderALead = new GlassToolFailure({ message: NOT_UNDER_A_LEAD })

export const LeadThreadToolHandlers = LeadThreadTools.toLayer(
  Effect.gen(function* () {
    const threads = yield* Threads
    const docs = yield* GlassDocs
    const visualizations = yield* Visualizations

    const checkFigures = (decision: Decision) =>
      Effect.forEach(
        visualizationsIn(decision),
        (id) =>
          visualizations.page(id).pipe(
            Effect.mapError(explained),
            Effect.filterOrFail(
              Option.isSome,
              () =>
                new GlassToolFailure({
                  message: `There's no Visualization "${id}". Name the id show_visualization returned.`,
                }),
            ),
          ),
        { concurrency: 1, discard: true },
      )

    return LeadThreadTools.of({
      ask_user: ({ threadId, decision }) =>
        Effect.gen(function* () {
          const lead = yield* callingLead(threads, notALead)

          if (decision !== null) yield* checkFigures(decision)

          yield* threads.ask(lead, threadId ?? lead.id, decision).pipe(Effect.mapError(explained))

          return { asking: decision !== null }
        }),
      present_plan: ({ doc, plan }) =>
        Effect.gen(function* () {
          const threadId = yield* callingThread(notUnderALead)

          yield* checkFigures(plan)

          const { name } = yield* docs.read(doc).pipe(Effect.mapError(explained))

          return yield* threads.presentPlan(threadId, { doc: name, plan }).pipe(
            Effect.mapError(explained),
            Effect.map((planned) => ({ ...planned, message: PLAN_SHOWN })),
          )
        }),
    })
  }),
)
