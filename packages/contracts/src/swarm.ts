import { Schema } from "effect"
import { AgentHarness, PermissionMode } from "./harness"
import { FollowedRepository } from "./followedRepository"
import { MessageText, ModelChoice } from "./thread"

export const SwarmPeer = Schema.Struct({
  harness: AgentHarness,
  ...ModelChoice.fields,
})

export type SwarmPeer = typeof SwarmPeer.Type

export const Recruitment = Schema.Union([
  Schema.Literal("ask"),
  Schema.Literal("fixed"),
  Schema.Struct({ limit: Schema.Int.check(Schema.isGreaterThan(0)) }),
])

export type Recruitment = typeof Recruitment.Type

export const AddSwarmMember = Schema.Struct({
  id: Schema.String,
  requestId: Schema.String.check(Schema.isUUID()),
  ...SwarmPeer.fields,
  purpose: MessageText,
})

export type AddSwarmMember = typeof AddSwarmMember.Type

export const NewSwarm = Schema.Struct({
  id: Schema.String.check(Schema.isUUID(), Schema.isLowercased()),
  repository: FollowedRepository,
  baseBranch: MessageText,
  objective: MessageText,
  permissionMode: PermissionMode,
  recruitment: Recruitment,
  peers: Schema.NonEmptyArray(SwarmPeer),
})

export type NewSwarm = typeof NewSwarm.Type

export const SwarmMember = Schema.Struct({
  ...SwarmPeer.fields,
  threadId: Schema.String,
  name: Schema.String,
  since: Schema.DateTimeUtcFromString,
  resolvedModel: Schema.optionalKey(Schema.String),
  automatic: Schema.optionalKey(Schema.Boolean),
  requestId: Schema.optionalKey(Schema.String),
  invitedBy: Schema.NullOr(Schema.String),
  purpose: Schema.NullOr(Schema.String),
  state: Schema.Literals(["proposed", "invited", "joined", "left", "declined", "failed"]),
  problem: Schema.NullOr(Schema.String),
  doing: Schema.NullOr(Schema.String),
})

export type SwarmMember = typeof SwarmMember.Type

export const Assignment = Schema.Struct({
  work: MessageText,
  progress: Schema.Literals(["planned", "in progress", "blocked", "done"]),
  blocker: Schema.NullOr(MessageText),
})

export type Assignment = typeof Assignment.Type

export const PlanEdit = Schema.Struct({
  planVersion: Schema.Int,
  summary: Schema.optionalKey(Schema.String),
  changes: Schema.optionalKey(
    Schema.NonEmptyArray(
      Schema.Struct({
        threadId: Schema.String,
        assignment: Schema.NullOr(Assignment),
      }),
    ),
  ),
})

export type PlanEdit = typeof PlanEdit.Type

export const Swarm = Schema.Struct({
  id: NewSwarm.fields.id,
  repository: FollowedRepository,
  baseBranch: Schema.String,
  objective: Schema.String,
  permissionMode: PermissionMode,
  recruitment: Recruitment,
  createdAt: Schema.DateTimeUtcFromString,
  prepared: Schema.Boolean,
  on: Schema.Boolean,
  plan: Schema.Struct({
    summary: Schema.String,
    assignments: Schema.Record(Schema.String, Assignment),
  }),
  planVersion: Schema.Int,
  members: Schema.NonEmptyArray(SwarmMember),
})

export type Swarm = typeof Swarm.Type

export const SwarmPost = Schema.Struct({
  id: Schema.String,
  author: Schema.NullOr(Schema.String),
  audience: Schema.Literals(["public", "peers"]),
  recipient: Schema.NullOr(Schema.String),
  text: MessageText,
  planVersion: Schema.NullOr(Schema.Int),
  sentAt: Schema.DateTimeUtcFromString,
})

export type SwarmPost = typeof SwarmPost.Type

export const SendSwarmMessage = Schema.Struct({
  id: Schema.String,
  messageId: Schema.String.check(Schema.isUUID(), Schema.isLowercased()),
  audience: SwarmPost.fields.audience,
  recipient: SwarmPost.fields.recipient,
  text: SwarmPost.fields.text,
})

export type SendSwarmMessage = typeof SendSwarmMessage.Type

export const SwarmReceipt = Schema.Struct({
  id: Schema.String,
  threadId: Schema.String,
  state: Schema.Literals(["pending", "queued", "started", "undelivered"]),
  problem: Schema.NullOr(Schema.String),
})

export type SwarmReceipt = typeof SwarmReceipt.Type

export const SwarmMessage = Schema.Struct({
  ...SwarmPost.fields,
  deliveries: Schema.Array(SwarmReceipt),
})

export type SwarmMessage = typeof SwarmMessage.Type
