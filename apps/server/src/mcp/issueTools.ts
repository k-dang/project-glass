import { Issue, IssueDescription, IssueDone, IssueNeedsYou, IssueTitle } from "@glass/contracts"
import { Context, Effect, Schema } from "effect"
import { Tool, Toolkit } from "effect/ai"
import { Issues } from "../Issues"
import { Threads } from "../Threads"
import { acting, callingLead, explained, GlassToolFailure } from "./glassTools"
import { forThreadsAndTheGlobalChat } from "./toolAudience"

const IssueNumber = Schema.Int.annotate({
  description: "The Issue's number among your Issues, from file_issue.",
})

const forLeads = acting.pipe(Context.merge(forThreadsAndTheGlobalChat))

const ShortTitle = IssueTitle.annotate({
  description: "What the work is, in a few plain words.",
})

const OneSentence = IssueDescription.annotate({
  description:
    "One plain sentence adding what the title doesn't say, such as why the work matters. Don't restate the title.",
})

const FileIssue = Tool.make("file_issue", {
  description:
    "For a Lead: files an Issue, a piece of work you take on, with a short title and a one-sentence description in plain words. Glass numbers it among your Issues and starts it in progress. File one for each independent piece of work that needs a Thread, asked for by the user or found within your Mandate, before you create the Thread. A follow-up to work an Issue covers stays on that Issue, even a Done one, and what you can answer or do yourself needs none. The user reads your Issues beside your transcript and doesn't edit them. An Issue is Glass's own record, not a GitHub issue or a To-do.",
  parameters: Schema.Struct({
    title: ShortTitle,
    description: OneSentence,
  }),
  success: Schema.Struct({ issue: Issue }),
  failure: GlassToolFailure,
}).annotateMerge(forLeads)

const ChangeIssue = Tool.make("change_issue", {
  description:
    "For a Lead: changes the title or description of one of your Issues, leaving where it stands as it is. Pass only what changes.",
  parameters: Schema.Struct({
    number: IssueNumber,
    title: Schema.optional(ShortTitle),
    description: Schema.optional(OneSentence),
  }),
  success: Schema.Struct({ issue: Issue }),
  failure: GlassToolFailure,
}).annotateMerge(forLeads)

const SayWhereIssueStands = Tool.make("say_where_issue_stands", {
  description:
    "For a Lead: says where one of your Issues stands. InProgress while work goes on; NeedsYou with one line saying what the user must decide or answer, which the user sees first; Done once you judge the work done. An Issue whose PR waits for reviews or a merge stays InProgress. A merged PR or a finished Thread reaches you as an Update, and you decide what it means for the Issue.",
  parameters: Schema.Struct({
    number: IssueNumber,
    standing: Schema.Union([
      Schema.TaggedStruct("InProgress", {}),
      IssueNeedsYou,
      IssueDone,
    ]).annotate({
      description:
        'Where the Issue stands, such as {"_tag":"InProgress"}, {"_tag":"NeedsYou","what":"Pick a name for the setting"} or {"_tag":"Done"}.',
    }),
  }),
  success: Schema.Struct({ issue: Issue }),
  failure: GlassToolFailure,
}).annotateMerge(forLeads)

export const IssueTools = Toolkit.make(FileIssue, ChangeIssue, SayWhereIssueStands)

const notALead = new GlassToolFailure({
  message:
    "Only a Lead has Issues, and you aren't one. A Lead is a Thread the user starts as one from Threads.",
})

export const IssueToolHandlers = IssueTools.toLayer(
  Effect.gen(function* () {
    const issues = yield* Issues
    const threads = yield* Threads

    const asLead = (work: (leadId: string) => Effect.Effect<Issue, GlassToolFailure>) =>
      callingLead(threads, notALead).pipe(
        Effect.flatMap((lead) => work(lead.id)),
        Effect.map((issue) => ({ issue })),
      )

    return IssueTools.of({
      file_issue: (filed) =>
        asLead((leadId) => issues.file(leadId, filed).pipe(Effect.mapError(explained))),
      change_issue: ({ number, title, description }) =>
        asLead((leadId) =>
          issues.describe(leadId, number, { title, description }).pipe(Effect.mapError(explained)),
        ),
      say_where_issue_stands: ({ number, standing }) =>
        asLead((leadId) => issues.stand(leadId, number, standing).pipe(Effect.mapError(explained))),
    })
  }),
)
