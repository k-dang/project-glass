import { Effect, Equal, Match, Option, Predicate, Record as Records, Schema, Stream } from "effect"
import { FeedbackNote } from "./feedbackNote"
import { GitRepository, isOnGitHub, LocalFolder, ThreadRepository } from "./followedRepository"
import { AgentHarness, harnessDefinitions, PermissionMode } from "./harness"
import { AskedQuestion, QuestionReply } from "./question"
import { BinaryFile, ChangedFile, PullRequestRef } from "./pullRequest"
import { Update } from "./update"
import { LeadQuestion } from "./leadQuestion"
import { FileTooLarge, TextFile } from "./repository"
import { Revision } from "./revision"

const LocalPlace = Schema.TaggedStruct("local", {})

export const SandboxPlace = Schema.TaggedStruct("sandbox", { providerId: Schema.String })

export const PlaceTag = Schema.Literals([
  LocalPlace.fields._tag.schema.literal,
  SandboxPlace.fields._tag.schema.literal,
])

export type PlaceTag = typeof PlaceTag.Type

export const ThreadPlace = Schema.Union([LocalPlace, SandboxPlace])

export type ThreadPlace = typeof ThreadPlace.Type

export const localPlace: ThreadPlace = LocalPlace.make({})

export const asksPermission = (place: ThreadPlace) => Predicate.isTagged(place, "local")

export class LocalCheckout extends Schema.Class<LocalCheckout>("LocalCheckout")({
  repository: ThreadRepository,
  path: Schema.String,
  setupCommand: Schema.NullOr(Schema.String).pipe(
    Schema.withConstructorDefault(Effect.succeed(null)),
  ),
}) {}

export class Branches extends Schema.Class<Branches>("Branches")({
  defaultBranch: Schema.NullOr(Schema.String),
  branches: Schema.Array(Schema.String),
}) {}

export const AgentModel = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  efforts: Schema.Array(Schema.String),
})

export type AgentModel = typeof AgentModel.Type

const reachOf: Record<PermissionMode, number> = {
  default: 0,
  acceptEdits: 1,
  auto: 2,
  bypassPermissions: 3,
}

export const asksLessThan = (mode: PermissionMode, than: PermissionMode) =>
  reachOf[mode] > reachOf[than]

export const startingPermissionMode = (
  place: ThreadPlace,
  harness: AgentHarness,
  wanted: PermissionMode | null,
): PermissionMode => {
  if (!asksPermission(place)) return "bypassPermissions"

  const { permissionModes, defaultPermissionMode } = harnessDefinitions[harness]

  return wanted === null
    ? defaultPermissionMode
    : (permissionModes.findLast((mode) => !asksLessThan(mode, wanted)) ?? "default")
}

export const AgentCommand = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  skill: Schema.optionalKey(Schema.String),
})

export type AgentCommand = typeof AgentCommand.Type

export class AgentModels extends Schema.Class<AgentModels>("AgentModels")({
  defaultModel: Schema.NullOr(AgentModel),
  models: Schema.Array(AgentModel),
}) {}

export const HarnessChecking = Schema.TaggedStruct("Checking", {})

export const HarnessUsable = Schema.TaggedStruct("Usable", { models: AgentModels })

export const HarnessUnusable = Schema.TaggedStruct("Unusable", { problem: Schema.String })

export const HarnessOff = Schema.TaggedStruct("Off", {})

export const HarnessStatus = Schema.Union([
  HarnessChecking,
  HarnessUsable,
  HarnessUnusable,
  HarnessOff,
])

export type HarnessStatus = typeof HarnessStatus.Type

export const HarnessStatuses = Schema.Struct(
  Records.map(harnessDefinitions, () => Schema.optionalKey(HarnessStatus)),
)

export type HarnessStatuses = typeof HarnessStatuses.Type

export const harnessStatuses = (
  harnesses: ReadonlyArray<AgentHarness>,
  status: (harness: AgentHarness) => HarnessStatus,
): HarnessStatuses => Object.fromEntries(harnesses.map((harness) => [harness, status(harness)]))

export const turnedOff = (harness: AgentHarness) =>
  `${harnessDefinitions[harness].name} is turned off in Settings.`

export type SettledHarness = Exclude<HarnessStatus, typeof HarnessChecking.Type>

export const isSettledHarness = (
  status: HarnessStatus | undefined,
): status is SettledHarness | undefined => !Predicate.isTagged(status, "Checking")

export const harnessProblem = (
  harness: AgentHarness,
  status: typeof HarnessUnusable.Type | typeof HarnessOff.Type | undefined,
) =>
  status === undefined
    ? "This place doesn't run that Agent harness. Pick another."
    : Match.value(status).pipe(
        Match.tagsExhaustive({
          Unusable: ({ problem }) => problem,
          Off: () => turnedOff(harness),
        }),
      )

export const ModelChoice = Schema.Struct({
  model: Schema.NullOr(Schema.String),
  effort: Schema.NullOr(Schema.String),
})

export type ModelChoice = typeof ModelChoice.Type

export const ThreadModelChoice = Schema.Struct({
  ...ModelChoice.fields,
  harness: AgentHarness,
})

export type ThreadModelChoice = typeof ThreadModelChoice.Type

export const GoneReach = Schema.Literals(["expired", "deleted"])

export type GoneReach = typeof GoneReach.Type

export const SandboxReach = Schema.Literals([
  "connecting",
  "reachable",
  "unreachable",
  ...GoneReach.literals,
])

export type SandboxReach = typeof SandboxReach.Type

export const isGone = Schema.is(GoneReach)

export const isOutOfReach = (reach: SandboxReach) => reach === "unreachable" || isGone(reach)

export const goneExplanation = (reach: GoneReach) =>
  `This Thread's Sandbox ${reach === "expired" ? "expired" : "was deleted"}, so it can't take messages. Its transcript stays until you settle and remove it.`

export class SandboxStatus extends Schema.Class<SandboxStatus>("SandboxStatus")({
  expiresAt: Schema.NullOr(Schema.DateTimeUtcFromString),
  reach: SandboxReach,
}) {}

export const LeadMark = Schema.Literals([
  "compass",
  "anchor",
  "flame",
  "leaf",
  "mountain",
  "rocket",
  "gem",
  "bird",
])

export type LeadMark = typeof LeadMark.Type

export const LeadColor = Schema.Literals([
  "violet",
  "teal",
  "orange",
  "emerald",
  "sky",
  "rose",
  "indigo",
  "amber",
])

export type LeadColor = typeof LeadColor.Type

export const Lead = Schema.Struct({ mark: LeadMark, color: LeadColor })

export type Lead = typeof Lead.Type

export const LeadChange = Schema.Struct({
  mark: Schema.optionalKey(LeadMark),
  color: Schema.optionalKey(LeadColor),
})

export type LeadChange = typeof LeadChange.Type

export const ThreadCheckout = Schema.Struct({
  repository: GitRepository,
  baseBranch: Schema.String,
})

export type ThreadCheckout = typeof ThreadCheckout.Type

export const SideChat = Schema.Struct({
  of: Schema.String,
  used: Schema.Boolean,
})

export const ThreadGroup = Schema.Struct({ id: Schema.String, name: Schema.String })

export type ThreadGroup = typeof ThreadGroup.Type

export class Thread extends Schema.Class<Thread>("Thread")({
  id: Schema.String,
  name: Schema.String,
  place: ThreadPlace,
  checkout: Schema.NullOr(ThreadCheckout),
  usersFolder: Schema.NullOr(LocalFolder).pipe(Schema.withConstructorDefault(Effect.succeed(null))),
  branch: Schema.NullOr(Schema.String),
  harness: AgentHarness,
  ...ModelChoice.fields,
  permissionMode: Schema.NullOr(PermissionMode),
  localSkills: Schema.Boolean,
  createdAt: Schema.DateTimeUtcFromString,
  sandbox: Schema.NullOr(SandboxStatus),
  forReview: Schema.Boolean.pipe(Schema.withConstructorDefault(Effect.succeed(false))),
  lead: Schema.NullOr(Lead).pipe(Schema.withConstructorDefault(Effect.succeed(null))),
  startedBy: Schema.NullOr(Schema.String).pipe(Schema.withConstructorDefault(Effect.succeed(null))),
  question: Schema.NullOr(LeadQuestion).pipe(Schema.withConstructorDefault(Effect.succeed(null))),
  group: Schema.NullOr(ThreadGroup).pipe(Schema.withConstructorDefault(Effect.succeed(null))),
  sideChat: Schema.NullOr(SideChat).pipe(Schema.withConstructorDefault(Effect.succeed(null))),
}) {}

export const isListed = ({ forReview, sideChat }: Pick<Thread, "forReview" | "sideChat">) =>
  !forReview && sideChat === null

export const isStartedByLead = (thread: Thread, threads: ReadonlyArray<Thread>) =>
  threads.some(({ id, lead }) => id === thread.startedBy && lead !== null)

export const canShareGroup = (thread: Thread, threads: ReadonlyArray<Thread>) =>
  isListed(thread) && thread.lead === null && !isStartedByLead(thread, threads)

export const ThreadsListed = Schema.TaggedStruct("Listed", { threads: Schema.Array(Thread) })

export const ThreadsChanged = Schema.TaggedStruct("Changed", {
  changed: Schema.Array(Thread),
  removed: Schema.Array(Schema.String),
})

export const ThreadsChange = Schema.Union([ThreadsListed, ThreadsChanged])

export type ThreadsChange = typeof ThreadsChange.Type

const keptUnchanged = (threads: ReadonlyArray<Thread>, listed: ReadonlyArray<Thread>) => {
  const known = new Map(threads.map((thread) => [thread.id, thread]))

  return listed.map((thread) => {
    const old = known.get(thread.id)

    return old !== undefined && Equal.equals(old, thread) ? old : thread
  })
}

export const applyThreadsChange = (
  threads: ReadonlyArray<Thread>,
  change: ThreadsChange,
): ReadonlyArray<Thread> =>
  Match.value(change).pipe(
    Match.tagsExhaustive({
      Listed: ({ threads: listed }) => keptUnchanged(threads, listed),
      Changed: ({ changed, removed }) => {
        const known = new Set(threads.map(({ id }) => id))
        const byId = new Map(changed.map((thread) => [thread.id, thread]))
        const gone = new Set(removed)

        return [
          ...changed.filter(({ id }) => !known.has(id)),
          ...threads.flatMap((thread) =>
            gone.has(thread.id) ? [] : [byId.get(thread.id) ?? thread],
          ),
        ]
      },
    }),
  )

export const threadChanges = <E, R>(
  lists: Stream.Stream<ReadonlyArray<Thread>, E, R>,
): Stream.Stream<ThreadsChange, E, R> =>
  lists.pipe(
    Stream.mapAccum(
      (): ReadonlyArray<Thread> | null => null,
      (previous, next): readonly [ReadonlyArray<Thread>, ReadonlyArray<ThreadsChange>] => {
        if (previous === null) return [next, [ThreadsListed.make({ threads: next })]]

        const before = new Map(previous.map((thread) => [thread.id, thread]))
        const listed = new Set(next.map(({ id }) => id))

        const changed = next.filter((thread) => {
          const old = before.get(thread.id)

          return old === undefined || !Equal.equals(old, thread)
        })

        const removed = previous.flatMap(({ id }) => (listed.has(id) ? [] : [id]))

        return [
          next,
          changed.length === 0 && removed.length === 0
            ? []
            : [ThreadsChanged.make({ changed, removed })],
        ] as const
      },
    ),
  )

export const threadLists = <E, R>(changes: Stream.Stream<ThreadsChange, E, R>) =>
  changes.pipe(
    Stream.mapAccum(
      (): ReadonlyArray<Thread> => [],
      (threads, change) => {
        const next = applyThreadsChange(threads, change)

        return [next, [next]] as const
      },
    ),
  )

export const ImageMediaType = Schema.Literals([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
])

export type ImageMediaType = typeof ImageMediaType.Type

export const Image = Schema.Struct({ mediaType: ImageMediaType, data: Schema.String })

export type Image = typeof Image.Type

export const SentMessage = Schema.Struct({ message: Schema.String, images: Schema.Array(Image) })

export type SentMessage = typeof SentMessage.Type

export const sentOf = ({ message, images }: SentMessage): SentMessage => ({ message, images })

export const PullRequestContext = Schema.TaggedStruct("PullRequest", {
  pullRequest: PullRequestRef,
  revision: Revision,
})

export const ThreadContext = Schema.TaggedStruct("Thread", {
  threadId: Schema.String,
  name: Schema.String,
})

export const CapturedContext = Schema.Union([PullRequestContext, ThreadContext])

export type CapturedContext = typeof CapturedContext.Type

export const AgentMessage = Schema.TaggedStruct("AgentMessage", {
  sender: Schema.String,
  threadId: Schema.optionalKey(
    Schema.String.annotate({ description: "The Thread that sent it; absent for other agents." }),
  ),
})

export const DecisionAnswered = Schema.TaggedStruct("DecisionAnswered", {
  asked: Schema.String,
  isPlan: Schema.Boolean,
  answer: Schema.optionalKey(
    Schema.String.annotate({
      description: "What the user answered; absent for a plan or several questions.",
    }),
  ),
})

export const QuestionAnswered = Schema.TaggedStruct("QuestionAnswered", {
  requestId: Schema.String,
  lead: Schema.optionalKey(
    Schema.String.annotate({ description: "The Lead that answered; absent when the user did." }),
  ),
})

export const QueuedContext = Schema.Union([
  PullRequestContext,
  ThreadContext,
  AgentMessage,
  DecisionAnswered,
  QuestionAnswered,
])

export const MessageWithContext = Schema.Struct({
  ...SentMessage.fields,
  context: Schema.NullOr(QueuedContext),
})

export type MessageWithContext = typeof MessageWithContext.Type

export const BackgroundWork = Schema.Struct({
  kind: Schema.Literals(["subagent", "command"]),
  description: Schema.String,
  outcome: Schema.Literals(["completed", "failed", "stopped"]),
})

export type BackgroundWork = typeof BackgroundWork.Type

export const BackgroundTask = Schema.Struct({
  taskId: Schema.String,
  kind: BackgroundWork.fields.kind,
  agentType: Schema.optionalKey(
    Schema.String.annotate({ description: "A subagent's type, such as Explore." }),
  ),
  description: Schema.String,
  toolCallId: Schema.NullOr(Schema.String),
  startedAt: Schema.DateTimeUtcFromString,
})

export type BackgroundTask = typeof BackgroundTask.Type

export const BackgroundWorkEnded = Schema.TaggedStruct("BackgroundWorkEnded", {
  work: Schema.NonEmptyArray(BackgroundWork),
})

export const AgentReviewTurn = Schema.TaggedStruct("AgentReview", {})

export const StartedByLead = Schema.TaggedStruct("StartedByLead", {
  lead: Schema.String,
  rules: Schema.String,
})

export const MessageContext = Schema.Union([
  PullRequestContext,
  ThreadContext,
  StartedByLead,
  AgentMessage,
  DecisionAnswered,
  QuestionAnswered,
])

export type MessageContext = typeof MessageContext.Type

export const TurnContext = Schema.Union([
  PullRequestContext,
  ThreadContext,
  Update,
  BackgroundWorkEnded,
  AgentReviewTurn,
  StartedByLead,
  AgentMessage,
  DecisionAnswered,
  QuestionAnswered,
])

export type TurnContext = typeof TurnContext.Type

export const TurnMessage = Schema.Struct({
  ...SentMessage.fields,
  context: Schema.NullOr(TurnContext),
})

export type TurnMessage = typeof TurnMessage.Type

export const withContextOf = <Context extends TurnContext>({
  message,
  images,
  context,
}: SentMessage & { readonly context: Context | null }) => ({ message, images, context })

const AcceptedMessage = Schema.Struct({
  ...MessageWithContext.fields,
  feedback: Schema.Array(FeedbackNote),
})

type AcceptedMessage = typeof AcceptedMessage.Type

export const isFromAgent = (context: TurnContext | null) =>
  Predicate.isTagged(context, "AgentMessage") ||
  Predicate.isTagged(context, "StartedByLead") ||
  (Predicate.isTagged(context, "QuestionAnswered") && context.lead !== undefined)

export const saidDirectly = (context: TurnContext | null) =>
  context === null ||
  Predicate.isTagged(context, "DecisionAnswered") ||
  (Predicate.isTagged(context, "QuestionAnswered") && context.lead === undefined)

export const startedOnItsOwn = ({
  message,
  images,
  feedback,
  context,
}: TurnMessage & Pick<AcceptedMessage, "feedback">) =>
  context === null
    ? message === "" && images.length === 0 && feedback.length === 0
    : Predicate.isTagged(context, "BackgroundWorkEnded")

export const TextPart = Schema.TaggedStruct("Text", { text: Schema.String })

export const ThinkingPart = Schema.TaggedStruct("Thinking", { text: Schema.String })

export const SUBAGENT_TOOL = "Agent"

export const CREATE_THREAD_TOOL = "create_thread"

export const SEND_THREAD_MESSAGE_TOOL = "send_thread_message"

const ToolCallStatus = Schema.Literals(["running", "done", "failed", "stopped"])

export const ToolCallPart = Schema.TaggedStruct("ToolCall", {
  toolCallId: Schema.String,
  name: Schema.String,
  inputSummary: Schema.String,
  input: Schema.String,
  output: Schema.NullOr(Schema.String),
  status: ToolCallStatus,
  parentToolCallId: Schema.NullOr(Schema.String),
})

export const acceptedCallInput = <S extends Schema.Decoder<unknown>>(name: string, schema: S) => {
  const decode = Schema.decodeUnknownOption(Schema.fromJsonString(schema))

  return (call: typeof ToolCallPart.Type): S["Type"] | null =>
    call.name === name && call.status === "done" ? Option.getOrNull(decode(call.input)) : null
}

const Decision = Schema.Literals(["waiting", "allowed", "denied", "expired"])

export const PermissionRequestPart = Schema.TaggedStruct("PermissionRequest", {
  requestId: Schema.String,
  toolName: Schema.String,
  inputSummary: Schema.String,
  input: Schema.String,
  status: Decision,
  reason: Schema.NullOr(Schema.String),
})

export const QuestionPart = Schema.TaggedStruct("Question", {
  requestId: Schema.String,
  questions: Schema.Array(AskedQuestion),
  status: Schema.Literals(["waiting", "answered", "expired", "dismissed"]),
  answers: Schema.NullOr(Schema.Array(QuestionReply)),
  async: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description: "The agent works on without the answer, which reaches it as a message.",
    }),
  ),
  answeredBy: Schema.optionalKey(
    Schema.String.annotate({ description: "The Lead that answered; absent when the user did." }),
  ),
})

export const SteerPart = Schema.TaggedStruct("Steer", MessageWithContext.fields)

export const BackgroundReplyPart = Schema.TaggedStruct("BackgroundReply", {
  partCount: Schema.Int,
  work: Schema.Array(BackgroundWork),
  failure: Schema.NullOr(Schema.String),
}).annotate({
  description:
    "Ends what the agent wrote about finished background work before it took in this Turn's message: the partCount parts right before this one are that reply.",
})

export const backgroundReplyText = ({ failure }: typeof BackgroundReplyPart.Type) =>
  `(Above: the reply to finished background work${failure === null ? "" : `, which failed: ${failure}`}. Below: the answer to the message.)`

export const TurnPart = Schema.Union([
  TextPart,
  ThinkingPart,
  ToolCallPart,
  SteerPart,
  PermissionRequestPart,
  QuestionPart,
  BackgroundReplyPart,
])

export type TurnPart = typeof TurnPart.Type

export type RequestPart = Extract<TurnPart, { readonly requestId: string }>

export const requestPartTags = ["PermissionRequest", "Question"] as const satisfies ReadonlyArray<
  RequestPart["_tag"]
>

export const isRequestPart = (part: TurnPart): part is RequestPart =>
  requestPartTags.some((tag) => tag === part._tag)

export const isWaiting = (part: TurnPart): part is RequestPart =>
  isRequestPart(part) && part.status === "waiting"

export const isAsync = (part: RequestPart) =>
  Predicate.isTagged(part, "Question") && part.async === true

export const holdsTurn = (part: TurnPart): part is RequestPart => isWaiting(part) && !isAsync(part)

export const AllowRequest = Schema.TaggedStruct("Allow", {})

export const DenyRequest = Schema.TaggedStruct("Deny", { reason: Schema.NullOr(Schema.String) })

export const AnswerQuestion = Schema.TaggedStruct("Answer", {
  answers: Schema.Array(QuestionReply),
})

export const RequestAnswer = Schema.Union([AllowRequest, DenyRequest, AnswerQuestion])

export type RequestAnswer = typeof RequestAnswer.Type

export const LeadAnswer = Schema.TaggedStruct("LeadAnswer", {
  answers: Schema.Array(QuestionReply),
  lead: Schema.String,
})

export const HostAnswer = Schema.Union([AllowRequest, DenyRequest, AnswerQuestion, LeadAnswer])

export type HostAnswer = typeof HostAnswer.Type

const fits = (asked: AskedQuestion, reply: QuestionReply | undefined) =>
  reply !== undefined &&
  reply.chosen.length > 0 !== (reply.text !== null) &&
  (reply.text === null || (asked.freeText && reply.text.trim() !== "")) &&
  (asked.multiSelect || reply.chosen.length <= 1) &&
  reply.chosen.every((label) => asked.options.some((option) => option.label === label))

export const answerMessage = (
  questions: ReadonlyArray<AskedQuestion>,
  answers: ReadonlyArray<QuestionReply>,
) =>
  questions
    .map(({ question }, index) => {
      const reply = answers[index]

      return `${question}\n${reply?.text ?? reply?.chosen.join(", ") ?? ""}`
    })
    .join("\n\n")

export const expireRequest = (part: RequestPart): RequestPart => ({ ...part, status: "expired" })

export const answerRequest = (part: RequestPart, answer: HostAnswer): RequestPart | undefined => {
  if (Predicate.isTagged(part, "Question")) {
    if (
      !(Predicate.isTagged(answer, "Answer") || Predicate.isTagged(answer, "LeadAnswer")) ||
      answer.answers.length !== part.questions.length ||
      !part.questions.every((asked, index) => fits(asked, answer.answers[index]))
    )
      return undefined

    const answered = { ...part, status: "answered" as const, answers: answer.answers }

    return Predicate.isTagged(answer, "LeadAnswer")
      ? { ...answered, answeredBy: answer.lead }
      : answered
  }

  return Match.value(answer).pipe(
    Match.tagsExhaustive({
      Allow: () => ({ ...part, status: "allowed" as const }),
      Deny: ({ reason }) => ({ ...part, status: "denied" as const, reason }),
      Answer: () => undefined,
      LeadAnswer: () => undefined,
    }),
  )
}

export const TurnDone = Schema.TaggedStruct("Done", {})

export const TurnFailed = Schema.TaggedStruct("Failed", {
  reason: Schema.String,
  undelivered: Schema.optionalKey(Schema.Literal(true)),
})

export const TurnStopped = Schema.TaggedStruct("Stopped", {})

export const TurnCutOff = Schema.TaggedStruct("CutOff", {})

export const TurnInterrupted = Schema.TaggedStruct("Interrupted", {})

export const TurnEnding = Schema.Union([
  TurnDone,
  TurnFailed,
  TurnStopped,
  TurnCutOff,
  TurnInterrupted,
])

export type TurnEnding = typeof TurnEnding.Type

export const TurnEnd = Schema.Struct({ at: Schema.DateTimeUtcFromString, ending: TurnEnding })

export type TurnEnd = typeof TurnEnd.Type

const atRest = { ended: Schema.NullOr(TurnEnd), unseen: Schema.Boolean }

export const StandingWaiting = Schema.TaggedStruct("Waiting", {})

export const StandingWorking = Schema.TaggedStruct("Working", {})

export const StandingBackgrounded = Schema.TaggedStruct("Backgrounded", atRest)

export const StandingIdle = Schema.TaggedStruct("Idle", {
  ...atRest,
  commandRunning: Schema.Boolean.pipe(Schema.withConstructorDefault(Effect.succeed(false))),
})

export const StandingSettled = Schema.TaggedStruct("Settled", atRest)

export const ThreadStanding = Schema.Union([
  StandingWaiting,
  StandingWorking,
  StandingBackgrounded,
  StandingIdle,
  StandingSettled,
])

export type ThreadStanding = typeof ThreadStanding.Type

export const ListedStanding = Schema.Struct({ threadId: Schema.String, standing: ThreadStanding })

export type ThreadStandingList = ReadonlyArray<typeof ListedStanding.Type>

export const RanOn = Schema.Struct({
  harness: AgentHarness,
  model: Schema.NullOr(Schema.String).annotate({
    description: "Null for the harness's default, and for Turns from before Glass recorded it.",
  }),
})

export type RanOn = typeof RanOn.Type

const ranOn = Schema.optionalKey(
  RanOn.annotate({ description: "What ran the Turn; absent while only the agent host knows it." }),
)

export const Turn = Schema.Struct({
  id: Schema.String,
  ranOn,
  ...AcceptedMessage.fields,
  context: TurnMessage.fields.context,
  sentAt: Schema.DateTimeUtcFromString,
  ended: Schema.NullOr(TurnEnd),
  parts: Schema.Array(TurnPart),
})

export type Turn = typeof Turn.Type

export const TurnStarted = Schema.TaggedStruct("TurnStarted", {
  turnId: Schema.String,
  ranOn,
  ...AcceptedMessage.fields,
  context: TurnMessage.fields.context,
  sentAt: Schema.DateTimeUtcFromString,
})

export const PartSet = Schema.TaggedStruct("PartSet", {
  turnId: Schema.String,
  index: Schema.Int,
  part: TurnPart,
})

export const PartAppended = Schema.TaggedStruct("PartAppended", {
  turnId: Schema.String,
  index: Schema.Int,
  text: Schema.String,
})

export const TurnEnded = Schema.TaggedStruct("TurnEnded", { turnId: Schema.String, ended: TurnEnd })

export const ToolCallStatusSet = Schema.TaggedStruct("ToolCallStatusSet", {
  toolCallId: Schema.String,
  status: ToolCallStatus,
})

export const AgentEvent = Schema.Union([
  TurnStarted,
  PartSet,
  PartAppended,
  ToolCallStatusSet,
  TurnEnded,
])

export type AgentEvent = typeof AgentEvent.Type

export const QueuedMessage = Schema.Struct({ id: Schema.String, ...AcceptedMessage.fields })

export type QueuedMessage = typeof QueuedMessage.Type

export const isHandoffMessage = (
  { context }: Pick<QueuedMessage, "context">,
  threadId: string | undefined,
) =>
  threadId !== undefined &&
  Predicate.isTagged(context, "AgentMessage") &&
  context.threadId === threadId

export const SetupRun = Schema.Struct({
  turnId: Schema.String,
  command: Schema.String,
  startedAt: Schema.DateTimeUtcFromString,
  output: Schema.String,
  ended: Schema.NullOr(
    Schema.Struct({
      at: Schema.DateTimeUtcFromString,
      failure: Schema.NullOr(Schema.String),
    }),
  ),
})

export type SetupRun = typeof SetupRun.Type

export const Transcript = Schema.Struct({
  turns: Schema.Array(Turn),
  earlierTurns: Schema.Int.pipe(Schema.withConstructorDefault(Effect.succeed(0))),
  waiting: Schema.Array(Schema.Union([PermissionRequestPart, QuestionPart])).pipe(
    Schema.withConstructorDefault(Effect.succeed([])),
  ),
  queued: Schema.Array(QueuedMessage),
  status: Schema.NullOr(Schema.String),
  setup: Schema.NullOr(SetupRun).pipe(Schema.withConstructorDefault(Effect.succeed(null))),
  agentStatuses: Schema.Array(Schema.String).pipe(
    Schema.withConstructorDefault(Effect.succeed([])),
  ),
  backgroundTasks: Schema.Array(BackgroundTask).pipe(
    Schema.withConstructorDefault(Effect.succeed([])),
  ),
})

export type Transcript = typeof Transcript.Type

export const emptyTranscript: Transcript = {
  turns: [],
  earlierTurns: 0,
  waiting: [],
  queued: [],
  status: null,
  setup: null,
  agentStatuses: [],
  backgroundTasks: [],
}

export const TranscriptSnapshot = Schema.TaggedStruct("Snapshot", Transcript.fields)

export const QueuedMessagesChanged = Schema.TaggedStruct("QueuedMessagesChanged", {
  queued: Transcript.fields.queued,
})

export const StatusChanged = Schema.TaggedStruct("StatusChanged", {
  status: Transcript.fields.status,
})

export const SetupChanged = Schema.TaggedStruct("SetupChanged", {
  setup: Schema.NullOr(SetupRun),
})

export const TurnHandedOver = Schema.TaggedStruct("TurnHandedOver", {
  turnId: Schema.String,
  ranOn: RanOn,
})

export const AgentStatusesChanged = Schema.TaggedStruct("AgentStatusesChanged", {
  agentStatuses: Transcript.fields.agentStatuses,
  backgroundTasks: Transcript.fields.backgroundTasks,
  awaitsTurn: Schema.Boolean.pipe(Schema.withConstructorDefault(Effect.succeed(false))),
})

export type BackgroundActivity = "reportsBack" | "commandsOnly"

export const backgroundActivityOf = ({
  backgroundTasks,
  awaitsTurn,
}: AgentStatusesChanged): BackgroundActivity | null => {
  if (awaitsTurn || backgroundTasks.some(({ kind }) => kind === "subagent")) return "reportsBack"

  return backgroundTasks.length > 0 ? "commandsOnly" : null
}

export type AgentStatusesChanged = typeof AgentStatusesChanged.Type

export const EarlierTurns = Schema.TaggedStruct("EarlierTurns", {
  before: Schema.String,
  turns: Transcript.fields.turns,
  earlierTurns: Schema.Int,
})

export type EarlierTurns = typeof EarlierTurns.Type

export const TranscriptUpdate = Schema.Union([
  TranscriptSnapshot,
  EarlierTurns,
  QueuedMessagesChanged,
  StatusChanged,
  SetupChanged,
  TurnHandedOver,
  AgentStatusesChanged,
  ...AgentEvent.members,
])

export type TranscriptUpdate = typeof TranscriptUpdate.Type

const changeTurn = (
  turns: ReadonlyArray<Turn>,
  turnId: string,
  change: (turn: Turn) => Turn,
): ReadonlyArray<Turn> => turns.map((turn) => (turn.id === turnId ? change(turn) : turn))

const appendText = (part: TurnPart | undefined, text: string) =>
  Predicate.isTagged(part, "Text") || Predicate.isTagged(part, "Thinking")
    ? { ...part, text: part.text + text }
    : part

export const endTurnEvents = (
  turnId: string,
  parts: ReadonlyArray<TurnPart>,
  ended: TurnEnd,
): ReadonlyArray<AgentEvent> => [
  ...parts.flatMap((part, index) => {
    if (Predicate.isTagged(part, "ToolCall") && part.status === "running")
      return [PartSet.make({ turnId, index, part: { ...part, status: "failed" } })]

    const expired = holdsTurn(part) ? expireRequest(part) : undefined

    return expired === undefined ? [] : [PartSet.make({ turnId, index, part: expired })]
  }),
  TurnEnded.make({ turnId, ended }),
]

export const applyThreadEvent = (
  turns: ReadonlyArray<Turn>,
  event: AgentEvent,
): ReadonlyArray<Turn> =>
  Match.value(event).pipe(
    Match.tagsExhaustive({
      TurnStarted: ({ _tag, turnId, ...started }) => [
        ...turns,
        { id: turnId, ...started, ended: null, parts: [] },
      ],
      PartSet: ({ turnId, index, part }) =>
        changeTurn(turns, turnId, (turn) => {
          const parts = [...turn.parts]
          parts[index] = part

          return { ...turn, parts }
        }),
      PartAppended: ({ turnId, index, text }) =>
        changeTurn(turns, turnId, (turn) => {
          const parts = [...turn.parts]
          const appended = appendText(parts[index], text)

          if (appended !== undefined) parts[index] = appended

          return { ...turn, parts }
        }),
      ToolCallStatusSet: ({ toolCallId, status }) =>
        turns.map((turn) => {
          const index = turn.parts.findIndex(
            (part) => Predicate.isTagged(part, "ToolCall") && part.toolCallId === toolCallId,
          )

          const part = turn.parts[index]

          if (!Predicate.isTagged(part, "ToolCall")) return turn

          const parts = [...turn.parts]
          parts[index] = { ...part, status }

          return { ...turn, parts }
        }),
      TurnEnded: ({ turnId, ended }) => changeTurn(turns, turnId, (turn) => ({ ...turn, ended })),
    }),
  )

const samePart = Schema.toEquivalence(TurnPart)

const sameTurn = Schema.toEquivalence(Turn)

const keptTurns = (
  before: ReadonlyArray<Turn>,
  turns: ReadonlyArray<Turn>,
): ReadonlyArray<Turn> => {
  const byId = new Map(before.map((turn) => [turn.id, turn]))

  const kept = turns.map((turn) => {
    const old = byId.get(turn.id)

    if (old === undefined) return turn

    const parts = turn.parts.map((part, index) => {
      const oldPart = old.parts[index]

      return oldPart !== undefined && samePart(oldPart, part) ? oldPart : part
    })

    const next = { ...turn, parts }

    return sameTurn(old, next) ? old : next
  })

  return kept.length === before.length && kept.every((turn, index) => turn === before[index])
    ? before
    : kept
}

const keptWaiting = (
  before: ReadonlyArray<RequestPart>,
  waiting: ReadonlyArray<RequestPart>,
): ReadonlyArray<RequestPart> =>
  waiting.map((part) => before.find((old) => samePart(old, part)) ?? part)

const waitingAfter = (
  waiting: ReadonlyArray<RequestPart>,
  event: AgentEvent,
): ReadonlyArray<RequestPart> => {
  if (!Predicate.isTagged(event, "PartSet") || !isRequestPart(event.part)) return waiting

  const { part } = event
  const index = waiting.findIndex(({ requestId }) => requestId === part.requestId)

  if (!isWaiting(part)) return index === -1 ? waiting : waiting.toSpliced(index, 1)

  return index === -1 ? [...waiting, part] : waiting.with(index, part)
}

export const applyTranscriptUpdate = (
  transcript: Transcript,
  update: TranscriptUpdate,
): Transcript =>
  Match.value(update).pipe(
    Match.tag(
      "Snapshot",
      ({
        turns,
        earlierTurns,
        waiting,
        queued,
        status,
        setup,
        agentStatuses,
        backgroundTasks,
      }) => ({
        turns: keptTurns(transcript.turns, turns),
        earlierTurns,
        waiting: keptWaiting(transcript.waiting, waiting),
        queued,
        status,
        setup,
        agentStatuses,
        backgroundTasks,
      }),
    ),
    Match.tag("EarlierTurns", ({ before, turns, earlierTurns }) =>
      transcript.turns[0]?.id === before
        ? { ...transcript, turns: [...turns, ...transcript.turns], earlierTurns }
        : transcript,
    ),
    Match.tag("QueuedMessagesChanged", ({ queued }) => ({ ...transcript, queued })),
    Match.tag("StatusChanged", ({ status }) => ({ ...transcript, status })),
    Match.tag("SetupChanged", ({ setup }) => ({ ...transcript, setup })),
    Match.tag("TurnHandedOver", (handedOver) => ({
      ...transcript,
      turns: changeTurn(transcript.turns, handedOver.turnId, (turn) => ({
        ...turn,
        ranOn: handedOver.ranOn,
      })),
    })),
    Match.tag("AgentStatusesChanged", ({ agentStatuses, backgroundTasks }) => ({
      ...transcript,
      agentStatuses,
      backgroundTasks,
    })),
    Match.orElse((event) => ({
      ...transcript,
      turns: applyThreadEvent(transcript.turns, event),
      waiting: waitingAfter(transcript.waiting, event),
    })),
  )

export const MessageText = Schema.Trimmed.check(Schema.isNonEmpty())

export const MessageInput = Schema.Struct({ ...SentMessage.fields, message: MessageText })

export type MessageInput = typeof MessageInput.Type

export const MessageInputWithContext = Schema.Struct({
  ...MessageInput.fields,
  context: Schema.NullOr(CapturedContext),
})

export type MessageInputWithContext = typeof MessageInputWithContext.Type

const MessageId = Schema.String.check(Schema.isUUID())

export const SendGlobalMessage = Schema.Struct({
  messageId: MessageId,
  ...MessageInputWithContext.fields,
})

export type SendGlobalMessage = typeof SendGlobalMessage.Type

const hasContent = Schema.makeFilter(
  ({ message, feedback }: { readonly message: string; readonly feedback: ReadonlyArray<string> }) =>
    message !== "" || feedback.length > 0 || "Write a message or attach Feedback notes",
)

const threadMessageFields = {
  message: Schema.Trimmed,
  images: SentMessage.fields.images,
  feedback: Schema.Array(Schema.String),
}

export const SendThreadMessage = Schema.Struct({
  messageId: MessageId,
  threadId: Schema.String,
  ...threadMessageFields,
}).check(hasContent)

export const AnswerLeadQuestionInput = Schema.Struct({
  threadId: Schema.String,
  askedAt: Schema.DateTimeUtcFromString,
  messageId: Schema.String.check(Schema.isUUID()),
  message: MessageText,
  answer: DecisionAnswered.fields.answer,
})

export type ThreadMessageInput = Omit<typeof SendThreadMessage.Type, "threadId" | "messageId">

export const nothingUnsent: SentMessage = { message: "", images: [] }

export const isNothingUnsent = ({ message, images }: SentMessage) =>
  message === "" && images.length === 0

export const MessageDelivery = Schema.Literals(["started", "queued"])

export type MessageDelivery = typeof MessageDelivery.Type

export const SteerDelivery = Schema.Literals(["steered", ...MessageDelivery.literals])

export type SteerDelivery = typeof SteerDelivery.Type

export const ThreadStart = Schema.Union([ThreadCheckout, LocalFolder])

export type ThreadStart = typeof ThreadStart.Type

export const workplaceOf = ({
  checkout,
  usersFolder,
}: Pick<Thread, "checkout" | "usersFolder">): ThreadRepository | null =>
  usersFolder ?? checkout?.repository ?? null

export const githubCheckoutOf = ({ checkout }: Pick<Thread, "checkout">) =>
  checkout !== null && isOnGitHub(checkout.repository)
    ? { repository: checkout.repository, baseBranch: checkout.baseBranch }
    : null

const threadSetupFields = {
  checkout: Schema.NullOr(ThreadStart),
  harness: AgentHarness,
  ...ModelChoice.fields,
  permissionMode: Schema.NullOr(PermissionMode),
  place: ThreadPlace,
  localSkills: Schema.Boolean,
}

export const NewThread = Schema.Struct({
  ...threadSetupFields,
  ...MessageInput.fields,
})

export const NewLead = Schema.Struct({
  ...threadSetupFields,
  name: MessageText,
  lead: Lead,
})

export type NewLead = typeof NewLead.Type

export type NewThread = typeof NewThread.Type

export class SandboxProviderInfo extends Schema.Class<SandboxProviderInfo>("SandboxProviderInfo")({
  id: Schema.String,
  name: Schema.String,
  harnesses: Schema.NonEmptyArray(AgentHarness),
}) {}

export class ThreadChanges extends Schema.Class<ThreadChanges>("ThreadChanges")({
  id: Schema.String,
  files: Schema.Array(ChangedFile),
}) {}

export class KeptThread extends Schema.Class<KeptThread>("KeptThread")({
  thread: Thread,
  reason: Schema.Literals(["uncommittedChanges", "unchecked"]),
}) {}

export class ThreadsRemoved extends Schema.Class<ThreadsRemoved>("ThreadsRemoved")({
  removed: Schema.Array(Schema.String),
  kept: Schema.Array(KeptThread),
  skipped: Schema.Array(Schema.String).pipe(Schema.withConstructorDefault(Effect.succeed([]))),
  failed: Schema.Array(Schema.String).pipe(Schema.withConstructorDefault(Effect.succeed([]))),
}) {}

export class FailedRemoval extends Schema.Class<FailedRemoval>("FailedRemoval")({
  thread: Thread,
  reason: Schema.String,
}) {}

export class InvalidLocalCheckout extends Schema.TaggedError<InvalidLocalCheckout>()(
  "InvalidLocalCheckout",
  { message: Schema.String },
) {}

export class ThreadNotFound extends Schema.TaggedError<ThreadNotFound>()("ThreadNotFound", {
  threadId: Schema.String,
}) {}

export class ThreadBusy extends Schema.TaggedError<ThreadBusy>()("ThreadBusy", {}) {}

export class QueuedMessageStarted extends Schema.TaggedError<QueuedMessageStarted>()(
  "QueuedMessageStarted",
  {},
) {}

export class RequestWaiting extends Schema.TaggedError<RequestWaiting>()("RequestWaiting", {}) {}

export class RequestNotWaiting extends Schema.TaggedError<RequestNotWaiting>()(
  "RequestNotWaiting",
  {},
) {}

export class StartFreshRefused extends Schema.TaggedError<StartFreshRefused>()(
  "StartFreshRefused",
  { reason: Schema.Literals(["running", "queued", "waiting"]) },
) {}

export const EndedGlobalChatSession = Schema.Struct({
  id: Schema.String,
  startedAt: Schema.DateTimeUtcFromString,
  endedAt: Schema.DateTimeUtcFromString,
})

export type EndedGlobalChatSession = typeof EndedGlobalChatSession.Type

export class GlobalChatSessionNotFound extends Schema.TaggedError<GlobalChatSessionNotFound>()(
  "GlobalChatSessionNotFound",
  { id: Schema.String },
) {}

export class ThreadError extends Schema.TaggedError<ThreadError>()("ThreadError", {
  message: Schema.String,
}) {}

export const ImageFile = Schema.TaggedStruct("ImageFile", {
  mediaType: Schema.String,
  data: Schema.String,
})

export const ThreadFile = Schema.Union([TextFile, ImageFile, BinaryFile, FileTooLarge])

export type ThreadFile = typeof ThreadFile.Type

const videoTypes = new Map([
  ["m4v", "video/mp4"],
  ["mov", "video/quicktime"],
  ["mp4", "video/mp4"],
  ["webm", "video/webm"],
])

export const videoTypeOf = (path: string) =>
  videoTypes.get(/\.([^./\\]+)$/.exec(path)?.[1]?.toLowerCase() ?? "")

export const MAX_FOUND_FILES = 500

export const NamedPaths = Schema.Array(Schema.String).check(Schema.isMaxLength(MAX_FOUND_FILES))
