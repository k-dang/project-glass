import {
  Issue,
  IssueDescription,
  type IssueMerge,
  IssueDone,
  IssueNeedsYou,
  IssueTitle,
  referenceText,
  type Revision,
} from "@glass/contracts"
import { Context, Effect, Equal, Predicate, Schema } from "effect"
import { Tool, Toolkit } from "effect/ai"
import { GitHubClient } from "../github/GitHubClient"
import { Issues } from "../Issues"
import { PullRequestLists } from "../PullRequestLists"
import { mirroredPullRequest, PullRequestMirror } from "../PullRequestMirror"
import { issueThreadPullRequests, ThreadPullRequests } from "../ThreadPullRequests"
import { Threads } from "../Threads"
import { acting, callingLead, explained, first, GlassToolFailure } from "./glassTools"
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
    'For a Lead: says where one of your Issues stands. InProgress while work goes on; NeedsYou with one line saying what the user must do, such as "merge #8357", which the user sees first; Done once you judge the work done. When what the Issue needs is a merge, also name the PR and the Revision you read in merge, and the user merges it from the Inbox at that Revision; if the PR changes after you ask, read it again and ask again. Once the PR you asked to merge merges, Glass marks the Issue Done; set it back if work remains. If the base or head changes, Glass puts the Issue back in progress and sends you an Update to review it again. A merged PR or a finished Thread reaches you as an Update, and you decide what it means for the Issue.',
  parameters: Schema.Struct({
    number: IssueNumber,
    standing: Schema.Union([
      Schema.TaggedStruct("InProgress", {}),
      IssueNeedsYou,
      IssueDone,
    ]).annotate({
      description:
        'Where the Issue stands, such as {"_tag":"InProgress"}, {"_tag":"NeedsYou","what":"Pick a name for the setting"}, {"_tag":"NeedsYou","what":"merge #8357","merge":{"pullRequest":{"owner":"octo-org","repo":"glass","number":8357},"revision":{"base":"<baseRefOid>","head":"<headRefOid>"}}} or {"_tag":"Done"}.',
    }),
  }),
  success: Schema.Struct({ issue: Issue }),
  failure: GlassToolFailure,
}).annotateMerge(forLeads)

export const IssueTools = Toolkit.make(FileIssue, ChangeIssue, SayWhereIssueStands)

const refused = (message: string) => new GlassToolFailure({ message })

const revisionText = ({ base, head }: Revision) => `base ${base} and head ${head}`

const notALead = new GlassToolFailure({
  message:
    "Only a Lead has Issues, and you aren't one. A Lead is a Thread the user starts as one from Threads.",
})

export const IssueToolHandlers = IssueTools.toLayer(
  Effect.gen(function* () {
    const issues = yield* Issues
    const threads = yield* Threads
    const threadPullRequests = yield* ThreadPullRequests
    const mirror = yield* PullRequestMirror
    const github = yield* GitHubClient
    const lists = yield* PullRequestLists

    const checkMergeAsk = Effect.fnUntraced(function* (
      leadId: string,
      number: number,
      { pullRequest, revision }: IssueMerge,
    ) {
      yield* issues.find(leadId, number).pipe(Effect.mapError(explained))

      const [ofIssue] = issueThreadPullRequests(
        yield* first(threads.watch()).pipe(Effect.mapError(explained)),
        yield* first(threadPullRequests.watch()),
        { leadId, number },
        pullRequest,
      )

      if (ofIssue === undefined)
        return yield* refused(
          `${referenceText(pullRequest)} isn't the Thread's PR of any Thread working on Issue ${number}. Ask for a merge only of a PR one of the Issue's Threads opened.`,
        )

      if (!Predicate.isTagged(ofIssue.state, "Open"))
        return yield* refused(
          `${referenceText(pullRequest)} has already ${Predicate.isTagged(ofIssue.state, "Merged") ? "merged" : "closed"}, so there is nothing to merge.`,
        )

      const saved = yield* mirror.saved
      const mirrored = saved === undefined ? undefined : mirroredPullRequest(saved, pullRequest)

      if (mirrored === undefined)
        return yield* refused(
          `Glass hasn't read ${referenceText(pullRequest)} yet. Try again in a moment.`,
        )

      const current = yield* github.currentRevision(mirrored.id).pipe(Effect.mapError(explained))

      return yield* Equal.equals(current, revision)
        ? Effect.void
        : refused(
            `The Revision with ${revisionText(revision)} isn't ${referenceText(pullRequest)}'s current one, which has ${revisionText(current)}. Read the PR at its current Revision, and ask again if it still needs merging.`,
          )
    })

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
        asLead(
          Effect.fnUntraced(function* (leadId) {
            const merge = Predicate.isTagged(standing, "NeedsYou") ? standing.merge : undefined

            if (merge !== undefined) yield* checkMergeAsk(leadId, number, merge)

            const stood = yield* issues
              .stand(leadId, number, standing)
              .pipe(Effect.mapError(explained))

            if (merge !== undefined) yield* lists.refreshSoon

            return stood
          }),
        ),
    })
  }),
)
