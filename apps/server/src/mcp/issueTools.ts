import {
  Issue,
  IssueDescription,
  type IssueReadyPullRequest,
  IssueStanding,
  IssueTitle,
  referenceKey,
  referenceText,
} from "@glass/contracts"
import { Context, Effect, Predicate, Schema } from "effect"
import { Tool, Toolkit } from "effect/ai"
import { Issues } from "../Issues"
import { ThreadPullRequests } from "../ThreadPullRequests"
import { Threads } from "../Threads"
import { acting, callingLead, explained, first, GlassToolFailure } from "./glassTools"
import { forLeadsAndTheGlobalChat } from "./toolAudience"

const IssueNumber = Schema.Int.annotate({
  description: "The Issue's number among your Issues, from file_issue.",
})

const actingForLeads = acting.pipe(Context.merge(forLeadsAndTheGlobalChat))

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
}).annotateMerge(actingForLeads)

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
}).annotateMerge(actingForLeads)

const SayWhereIssueStands = Tool.make("say_where_issue_stands", {
  description:
    "For a Lead: says where one of your Issues stands. InProgress while work goes on; NeedsYou with one line saying what the user must decide or answer, which the user sees first; Done once you judge the work done. An Issue whose PR waits for reviews or a merge stays InProgress. Once you have checked its PR and have nothing to send back, name the PR and the head commit you read in ready: the user sees it as ready for them while that commit is its head and nothing else is in its way. A new commit withdraws that, so check the PR again and name the new head. Setting InProgress without ready withdraws it too. A merged PR or a finished Thread reaches you as an Update, and you decide what it means for the Issue.",
  parameters: Schema.Struct({
    number: IssueNumber,
    standing: IssueStanding.annotate({
      description:
        'Where the Issue stands, such as {"_tag":"InProgress"}, {"_tag":"InProgress","ready":{"pullRequest":{"owner":"octo-org","repo":"glass","number":8357},"head":"<revision.head>"}}, {"_tag":"NeedsYou","what":"Pick a name for the setting"} or {"_tag":"Done"}.',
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
      yield* issues.find(leadId, number).pipe(Effect.mapError(explained))

      const reference = referenceText(pullRequest)

      const [started, listed] = yield* Effect.all(
        [first(threads.watch()), first(threadPullRequests.watch())],
        { concurrency: "unbounded" },
      ).pipe(Effect.mapError(explained))

      const working = new Set(
        started
          .filter(({ startedBy, issue }) => startedBy === leadId && issue === number)
          .map(({ id }) => id),
      )

      const found = listed.find(
        ({ threadId, ref }) =>
          working.has(threadId) && referenceKey(ref) === referenceKey(pullRequest),
      )

      if (found === undefined)
        return yield* new GlassToolFailure({
          message: `${reference} isn't the PR of any Thread working on Issue ${number}. Name only a PR one of the Issue's Threads opened. If one opened it just now, try again in a moment.`,
        })

      if (!Predicate.isTagged(found.state, "Open"))
        return yield* new GlassToolFailure({
          message: `${reference} has already ${Predicate.isTagged(found.state, "Merged") ? "merged" : "closed"}, so it can't be ready for the user.`,
        })

      const current = found.state.head

      if (current === head) return {}

      if (current?.startsWith(head))
        return yield* new GlassToolFailure({
          message: `"${head}" is a shortened commit. Name the full head commit you checked, as read_pull_request returns it in revision.head.`,
        })

      return {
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
