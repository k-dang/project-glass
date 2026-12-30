import {
  type Decision,
  LeadSaidStanding,
  LeadThread,
  Plan,
  PresentedPlan,
  PRESENT_PLAN_TOOL,
  type ReadyPullRequest,
  referenceText,
  sameReference,
  ThreadTask,
  visualizationsIn,
} from "@glass/contracts"
import { Context, Effect, Option, Predicate, Schema } from "effect"
import { Tool, Toolkit } from "effect/ai"
import { GlassDocs } from "../GlassDocs"
import { freedBy, LeadThreads } from "../LeadThreads"
import { ThreadPullRequests } from "../ThreadPullRequests"
import { Threads } from "../Threads"
import { Visualizations } from "../Visualizations"
import {
  acting,
  callingLead,
  callingThread,
  explained,
  first,
  GlassToolFailure,
  ThreadName,
} from "./glassTools"
import { forLeads, forThreads } from "./toolAudience"

const FULL_COMMIT = /^[0-9a-f]{40}$/

const LeadThreadId = Schema.String.annotate({
  description: "The id of a Thread you saved or started.",
})

const actingForLeads = acting.pipe(Context.merge(forLeads))

const SaveThread = Tool.make("save_thread", {
  description:
    "Saves a Thread to start later: work the user wants that can't or shouldn't start yet. The user sees it among your Threads as not started. Naming a Thread it waitsFor makes Glass wake you once that one is finished, to start this one. Start it with create_thread, naming its id in saved. Don't save work you can start now.",
  parameters: Schema.Struct({
    id: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "The id of a Thread you saved before, to replace what it says. Leave it out for a new one.",
      }),
    ),
    name: ThreadName,
    task: ThreadTask.annotate({
      description:
        "What the user asked for and anything they decided about it, complete enough to start from without this conversation.",
    }),
    waitsFor: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "The id of the Thread of yours that must finish first. Leave it out when only the user says when to start.",
      }),
    ),
  }),
  success: Schema.Struct({ thread: LeadThread }),
  failure: GlassToolFailure,
}).annotateMerge(actingForLeads)

const SayWhereThreadStands = Tool.make("say_where_thread_stands", {
  description:
    "Says where one of your Threads stands, when Glass can't tell by itself. Open with the PR you checked as ready for the user, at the commit you read; a new commit withdraws that, and so does sending the Thread more work. NeedsYou with the decision the user must make. Closed once nothing is left to do, or to drop a saved Thread. When the PR you named ready merges, Glass closes the Thread itself.",
  parameters: Schema.Struct({
    threadId: LeadThreadId,
    standing: LeadSaidStanding.annotate({
      description:
        'Where the Thread stands, such as {"_tag":"Open","ready":{"pullRequest":{"owner":"octo-org","repo":"glass","number":8357},"head":"<revision.head>"}}, {"_tag":"NeedsYou","decision":{"questions":[{"ask":"Which name should the setting have?","options":[{"label":"Quiet hours"},{"label":"Do not disturb"}]}]}}, {"_tag":"Closed"} or {"_tag":"Open"}.',
    }),
  }),
  success: Schema.Struct({
    thread: LeadThread,
    note: Schema.optionalKey(Schema.String).annotate({
      description:
        "Why the PR you named doesn't show as ready yet, or which saved Threads waited for this one.",
    }),
  }),
  failure: GlassToolFailure,
}).annotateMerge(actingForLeads)

const PresentPlan = Tool.make(PRESENT_PLAN_TOOL, {
  description:
    "Shows the user the plan you wrote, for them to answer its questions and approve it. Only for a Thread whose Lead asked it for a plan. Presenting again replaces the plan they see. Once they approve, another Thread builds it.",
  parameters: Schema.Struct({
    doc: Schema.String.annotate({
      description:
        "The name, without .md, of the Doc that holds the whole plan, saved with save_glass_doc.",
    }),
    plan: Plan.annotate({
      description:
        'The short plan the user decides from. It needs an answer, and on every question a lean and options with one recommended, such as {"answer":"Save failed webhooks to a queue and retry them with backoff.","figures":[{"mermaid":"flowchart LR\\n  A[Webhook fails] --> B[Saved to queue] --> C[Retried with backoff] --> D[Inbox]","caption":"What happens to a failed webhook"}],"questions":[{"ask":"How should a failed webhook retry?","lean":"I would use a queue, because Glass restarts often.","options":[{"label":"Retry from a queue","recommended":true,"tradeoffs":[{"quality":"Survives a restart","level":"High","because":"retries are saved"},{"quality":"Small change","level":"Low","because":"a table and two PRs"}]},{"label":"Retry inline","tradeoffs":[{"quality":"Survives a restart","level":"Low","because":"a restart loses retries"},{"quality":"Small change","level":"High","because":"one small PR"}]}]},{"ask":"When should it give up?","lean":"I would stop after a day, because a late webhook helps nobody.","skippable":true,"options":[{"label":"After a day","recommended":true},{"label":"Never"}]}],"ownChoices":["Retries keep the order the webhooks arrived in."]}.',
    }),
  }),
  success: Schema.Struct({ ...PresentedPlan.fields, message: Schema.String }),
  failure: GlassToolFailure,
}).annotateMerge(acting.pipe(Context.merge(forThreads)))

export const LeadThreadTools = Toolkit.make(SaveThread, SayWhereThreadStands, PresentPlan)

const PLAN_SHOWN =
  "The user sees the plan beside your chat. End your Turn, and don't build it. If they ask for a change, replace the Doc and present the plan again before you say it's changed. If they only ask a question, just answer it."

const notALead = new GlassToolFailure({
  message:
    "Only a Lead does this, and you aren't one. A Lead is a Thread the user starts as one from Threads.",
})

const notUnderALead = new GlassToolFailure({
  message: "Only a Thread that a Lead started can present a plan, and you aren't one.",
})

export const LeadThreadToolHandlers = LeadThreadTools.toLayer(
  Effect.gen(function* () {
    const leadThreads = yield* LeadThreads
    const threads = yield* Threads
    const threadPullRequests = yield* ThreadPullRequests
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

    const asLead = <A>(work: (leadId: string) => Effect.Effect<A, GlassToolFailure>) =>
      callingLead(threads, notALead).pipe(Effect.flatMap((lead) => work(lead.id)))

    const checkReady = Effect.fnUntraced(function* (
      id: string,
      { pullRequest, head }: ReadyPullRequest,
    ) {
      const listed = yield* first(threadPullRequests.watch()).pipe(Effect.mapError(explained))
      const reference = referenceText(pullRequest)

      const found = listed.find(
        ({ ref, threadId }) => threadId === id && sameReference(ref, pullRequest),
      )

      if (found === undefined)
        return yield* new GlassToolFailure({
          message: `${reference} isn't a PR of that Thread. Name the Thread that opened it. If it opened just now, try again in a moment.`,
        })

      if (!Predicate.isTagged(found.state, "Open"))
        return yield* new GlassToolFailure({
          message: `${reference} has already ${Predicate.isTagged(found.state, "Merged") ? "merged" : "closed"}, so it can't be ready for the user.`,
        })

      if (!FULL_COMMIT.test(head))
        return yield* new GlassToolFailure({
          message: `"${head}" isn't a full commit. Name all 40 characters of the head commit you checked, as read_pull_request returns it in revision.head.`,
        })

      const current = found.state.head

      return current === head
        ? {}
        : {
            note: `${reference} doesn't show as ready yet: ${current === null ? "Glass hasn't read its head commit" : `the head commit Glass last read is ${current}`}, and you named ${head}. If read_pull_request still returns ${head}, it shows once Glass catches up. Otherwise check the PR again and name its current head.`,
          }
    })

    return LeadThreadTools.of({
      save_thread: ({ id = null, name, task, waitsFor = null }) =>
        asLead((leadId) =>
          leadThreads.save(leadId, { id, name, task, waitsFor }).pipe(
            Effect.mapError(explained),
            Effect.map((thread) => ({ thread })),
          ),
        ),
      say_where_thread_stands: ({ threadId, standing }) =>
        asLead(
          Effect.fnUntraced(function* (leadId) {
            const ready = Predicate.isTagged(standing, "Open") ? standing.ready : undefined

            const checked = ready === undefined ? {} : yield* checkReady(threadId, ready)

            if (Predicate.isTagged(standing, "NeedsYou")) yield* checkFigures(standing.decision)

            const thread = yield* leadThreads
              .stand(leadId, threadId, standing)
              .pipe(Effect.mapError(explained))

            const freed = Predicate.isTagged(standing, "Closed")
              ? freedBy(yield* first(leadThreads.watch()), threadId)
              : []

            return freed.length === 0
              ? { thread, ...checked }
              : {
                  thread,
                  note: `Waited for this one, so start now: ${freed.map(({ id, name }) => `"${name}" (${id})`).join(", ")}.`,
                }
          }),
        ),
      present_plan: ({ doc, plan }) =>
        Effect.gen(function* () {
          const threadId = yield* callingThread(notUnderALead)

          if ((yield* leadThreads.lookup(threadId)) === undefined) return yield* notUnderALead

          yield* checkFigures(plan)

          const { name } = yield* docs.read(doc).pipe(Effect.mapError(explained))

          return yield* leadThreads.present(threadId, { doc: name, plan }).pipe(
            Effect.mapError(explained),
            Effect.map((planned) => ({ ...planned, message: PLAN_SHOWN })),
          )
        }),
    })
  }),
)
