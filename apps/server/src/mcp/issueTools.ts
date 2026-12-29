import {
  Issue,
  IssueDescription,
  type IssueReadyPullRequest,
  IssueStanding,
  IssueTitle,
  referenceText,
  sameReference,
} from "@glass/contracts"
import { Context, Effect, Predicate, Schema } from "effect"
import { Tool, Toolkit } from "effect/ai"
import { Issues } from "../Issues"
import { ThreadPullRequests } from "../ThreadPullRequests"
import { Threads } from "../Threads"
import { acting, callingLead, explained, first, GlassToolFailure } from "./glassTools"
import { forLeads } from "./toolAudience"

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
    "For a Lead: says where one of your Issues stands. InProgress while work goes on; NeedsYou with one line saying what the user must decide or answer, which the user sees first; Done once you judge the work done. An Issue whose PR waits for reviews or a merge stays InProgress. Once you have checked its PR and have nothing to send back, name the PR and the head commit you read in ready: the user sees it as ready for them while that commit is its head and nothing else is in its way. A new commit withdraws that, so check the PR again and name the new head. Setting InProgress without ready withdraws it too. An Issue names one ready PR at a time. A merged PR Glass tells you about, or a finished Thread, reaches you as an Update, and you decide what it means for the Issue. When the user must choose how work goes before you start it, give a plan in NeedsYou instead of choices: the one-sentence plan you recommend, a small Mermaid figure or two, one to four questions with two to four options each, and folded details. Glass shows it as a card in your chat, where the user picks an option for each question, can add words, and sends it all as one message. In that message, '(your default)' marks a skippable question they left to you. To revise it after the user replies, call this again with the new plan.",
  parameters: Schema.Struct({
    number: IssueNumber,
    standing: IssueStanding.annotate({
      description:
        'Where the Issue stands, such as {"_tag":"InProgress"}, {"_tag":"InProgress","ready":{"pullRequest":{"owner":"octo-org","repo":"glass","number":8357},"head":"<revision.head>","mergeFinishesIssue":true}}, {"_tag":"NeedsYou","what":"Pick a name for the setting"}, {"_tag":"NeedsYou","what":"Choose how failed webhooks retry","plan":{"answer":"Save failed webhooks to a queue and retry them with backoff.","figures":[{"mermaid":"flowchart LR\\n  A[Webhook fails] --> B[Saved to queue] --> C[Retried with backoff] --> D[Inbox]","caption":"What happens to a failed webhook"}],"questions":[{"ask":"How should a failed webhook retry?","lean":"I would use a queue, because Glass restarts often.","options":[{"label":"Retry from a queue","recommended":true,"tradeoffs":[{"quality":"Survives a restart","level":"High","because":"retries are saved"},{"quality":"Small change","level":"Low","because":"a table and two PRs"}]},{"label":"Retry inline","tradeoffs":[{"quality":"Survives a restart","level":"Low","because":"a restart loses retries"},{"quality":"Small change","level":"High","because":"one small PR"}]}]},{"ask":"When should it give up?","lean":"I would stop after a day, because a late webhook helps nobody.","skippable":true,"options":[{"label":"After a day","recommended":true},{"label":"Never"}]}],"details":[{"title":"What the Thread will do","markdown":"1. Add a table.\\n2. Retry what is due on a Schedule."}]}} or {"_tag":"Done"}.',
    }),
  }),
  success: Schema.Struct({
    issue: Issue,
    note: Schema.optionalKey(Schema.String).annotate({
      description: "Why the PR you named doesn't show as ready yet.",
    }),
  }),
  failure: GlassToolFailure,
}).annotateMerge(actingForLeads)

export const IssueTools = Toolkit.make(FileIssue, ChangeIssue, SayWhereIssueStands)

const notALead = new GlassToolFailure({
  message:
    "Only a Lead has Issues, and you aren't one. A Lead is a Thread the user starts as one from Threads.",
})

export const IssueToolHandlers = IssueTools.toLayer(
  Effect.gen(function* () {
    const issues = yield* Issues
    const threads = yield* Threads
    const threadPullRequests = yield* ThreadPullRequests

    const asLead = <A>(work: (leadId: string) => Effect.Effect<A, GlassToolFailure>) =>
      callingLead(threads, notALead).pipe(Effect.flatMap((lead) => work(lead.id)))

    const checkReady = Effect.fnUntraced(function* (
      leadId: string,
      number: number,
      { pullRequest, head }: IssueReadyPullRequest,
    ) {
      const issue = yield* issues.find(leadId, number).pipe(Effect.mapError(explained))
      const listed = yield* first(threadPullRequests.watch()).pipe(Effect.mapError(explained))
      const reference = referenceText(pullRequest)

      const found = issue.pullRequests.some((ref) => sameReference(ref, pullRequest))
        ? listed.find(({ ref }) => sameReference(ref, pullRequest))
        : undefined

      if (found === undefined)
        return yield* new GlassToolFailure({
          message: `${reference} isn't the PR of any Thread working on Issue ${number}. Name only a PR one of the Issue's Threads opened. If one opened it just now, try again in a moment.`,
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

            if (Predicate.isTagged(standing, "NeedsYou") && standing.plan && standing.choices)
              return yield* new GlassToolFailure({
                message:
                  "A plan's questions hold the user's choices. Leave out choices when you give a plan.",
              })
            const checked = ready === undefined ? {} : yield* checkReady(leadId, number, ready)

            const issue = yield* issues
              .stand(leadId, number, standing)
              .pipe(Effect.mapError(explained))

            return { issue, ...checked }
          }),
        ),
    })
  }),
)
