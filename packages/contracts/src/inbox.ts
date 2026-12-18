import { Match, Predicate, Schema } from "effect"
import { SwarmMember } from "./swarm"
import { CheckIn } from "./checkIn"
import { IssueDescription, IssueNeedsYou, IssueTitle, IssueReview } from "./issue"
import { OutsideAgentRequest } from "./outsideAgent"
import {
  Image,
  LeadMark,
  Thread,
  PermissionRequestPart,
  QuestionPart,
  type RequestPart,
  TurnEnd,
} from "./thread"
import { PullRequestSummary } from "./pullRequestList"
import { Revision } from "./revision"

const WaitingRequestParts = Schema.NonEmptyArray(
  Schema.Union([PermissionRequestPart, QuestionPart]),
)

export const WaitingRequests = Schema.TaggedStruct("WaitingRequests", {
  requests: WaitingRequestParts,
})

export const TurnFinished = Schema.TaggedStruct("TurnFinished", { ended: TurnEnd })

export const TurnSeen = Schema.Struct({
  threadId: Schema.String,
  endedAt: Schema.DateTimeUtcFromString,
})

export type TurnSeen = typeof TurnSeen.Type

const ThreadReason = Schema.Union([WaitingRequests, TurnFinished])

export const InboxThread = Schema.TaggedStruct("Thread", {
  thread: Thread,
  reasons: Schema.NonEmptyArray(ThreadReason),
  since: Schema.DateTimeUtcFromString,
})

export type InboxThread = typeof InboxThread.Type

export const PullRequestMerge = Schema.Struct({
  pullRequestId: Schema.String,
  revision: Revision,
})

export type PullRequestMerge = typeof PullRequestMerge.Type

export const IssueLead = Schema.Struct({ id: Schema.String, name: Schema.String, mark: LeadMark })

export type IssueLead = typeof IssueLead.Type

export const IssueStalled = Schema.TaggedStruct("Stalled", {
  review: Schema.optionalKey(IssueReview),
})

export const IssueReason = Schema.Union([IssueNeedsYou, IssueStalled])

export type IssueReason = typeof IssueReason.Type

export const InboxMergeAsk = Schema.Struct({
  ...PullRequestMerge.fields,
  pullRequest: PullRequestSummary,
  threadId: Schema.NullOr(Schema.String),
})

export type InboxMergeAsk = typeof InboxMergeAsk.Type

export const InboxIssue = Schema.TaggedStruct("Issue", {
  lead: IssueLead,
  number: Schema.Int,
  title: IssueTitle,
  description: IssueDescription,
  reason: IssueReason,
  merge: Schema.NullOr(InboxMergeAsk),
  since: Schema.DateTimeUtcFromString,
})

export type InboxIssue = typeof InboxIssue.Type

export const InputType = Schema.Literals(["question", "approval", "review", "action"])

export type InputType = typeof InputType.Type

export const InputAttachmentName = Schema.Trimmed.check(
  Schema.isNonEmpty(),
  Schema.isMaxLength(200),
)

export const InputAttachment = Schema.Union([
  Schema.Struct({
    name: InputAttachmentName,
    markdown: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(100_000)),
  }),
  Schema.Struct({ name: InputAttachmentName, ...Image.fields }),
])

export type InputAttachment = typeof InputAttachment.Type

export const InputPending = Schema.TaggedStruct("Pending", { requestId: Schema.String })

export type InputPending = typeof InputPending.Type

export const InputRequest = Schema.Struct({ type: InputType, blocking: Schema.Boolean })

export type InputRequest = typeof InputRequest.Type

export const AgentInput = Schema.TaggedStruct("AgentInput", {
  id: Schema.String,
  ...InputRequest.fields,
  title: Schema.String,
  message: Schema.NullOr(Schema.String),
  attachments: Schema.Array(Schema.Struct({ name: InputAttachmentName })),
  choices: Schema.Array(Schema.String),
  askedBy: Schema.String,
  since: Schema.DateTimeUtcFromString,
})

export type AgentInput = typeof AgentInput.Type

export const InboxGlobalChat = Schema.TaggedStruct("GlobalChat", {
  requests: WaitingRequestParts,
  since: Schema.DateTimeUtcFromString,
})

export type InboxGlobalChat = typeof InboxGlobalChat.Type

export const InputChoice = Schema.TaggedStruct("Choice", {
  choice: Schema.String,
  context: Schema.optionalKey(Schema.Trimmed.check(Schema.isNonEmpty())),
})

export const InputText = Schema.TaggedStruct("Text", {
  text: Schema.Trimmed.check(Schema.isNonEmpty()),
})

export const AgentInputAnswer = Schema.Union([InputChoice, InputText])

export type AgentInputAnswer = typeof AgentInputAnswer.Type

export class AgentInputNotWaiting extends Schema.TaggedError<AgentInputNotWaiting>()(
  "AgentInputNotWaiting",
  {},
) {}

export const InputAnswered = Schema.TaggedStruct("Answered", {
  answer: Schema.String,
  context: Schema.optionalKey(Schema.String),
  by: Schema.Literals(["choice", "text"]),
})

export const InputTimedOut = Schema.TaggedStruct("TimedOut", {})

export const InputCancelled = Schema.TaggedStruct("Cancelled", {})

export const InputResult = Schema.Union([InputAnswered, InputTimedOut, InputCancelled])

export type InputResult = typeof InputResult.Type

export const InboxRecruit = Schema.TaggedStruct("SwarmRecruit", {
  swarmId: Schema.String,
  objective: Schema.String,
  inviter: Schema.String,
  member: SwarmMember,
  since: Schema.DateTimeUtcFromString,
})

export type InboxRecruit = typeof InboxRecruit.Type

export const AgentInboxItem = Schema.Union([
  InboxThread,
  InboxIssue,
  AgentInput,
  CheckIn,
  OutsideAgentRequest,
  InboxGlobalChat,
])

export const InboxItem = Schema.Union([...AgentInboxItem.members, InboxRecruit])

export type InboxItem = typeof InboxItem.Type

export const InboxItems = Schema.Array(InboxItem)

export type InboxItems = typeof InboxItems.Type

export const inboxGroups = ["stopped", "waiting"] as const

export type InboxGroup = (typeof inboxGroups)[number]

const nativeInput = (part: RequestPart): InputRequest => ({
  type: Predicate.isTagged(part, "PermissionRequest") ? "approval" : "question",
  blocking: true,
})

export const inputRequestsOf = (item: InboxItem): ReadonlyArray<InputRequest> =>
  Match.valueTags(item, {
    Thread: ({ reasons }) =>
      reasons.flatMap((reason): InputRequest[] =>
        Predicate.isTagged(reason, "WaitingRequests")
          ? reason.requests.map(nativeInput)
          : [{ type: "action", blocking: true }],
      ),
    GlobalChat: ({ requests }) => requests.map(nativeInput),
    Issue: ({ reason }): InputRequest[] => {
      if (Predicate.isTagged(reason, "Stalled")) return [{ type: "action", blocking: true }]

      if (reason.merge) return [{ type: "approval", blocking: false }]

      return [{ type: reason.choices ? "question" : "action", blocking: true }]
    },
    AgentInput: ({ type, blocking }) => [{ type, blocking }],
    CheckIn: ({ blocking }): InputRequest[] => [{ type: "review", blocking }],
    SwarmRecruit: (): InputRequest[] => [{ type: "approval", blocking: false }],
    OutsideAgentRequest: (): InputRequest[] => [{ type: "approval", blocking: false }],
  })

export const inboxGroupOf = (item: InboxItem): InboxGroup =>
  inputRequestsOf(item).some(({ blocking }) => blocking) ? "stopped" : "waiting"
