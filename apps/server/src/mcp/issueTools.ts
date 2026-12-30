import {
  type Decision,
  Issue,
  IssueDescription,
  type IssueReadyPullRequest,
  IssueTitle,
  LeadSaidStanding,
  Plan,
  PlannedIssue,
  PRESENT_PLAN_TOOL,
  referenceText,
  sameReference,
  visualizationsIn,
} from "@glass/contracts"
import { Context, Effect, Option, Predicate, Schema } from "effect"
import { Tool, Toolkit } from "effect/ai"
import { GlassDocs } from "../GlassDocs"
import { Issues } from "../Issues"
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
} from "./glassTools"
import { forLeads, forThreads } from "./toolAudience"

const FULL_COMMIT = /^[0-9a-f]{40}$/

const IssueNumber = Schema.Int.annotate({
  description: "The Issue's number among your Issues, from file_issue.",
})

const actingForLeads = acting.pipe(Context.merge(forLeads))

const ShortTitle = IssueTitle.annotate({
  description: "What the work is, in a few plain words.",
})

const OneSentence = IssueDescription.annotate({
  description:
    "One plain sentence adding what the title doesn't say, such as why the work matters. Don't restate the title.",
})

const FileIssue = Tool.make("file_issue", {
  description:
    "For a Lead: files an Issue, a piece of work you take on, with a short title and a one-sentence description in plain words. Glass numbers it among your Issues and starts it in progress. File one for each independent piece of work that needs a Thread, asked for by the user or found within your Mandate, before you create the Thread. A follow-up to work an Issue covers stays on that Issue until it is Done, and what you can answer or do yourself needs none. The user reads your Issues beside your transcript and doesn't edit them. An Issue is Glass's own record, not a GitHub issue or a To-do.",
  parameters: Schema.Struct({
    title: ShortTitle,
    description: OneSentence,
  }),
  success: Schema.Struct({ issue: Issue }),
  failure: GlassToolFailure,
}).annotateMerge(actingForLeads)

const ChangeIssue = Tool.make("change_issue", {
  description:
    "For a Lead: changes the title or description of one of your Issues, leaving where it stands as it is. Pass only what changes.",
  parameters: Schema.Struct({
    number: IssueNumber,
    title: Schema.optionalKey(ShortTitle),
    description: Schema.optionalKey(OneSentence),
  }),
  success: Schema.Struct({ issue: Issue }),
  failure: GlassToolFailure,
}).annotateMerge(actingForLeads)

const SayWhereIssueStands = Tool.make("say_where_issue_stands", {
  description:
    "For a Lead: says where one of your Issues stands. InProgress while work goes on; NeedsYou with the decision the user must make: its questions, each with options when there are distinct alternatives, and any figures to look at; Done once you judge the work done. An Issue whose PR waits for reviews or a merge stays InProgress. Once you have checked its PR and have nothing to send back, name the PR and the head commit you read in ready: the user sees it as ready for them while that commit is its head and nothing else is in its way. A new commit withdraws that, so check the PR again and name the new head. Setting InProgress without ready withdraws it too. An Issue names one ready PR at a time, and one PR can be ready for several Issues whose work it carries: name it on each. When an Issue can't go on until another of yours is Done, name that one in waitsFor, or the user sees it as Stalled. A merged PR Glass tells you about, or a finished Thread, reaches you as an Update, and you decide what it means for the Issue. When a Thread of yours presents a plan on the Issue, Glass moves it to NeedsYou itself, and back to InProgress once the user answers.",
  parameters: Schema.Struct({
    number: IssueNumber,
    standing: LeadSaidStanding.annotate({
      description:
        'Where the Issue stands, such as {"_tag":"InProgress"}, {"_tag":"InProgress","ready":{"pullRequest":{"owner":"octo-org","repo":"glass","number":8357},"head":"<revision.head>","mergeFinishesIssue":true}}, {"_tag":"InProgress","waitsFor":3}, {"_tag":"NeedsYou","decision":{"questions":[{"ask":"Which name should the setting have?","options":[{"label":"Quiet hours"},{"label":"Do not disturb"}]}]}} or {"_tag":"Done"}.',
    }),
  }),
  success: Schema.Struct({
    issue: Issue,
    note: Schema.optionalKey(Schema.String).annotate({
      description:
        "Why the PR you named doesn't show as ready yet, or which Issues waited for this one.",
    }),
  }),
  failure: GlassToolFailure,
}).annotateMerge(actingForLeads)

const PresentPlan = Tool.make(PRESENT_PLAN_TOOL, {
  description:
    "For a Thread a Lead started on an Issue: shows the user the plan you wrote for that Issue, for them to answer its questions and approve it. Use it only when the Lead asked you for a plan. Save the whole plan with save_glass_doc first and name that Doc here. The user sees the short plan you give here beside your chat and can write to you about it. The Lead isn't told, and a new Thread builds the plan from the Doc once the user approves it, so don't build it yourself. Then end your Turn. When the user asks for a change, first replace the Doc, then call this again with the new plan, and only then say it's changed. When they only ask a question, just answer it.",
  parameters: Schema.Struct({
    doc: Schema.String.annotate({
      description: "The name of the Doc that holds the whole plan, without .md.",
    }),
    plan: Plan.annotate({
      description:
        'The short plan the user decides from. It needs an answer, and on every question a lean and options with one recommended, such as {"answer":"Save failed webhooks to a queue and retry them with backoff.","figures":[{"mermaid":"flowchart LR\\n  A[Webhook fails] --> B[Saved to queue] --> C[Retried with backoff] --> D[Inbox]","caption":"What happens to a failed webhook"}],"questions":[{"ask":"How should a failed webhook retry?","lean":"I would use a queue, because Glass restarts often.","options":[{"label":"Retry from a queue","recommended":true,"tradeoffs":[{"quality":"Survives a restart","level":"High","because":"retries are saved"},{"quality":"Small change","level":"Low","because":"a table and two PRs"}]},{"label":"Retry inline","tradeoffs":[{"quality":"Survives a restart","level":"Low","because":"a restart loses retries"},{"quality":"Small change","level":"High","because":"one small PR"}]}]},{"ask":"When should it give up?","lean":"I would stop after a day, because a late webhook helps nobody.","skippable":true,"options":[{"label":"After a day","recommended":true},{"label":"Never"}]}],"ownChoices":["Retries keep the order the webhooks arrived in."]}.',
    }),
  }),
  success: PlannedIssue,
  failure: GlassToolFailure,
}).annotateMerge(acting.pipe(Context.merge(forThreads)))

export const IssueTools = Toolkit.make(FileIssue, ChangeIssue, SayWhereIssueStands, PresentPlan)

const notALead = new GlassToolFailure({
  message:
    "Only a Lead has Issues, and you aren't one. A Lead is a Thread the user starts as one from Threads.",
})

const notOnAnIssue = new GlassToolFailure({
  message: "Only a Thread that a Lead started on an Issue can present a plan, and you aren't one.",
})

export const IssueToolHandlers = IssueTools.toLayer(
  Effect.gen(function* () {
    const issues = yield* Issues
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
      leadId: string,
      { pullRequest, head }: IssueReadyPullRequest,
    ) {
      const listed = yield* first(threadPullRequests.watch()).pipe(Effect.mapError(explained))
      const all = yield* first(threads.watch()).pipe(Effect.mapError(explained))
      const started = new Set(all.flatMap((one) => (one.startedBy === leadId ? [one.id] : [])))
      const reference = referenceText(pullRequest)

      const found = listed.find(
        ({ ref, threadId }) => started.has(threadId) && sameReference(ref, pullRequest),
      )

      if (found === undefined)
        return yield* new GlassToolFailure({
          message: `${reference} isn't the PR of any Thread you started. Name only a PR one of your Threads opened. If one opened it just now, try again in a moment.`,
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

    return IssueTools.of({
      file_issue: (filed) =>
        asLead((leadId) =>
          issues.file(leadId, filed).pipe(
            Effect.mapError(explained),
            Effect.map((issue) => ({ issue })),
          ),
        ),
      change_issue: ({ number, title, description }) =>
        asLead((leadId) =>
          issues.describe(leadId, number, { title, description }).pipe(
            Effect.mapError(explained),
            Effect.map((issue) => ({ issue })),
          ),
        ),
      say_where_issue_stands: ({ number, standing }) =>
        asLead(
          Effect.fnUntraced(function* (leadId) {
            const ready = Predicate.isTagged(standing, "InProgress") ? standing.ready : undefined

            const checked = ready === undefined ? {} : yield* checkReady(leadId, ready)

            if (Predicate.isTagged(standing, "NeedsYou")) yield* checkFigures(standing.decision)

            const issue = yield* issues
              .stand(leadId, number, standing)
              .pipe(Effect.mapError(explained))

            if (!Predicate.isTagged(standing, "Done")) return { issue, ...checked }

            const waiting = (yield* first(issues.watch())).flatMap((other) =>
              other.leadId === leadId &&
              Predicate.isTagged(other.standing, "InProgress") &&
              other.standing.waitsFor === number
                ? [`Issue ${other.number}`]
                : [],
            )

            return waiting.length === 0
              ? { issue }
              : { issue, note: `Waited for this one, so go on now: ${waiting.join(", ")}.` }
          }),
        ),
      present_plan: ({ doc, plan }) =>
        Effect.gen(function* () {
          const threadId = yield* callingThread(notOnAnIssue)
          const on = yield* threads.issueOf(threadId)

          if (on === null) return yield* notOnAnIssue

          yield* checkFigures(plan)

          const { name } = yield* docs.read(doc).pipe(Effect.mapError(explained))

          return yield* issues
            .present(on.leadId, on.number, { threadId, doc: name, plan })
            .pipe(Effect.mapError(explained))
        }),
    })
  }),
)
