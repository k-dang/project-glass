import {
  type Decision,
  IssueNeedsYou,
  FollowedRepository,
  type Issue,
  type IssueReason,
  localPlace,
  NeedsYouIssue,
  PartSet,
  StandingIdle,
  Thread,
  type ThreadStanding,
  type Turn,
  TurnEnded,
  TurnStarted,
} from "@glass/contracts"
import { DateTime } from "effect"
import { seedSettledThreads } from "../../server/test/desktopTests"

export const idle = StandingIdle.make({ ended: null, unseen: false })

export const standingOf = (of: Thread, standing: ThreadStanding) => ({ threadId: of.id, standing })

export const asksUser = (
  lead: Thread,
  ask: string,
  options?: ReadonlyArray<string>,
  figures?: Decision["figures"],
) =>
  IssueNeedsYou.make({
    threadId: lead.id,
    askedAt: threadFields.createdAt,
    decision: {
      questions: [{ ask, ...(options && { options: options.map((label) => ({ label })) }) }],
      ...(figures && { figures }),
    },
  })

export const needsYouIssue = (lead: Thread, issue: Issue, reason: IssueReason) =>
  NeedsYouIssue.make({
    lead: { id: lead.id, name: lead.name },
    number: issue.number,
    title: issue.title,
    reason,
    since: issue.changedAt,
  })

export const threadFields = {
  id: "agent-1",
  name: "agent/swift-otter",
  place: localPlace,
  checkout: {
    repository: new FollowedRepository({ owner: "glass-demo", repo: "greeter" }),
    baseBranch: "main",
  },
  branch: "agent/swift-otter",
  harness: "pi",
  model: null,
  effort: null,
  permissionMode: "bypassPermissions",
  localSkills: false,
  createdAt: DateTime.makeUnsafe("2026-10-26T12:00:00Z"),
  sandbox: null,
} as const

export const thread = new Thread(threadFields)

export const otherThreadFields = {
  ...threadFields,
  id: "agent-2",
  name: "agent/calm-heron",
} as const

export const otherThread = new Thread(otherThreadFields)

type TurnSeed = Omit<Turn, "images" | "feedback"> & Partial<Pick<Turn, "images" | "feedback">>

export const turnEvents = ({
  id,
  message,
  images = [],
  context,
  feedback = [],
  sentAt,
  parts,
  ended,
}: TurnSeed) => [
  TurnStarted.make({ turnId: id, message, images, context, feedback, sentAt }),
  ...parts.map((part, index) => PartSet.make({ turnId: id, index, part })),
  ...(ended === null ? [] : [TurnEnded.make({ turnId: id, ended })]),
]

export const settleThreads = (threadIds: ReadonlyArray<string>) =>
  seedSettledThreads(threadIds, DateTime.add(threadFields.createdAt, { days: 1 }))
