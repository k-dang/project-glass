import {
  Thread,
  AgentCommand,
  AgentHarness,
  ChangedFile,
  HarnessSettings,
  HarnessStatuses,
  ThreadFile,
  AgentStatusesChanged,
  MessageWithContext,
  ModelChoice,
  NamedPaths,
  PartAppended,
  PartSet,
  HostAnswer,
  RequestNotWaiting,
  ToolCallStatusSet,
  TurnEnded,
  TurnStarted,
} from "@glass/contracts"
import { Effect, Schema, SchemaTransformation } from "effect"
import { McpSchema } from "effect/ai"
import type { ChildProcess } from "node:child_process"
import { randomBytes } from "node:crypto"
import { resolve } from "node:path"
import { Readable } from "node:stream"
import { text } from "node:stream/consumers"
import { Rpc, RpcGroup } from "effect/rpc"
import { Hello } from "./hostAddress"
import { DeliveredMessage, DeliveredTurn } from "./deliveredMessage"
import { warn } from "../diagnosticLog"

export const SteersNotTakenIn = Schema.Array(MessageWithContext)

export type SteersNotTakenIn = typeof SteersNotTakenIn.Type

const HostTurnEnded = Schema.TaggedStruct("TurnEnded", {
  ...TurnEnded.fields,
  steersNotTakenIn: Schema.optional(SteersNotTakenIn),
})

export const HostEvent = Schema.Union([
  TurnStarted,
  PartSet,
  PartAppended,
  ToolCallStatusSet,
  HostTurnEnded,
  AgentStatusesChanged,
])

export type HostEvent = typeof HostEvent.Type

export const JournalEntry = Schema.Struct({
  sequence: Schema.Int,
  threadId: Schema.String,
  event: HostEvent,
})

export type JournalEntry = typeof JournalEntry.Type

export const HOST_PROTOCOL = 28

export class HostReplaced extends Schema.TaggedError<HostReplaced>()("HostReplaced", {}) {}

export const newHostToken = () => randomBytes(32).toString("base64url")

const HostFolder = Schema.String.pipe(
  Schema.decodeTo(
    Schema.String,
    SchemaTransformation.transform({
      decode: (folder) => resolve(folder),
      encode: (folder) => folder,
    }),
  ),
)

export const PlacedFile = Schema.Struct({ path: Schema.String, found: Schema.Boolean })

export type PlacedFile = typeof PlacedFile.Type

export const FilePart = Schema.Struct({ size: Schema.Int, data: Schema.String })

export type FilePart = typeof FilePart.Type

export const HostReady = Schema.fromJsonString(Schema.Struct({ port: Schema.Int }))

export const hostPort = async (host: ChildProcess) => {
  const ready = host.stdio[3]

  // oxlint-disable-next-line anti-slop/no-instanceof -- node:stream has no predicate that narrows a stdio entry to Readable.
  if (!(ready instanceof Readable)) throw new Error("The host has no readiness pipe")

  return Schema.decodeUnknownSync(HostReady)(await text(ready)).port
}

export const UnacknowledgedTurn = Schema.Struct({
  threadId: Schema.String,
  turnId: Schema.String,
})

export type UnacknowledgedTurn = typeof UnacknowledgedTurn.Type

export const TurnSettings = Schema.Struct({
  ...ModelChoice.fields,
  permissionMode: Thread.fields.permissionMode,
})

export type TurnSettings = typeof TurnSettings.Type

const LinesByPath = Schema.Record(Schema.String, Schema.Array(Schema.Int))

export const ReviewBrief = Schema.Struct({
  instructions: Schema.String,
  diffLines: Schema.Struct({ old: LinesByPath, new: LinesByPath }),
})

export type ReviewBrief = typeof ReviewBrief.Type

const SkillFile = Schema.Struct({
  path: Schema.String,
  executable: Schema.Boolean,
  contents: Schema.Uint8Array,
})

type SkillFile = typeof SkillFile.Type

export const SentSkill = Schema.Struct({ name: Schema.String, files: Schema.Array(SkillFile) })

export type SentSkill = typeof SentSkill.Type

export const SkillSource = Schema.Struct({ name: Schema.String, skills: Schema.Array(SentSkill) })

export type SkillSource = typeof SkillSource.Type

export const GlassToolsAccess = Schema.Struct({
  url: Schema.String,
  bearer: Schema.RedactedFromValue(Schema.String),
})

export type GlassToolsAccess = typeof GlassToolsAccess.Type

export const StartOutcome = Schema.Literals(["started", "alreadyRunning"])

export type StartOutcome = typeof StartOutcome.Type

export const ThreadStart = Schema.Struct({
  threadId: Schema.String,
  harness: AgentHarness,
  folder: HostFolder,
  review: Schema.NullOr(ReviewBrief),
  skills: Schema.Array(SkillSource),
  lead: Schema.Boolean,
  hasCheckout: Schema.Boolean,
  sideChatOf: Schema.NullOr(Schema.String),
})

export type ThreadStart = typeof ThreadStart.Type

export const ThreadStarted = Schema.Struct({ leftOut: Schema.NullOr(Schema.String) })

export type ThreadStarted = typeof ThreadStarted.Type

export const GlobalChatStart = Schema.Struct({
  threadId: Schema.String,
  folder: HostFolder,
  tools: GlassToolsAccess,
})

export type GlobalChatStart = typeof GlobalChatStart.Type

export class OfferedTool extends McpSchema.Tool.extend<OfferedTool>(
  "@glass/server/agentHost/OfferedTool",
)({ leadsOnly: Schema.Boolean }) {}

export const RelayedToolCall = Schema.Struct({
  callId: Schema.String,
  threadId: Schema.String,
  turnId: Schema.NullOr(Schema.String),
  name: Schema.String,
  arguments: Schema.JsonObject,
})

export type RelayedToolCall = typeof RelayedToolCall.Type

export const failedToolCall = (reason: string) =>
  new McpSchema.CallToolResult({ isError: true, content: [{ type: "text", text: reason }] })

export class HostThreadError extends Schema.TaggedError<HostThreadError>()("HostThreadError", {
  message: Schema.String,
  deliveryUncertain: Schema.optional(Schema.Literal(true)),
  agentBusy: Schema.optional(Schema.Literal(true)),
}) {}

export const ThreadHead = Schema.Struct({ commit: Schema.String, changed: Schema.Boolean })

export type ThreadHead = typeof ThreadHead.Type

export const ThreadBranch = Schema.Struct({
  branch: Schema.NullOr(Schema.String),
  visited: Schema.Array(Schema.String),
  ...ThreadHead.fields,
})

export type ThreadBranch = typeof ThreadBranch.Type

export const HarnessesProbed = Schema.Literals(["all", "changed"])

export type HarnessesProbed = typeof HarnessesProbed.Type

export class AgentHostRpcs extends RpcGroup.make(
  Hello,
  Rpc.make("ConfigureHarnesses", {
    payload: { harnesses: HarnessSettings, probe: HarnessesProbed },
  }),
  Rpc.make("WatchHarnesses", { success: HarnessStatuses, stream: true }),
  Rpc.make("RecheckHarness", { payload: { harness: AgentHarness } }),
  Rpc.make("ListCommands", {
    payload: {
      harness: AgentHarness,
      folder: HostFolder,
      skills: Schema.Array(SkillSource),
      threadId: Schema.NullOr(Schema.String),
    },
    success: Schema.Array(AgentCommand),
    error: HostThreadError,
  }),
  Rpc.make("StartThread", {
    payload: ThreadStart,
    success: ThreadStarted,
    error: HostThreadError,
  }),
  Rpc.make("StartGlobalChat", {
    payload: GlobalChatStart,
    success: StartOutcome,
    error: HostThreadError,
  }),
  Rpc.make("StartTurn", {
    payload: {
      threadId: Schema.String,
      turnId: Schema.String,
      ...DeliveredTurn.fields,
      ...TurnSettings.fields,
    },
    error: HostThreadError,
  }),
  Rpc.make("AnswerRequest", {
    payload: { threadId: Schema.String, requestId: Schema.String, answer: HostAnswer },
    error: Schema.Union([RequestNotWaiting, HostThreadError]),
  }),
  Rpc.make("Steer", {
    payload: { threadId: Schema.String, ...DeliveredMessage.fields },
    error: HostThreadError,
  }),
  Rpc.make("StopTurn", {
    payload: { threadId: Schema.String, turnId: Schema.String },
    success: Schema.Boolean,
  }),
  Rpc.make("StopBackgroundTask", {
    payload: { threadId: Schema.String, taskId: Schema.String },
    error: HostThreadError,
  }),
  Rpc.make("StopThread", { payload: { threadId: Schema.String } }),
  Rpc.make("GetChanges", {
    payload: { folder: HostFolder, baseRef: Schema.String },
    success: Schema.Array(ChangedFile),
    error: HostThreadError,
  }),
  Rpc.make("SearchFiles", {
    payload: { folder: HostFolder, query: Schema.String },
    success: Schema.Array(Schema.String),
    error: HostThreadError,
  }),
  Rpc.make("ExistingFiles", {
    payload: { folder: HostFolder, paths: NamedPaths },
    success: Schema.Array(Schema.String),
    error: HostThreadError,
  }),
  Rpc.make("PlacedFiles", {
    payload: { folder: HostFolder, paths: NamedPaths },
    success: Schema.Array(PlacedFile),
    error: HostThreadError,
  }),
  Rpc.make("ReadFile", {
    payload: { folder: HostFolder, path: Schema.String },
    success: ThreadFile,
    error: HostThreadError,
  }),
  Rpc.make("ReadFilePart", {
    payload: { folder: HostFolder, path: Schema.String, start: Schema.Int, end: Schema.Int },
    success: FilePart,
    error: HostThreadError,
  }),
  Rpc.make("HasUncommittedChanges", {
    payload: { folder: HostFolder },
    success: Schema.Boolean,
    error: HostThreadError,
  }),
  Rpc.make("CurrentBranch", {
    payload: { folder: HostFolder },
    success: Schema.NullOr(Schema.String),
    error: HostThreadError,
  }),
  Rpc.make("ReadBranch", {
    payload: { folder: HostFolder, baseRef: Schema.String },
    success: ThreadBranch,
    error: HostThreadError,
  }),
  Rpc.make("UseBranch", {
    payload: { folder: HostFolder, from: Schema.String, branch: Schema.String },
    success: Schema.NullOr(Schema.String),
    error: HostThreadError,
  }),
  Rpc.make("WatchJournal", {
    payload: { host: Schema.String, after: Schema.Int },
    success: JournalEntry,
    error: HostReplaced,
    stream: true,
  }),
  Rpc.make("Acknowledge", { payload: { host: Schema.String, through: Schema.Int } }),
  Rpc.make("UnacknowledgedTurns", {
    success: Schema.Array(UnacknowledgedTurn),
  }),
  Rpc.make("OfferGlassTools", {
    payload: { host: Schema.String, tools: Schema.Array(OfferedTool) },
    error: HostReplaced,
  }),
  Rpc.make("WatchToolCalls", {
    payload: { host: Schema.String },
    success: RelayedToolCall,
    error: HostReplaced,
    stream: true,
  }),
  Rpc.make("AnswerToolCall", {
    payload: { host: Schema.String, callId: Schema.String, result: McpSchema.CallToolResult },
  }),
) {}

export const couldNotSwitch = (harness: string, what: "model" | "effort" | "Permission mode") =>
  new HostThreadError({
    message: `${harness} couldn't switch to that ${what}. Pick another, then send your message again.`,
  })

export const notRunning = new HostThreadError({
  message: "The Thread isn't working on a Turn.",
})

export const failure =
  (message: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.tapError((cause) => warn(message, cause)),
      Effect.mapError(() => new HostThreadError({ message })),
    )
