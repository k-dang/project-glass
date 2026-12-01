import { Issue, IssueDescription, IssueStanding, IssueTitle } from "@glass/contracts"
import { Context, Effect, Option, Predicate, Schema, Stream } from "effect"
import { Tool, Toolkit } from "effect/ai"
import { Issues } from "../Issues"
import { Threads } from "../Threads"
import { acting, explained, GlassToolFailure } from "./glassTools"
import { McpCaller } from "./McpCredentials"
import { forThreadsAndTheGlobalChat } from "./toolAudience"

const IssueNumber = Schema.Int.annotate({
  description: "The Issue's number among your Issues, from file_issue.",
})

const forLeads = acting.pipe(Context.merge(forThreadsAndTheGlobalChat))

const FileIssue = Tool.make("file_issue", {
  description:
    "For a Lead: files an Issue, a piece of work you take on, with a title and a description in plain words. Glass numbers it among your Issues and starts it in progress. File one for each piece of work, such as a request from the user or a problem you found within your Mandate, before you create Threads for it. The user reads your Issues beside your transcript and doesn't edit them. An Issue is Glass's own record, not a GitHub issue or a To-do.",
  parameters: Schema.Struct({
    title: IssueTitle.annotate({ description: "A short title in one line." }),
    description: IssueDescription.annotate({
      description: "What the work is and why, in plain words the user can read on its own.",
    }),
  }),
  success: Schema.Struct({ issue: Issue }),
  failure: GlassToolFailure,
}).annotateMerge(forLeads)

const ChangeIssue = Tool.make("change_issue", {
  description:
    "For a Lead: changes the title or description of one of your Issues, leaving where it stands as it is. Pass only what changes.",
  parameters: Schema.Struct({
    number: IssueNumber,
    title: Schema.optional(IssueTitle),
    description: Schema.optional(IssueDescription),
  }),
  success: Schema.Struct({ issue: Issue }),
  failure: GlassToolFailure,
}).annotateMerge(forLeads)

const SayWhereIssueStands = Tool.make("say_where_issue_stands", {
  description:
    'For a Lead: says where one of your Issues stands. InProgress while work goes on; NeedsYou with one line saying what the user must do, such as "merge #8357", which the user sees first; Done once you judge the work done. Glass changes no Issue by itself: a merged PR or a finished Thread reaches you as an Update, and you decide what it means for the Issue.',
  parameters: Schema.Struct({
    number: IssueNumber,
    standing: IssueStanding.annotate({
      description:
        'Where the Issue stands, such as {"_tag":"InProgress"}, {"_tag":"NeedsYou","what":"merge #8357"} or {"_tag":"Done"}.',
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

    const callingLead = Effect.gen(function* () {
      const caller = yield* McpCaller.current

      if (!Predicate.isTagged(caller, "Thread")) return yield* notALead

      const listed = yield* threads.watch().pipe(
        Stream.runHead,
        Effect.map(Option.getOrElse(() => [])),
        Effect.mapError(explained),
      )

      const thread = listed.find(({ id }) => id === caller.threadId)

      if (thread === undefined || thread.lead === null) return yield* notALead

      return thread.id
    })

    return IssueTools.of({
      file_issue: (filed) =>
        callingLead.pipe(
          Effect.flatMap((leadId) => issues.file(leadId, filed).pipe(Effect.mapError(explained))),
          Effect.map((issue) => ({ issue })),
        ),
      change_issue: ({ number, title, description }) =>
        Effect.gen(function* () {
          const leadId = yield* callingLead

          if (title === undefined && description === undefined)
            return yield* new GlassToolFailure({ message: "Pass a title or a description." })

          const issue = yield* issues
            .change(leadId, number, { title, description })
            .pipe(Effect.mapError(explained))

          return { issue }
        }),
      say_where_issue_stands: ({ number, standing }) =>
        callingLead.pipe(
          Effect.flatMap((leadId) =>
            issues.change(leadId, number, { standing }).pipe(Effect.mapError(explained)),
          ),
          Effect.map((issue) => ({ issue })),
        ),
    })
  }),
)
