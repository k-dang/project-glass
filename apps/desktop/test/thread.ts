import {
  type Decision,
  FollowedRepository,
  type LeadQuestion,
  localPlace,
  NeedsYouLeadQuestion,
  PartSet,
  StandingIdle,
  Thread,
  type ThreadStanding,
  type Turn,
  TurnEnded,
  TurnStarted,
} from "@glass/contracts"
import { DateTime } from "effect"
import { asks } from "../../server/test/asks"
import { seedSettledThreads } from "../../server/test/desktopTests"

export const idle = StandingIdle.make({ ended: null, unseen: false })

export const standingOf = (of: Thread, standing: ThreadStanding) => ({ threadId: of.id, standing })

export const asksUser = (
  ask: string,
  options?: ReadonlyArray<string>,
  figures?: Decision["figures"],
): LeadQuestion => ({
  askedAt: threadFields.createdAt,
  decision: { ...asks(ask, options), ...(figures && { figures }) },
})

export const askedAbout = (of: Thread, question: LeadQuestion | null) =>
  // oxlint-disable-next-line typescript/no-misused-spread -- The fields go straight back into Thread.
  new Thread({ ...of, question })

export const needsYouLeadQuestion = (lead: Thread, { id, name }: Thread, question: LeadQuestion) =>
  NeedsYouLeadQuestion.make({ lead: { id: lead.id, name: lead.name }, id, name, question })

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
