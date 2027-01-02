import { Schema, Struct } from "effect"
import { Rpc, RpcGroup } from "effect/rpc"
import {
  ACTIVITY_PAGE_SIZE,
  Activity,
  ACTIVITY_CHART_DAYS,
  ActivityDay,
  ActivityLogError,
  ActivityPage,
} from "./activity"
import { AgentReviewFailure, AgentReviewState, ReviewPrompt } from "./agentReview"
import { AskAnswer, AskFailure, AskPlace, AskQuestion } from "./ask"
import { RendererEvent } from "./diagnostics"
import { AgentHarness, HarnessSettings, HarnessVersions, PermissionMode } from "./harness"
import {
  Thread,
  ListedStanding,
  ThreadsChange,
  ThreadBusy,
  ThreadChanges,
  AgentCommand,
  ThreadError,
  HarnessStatuses,
  ThreadPlace,
  ThreadStart,
  ThreadNotFound,
  ThreadsRemoved,
  EndedGlobalChatSession,
  GlobalChatSessionNotFound,
  Image,
  InvalidLocalCheckout,
  LocalCheckout,
  MessageInput,
  MessageInputWithContext,
  SendGlobalMessage,
  LeadChange,
  ModelChoice,
  ThreadModelChoice,
  MessageText,
  NewLead,
  NewThread,
  QueuedMessageStarted,
  FailedRemoval,
  RequestAnswer,
  RequestNotWaiting,
  RequestWaiting,
  SandboxProviderInfo,
  AnswerLeadQuestionInput,
  SendThreadMessage,
  SentMessage,
  StartFreshRefused,
  TranscriptUpdate,
  TurnEnd,
  ThreadFile,
  NamedPaths,
} from "./thread"
import { ConnectionError, GitHubConnection } from "./connection"
import {
  DiffSide,
  ReviewThreadResolutionError,
  PublishedComment,
  Reaction,
  ReactionError,
  ReactionGroup,
  ReplyError,
} from "./comment"
import { CreateDraftError, Draft, UpdateDraftError } from "./draft"
import { SavedDescription, UpdateDescriptionError } from "./description"
import { EngineFeature, EngineSettings } from "./engine"
import { FeedbackNote, LineNote } from "./feedbackNote"
import { Note, NoteChanged, NoteRefused } from "./squadNote"
import { CheckInAnswer, CheckInChanges, CheckInError, CheckInNotWaiting } from "./checkIn"
import { FollowedRepository, InvalidRepositoryInput, ThreadRepository } from "./followedRepository"
import { MergeAction, MergePullRequestError, TurnOffAutoMergeError } from "./merge"
import { InputAttachment, InboxItems, AgentInputAnswer, AgentInputNotWaiting } from "./inbox"
import { ListChange } from "./listChange"
import { NeedsYouItems, TurnSeen } from "./needsYou"
import {
  OutsideAgent,
  OutsideAgentDecision,
  OutsideAgentNotFound,
  OutsideAgentRequestNotWaiting,
} from "./outsideAgent"
import {
  LoadPullRequestError,
  PullRequestRef,
  PullRequestStatus,
  PullRequestWorkspace,
} from "./pullRequest"
import {
  ThreadPullRequest,
  LatestPullRequestListings,
  PullRequestListings,
} from "./pullRequestList"
import {
  ReviewQueue,
  ReviewQueueAddition,
  ReviewQueueError,
  QueuedPullRequest,
} from "./reviewQueue"
import { FileContents, GetFileContentsError, RepositoryFiles } from "./repository"
import { ReviewDecision, SubmitReviewError } from "./review"
import { Revision, RevisionSide, StaleRevision } from "./revision"
import { ResumableDestination, SavedPlaceError } from "./savedPlace"
import { InvalidWorktreesFolder, SettingsError } from "./settings"
import { Highlights } from "./highlight"
import { SinceLooked } from "./sinceLooked"
import { StorageError, StorageItem } from "./storage"
import { ListedSchedule, Subscription } from "./subscription"
import { ToDo, ToDoError, ToDoImageSize, ToDoImageUploads, ToDoTitle } from "./toDo"
import { TourFailure, TourState } from "./tour"

export const RPC_PATH = "/rpc"

export const CLI_FILE = "cli.json"

export const CliEndpoint = Schema.fromJsonString(
  Schema.Struct({
    port: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })),
    pid: Schema.Int.check(Schema.isGreaterThan(0)),
    id: Schema.String.check(Schema.isUUID()),
    token: Schema.String.check(Schema.isPattern(/^[\w-]{43}$/)),
  }),
)

export const THREAD_FILES_PATH = "/thread-files"

export const SANDBOX_TUNNEL_PATH = "/sandbox-tunnel"

export const NO_HOST_CONNECTION_STATUS = 503

export const TOKEN_PARAM = "token"

export const NewDraft = Schema.Struct({
  pullRequestId: Schema.String,
  revision: Revision,
  path: Schema.String,
  side: DiffSide,
  line: Schema.Int,
  body: Schema.NonEmptyString,
})

export type NewDraft = typeof NewDraft.Type

export const DraftToFind = NewDraft.mapFields(Struct.omit(["revision"]))

export type DraftToFind = typeof DraftToFind.Type

export const FoundDraft = Schema.Struct({ id: Schema.String, body: Schema.String })

export type FoundDraft = typeof FoundDraft.Type

const toDoSave = {
  success: Schema.Struct({ id: Schema.Int, savedImages: Schema.Int }),
  error: ToDoError,
}

const NamedGroup = Schema.Struct({ id: Schema.String, name: MessageText })

export class GlassRpcs extends RpcGroup.make(
  Rpc.make("GetBackendId", { success: Schema.String }),
  Rpc.make("GetSavedPlaces", {
    success: Schema.Array(ResumableDestination),
    error: SavedPlaceError,
  }),
  Rpc.make("SavePlace", {
    payload: { destination: ResumableDestination },
    error: SavedPlaceError,
  }),
  Rpc.make("WriteTour", {
    payload: { pullRequest: PullRequestRef, revision: Revision },
    error: TourFailure,
  }),
  Rpc.make("CancelTour", { payload: { pullRequest: PullRequestRef }, error: TourFailure }),
  Rpc.make("WatchTour", {
    payload: { pullRequest: PullRequestRef },
    success: TourState,
    error: TourFailure,
    stream: true,
  }),
  Rpc.make("StartAgentReview", {
    payload: { pullRequest: PullRequestRef, revision: Revision },
    error: AgentReviewFailure,
  }),
  Rpc.make("CancelAgentReview", {
    payload: { pullRequest: PullRequestRef },
    error: AgentReviewFailure,
  }),
  Rpc.make("WatchAgentReview", {
    payload: { pullRequest: PullRequestRef },
    success: AgentReviewState,
    error: AgentReviewFailure,
    stream: true,
  }),
  Rpc.make("Ask", {
    payload: {
      pullRequest: PullRequestRef,
      revision: Revision,
      place: AskPlace,
      question: AskQuestion,
    },
    success: AskAnswer,
    error: AskFailure,
  }),
  Rpc.make("WatchSettingsChanges", { success: Schema.Void, stream: true }),
  Rpc.make("GetReviewPrompt", { success: ReviewPrompt, error: SettingsError }),
  Rpc.make("SetReviewPrompt", {
    payload: { prompt: ReviewPrompt },
    success: ReviewPrompt,
    error: SettingsError,
  }),
  Rpc.make("GetEngineSettings", {
    payload: { feature: EngineFeature },
    success: EngineSettings,
    error: SettingsError,
  }),
  Rpc.make("SetEngineSettings", {
    payload: { feature: EngineFeature, engineSettings: EngineSettings },
    success: EngineSettings,
    error: SettingsError,
  }),
  Rpc.make("GetReviewQueueWork", {
    payload: { feature: EngineFeature },
    success: Schema.Boolean,
    error: SettingsError,
  }),
  Rpc.make("SetReviewQueueWork", {
    payload: { feature: EngineFeature, enabled: Schema.Boolean },
    error: SettingsError,
  }),
  Rpc.make("GetStorageBreakdown", { success: Schema.Array(StorageItem), error: StorageError }),
  Rpc.make("ListFollowedRepositories", {
    success: Schema.Array(FollowedRepository),
    error: SettingsError,
  }),
  Rpc.make("FollowRepository", {
    payload: { input: Schema.String },
    success: Schema.Array(FollowedRepository),
    error: Schema.Union([InvalidRepositoryInput, SettingsError]),
  }),
  Rpc.make("UnfollowRepository", {
    payload: { repository: FollowedRepository },
    success: Schema.Array(FollowedRepository),
    error: SettingsError,
  }),
  Rpc.make("ListPullRequests", {
    success: PullRequestListings,
    error: Schema.Union([SettingsError, ConnectionError]),
  }),
  Rpc.make("WatchPullRequests", { success: LatestPullRequestListings, stream: true }),
  Rpc.make("WatchReviewQueue", { success: ReviewQueue, error: ReviewQueueError, stream: true }),
  Rpc.make("WatchReviewQueueRefresh", {
    success: Schema.NullOr(Schema.Union([ReviewQueueError, ConnectionError])),
    stream: true,
  }),
  Rpc.make("RefreshReviewQueue", { error: Schema.Union([ReviewQueueError, ConnectionError]) }),
  Rpc.make("AddToReviewQueue", {
    payload: { references: Schema.Array(PullRequestRef) },
    success: ReviewQueueAddition,
    error: Schema.Union([ReviewQueueError, ConnectionError]),
  }),
  Rpc.make("RemoveFromReviewQueue", {
    payload: { reference: PullRequestRef },
    success: Schema.NullOr(QueuedPullRequest),
    error: ReviewQueueError,
  }),
  Rpc.make("RestoreToReviewQueue", {
    payload: { queued: QueuedPullRequest },
    error: ReviewQueueError,
  }),
  Rpc.make("GetConnection", {
    success: GitHubConnection,
    error: ConnectionError,
  }),
  Rpc.make("LoadPullRequest", {
    payload: { pullRequest: PullRequestRef },
    success: PullRequestWorkspace,
    error: LoadPullRequestError,
  }),
  Rpc.make("WatchSinceLooked", {
    payload: { pullRequest: PullRequestRef, revision: Revision },
    success: SinceLooked,
    stream: true,
  }),
  Rpc.make("WatchPullRequestStatus", {
    payload: {
      pullRequestId: Schema.String,
      workspace: Schema.Struct({
        revision: Revision,
        updatedAt: Schema.DateTimeUtcFromString,
        requestedReviewers: Schema.Array(Schema.String),
      }),
    },
    success: Schema.Struct({ status: Schema.NullOr(PullRequestStatus), changed: Schema.Boolean }),
    stream: true,
  }),
  Rpc.make("RefreshPullRequestStatus", {
    payload: { pullRequestId: Schema.String },
  }),
  Rpc.make("GetFileContents", {
    payload: {
      pullRequest: PullRequestRef,
      revision: Revision,
      side: RevisionSide,
      path: Schema.String,
    },
    success: FileContents,
    error: GetFileContentsError,
  }),
  Rpc.make("ListRepositoryFiles", {
    payload: { pullRequest: PullRequestRef, revision: Revision },
    success: RepositoryFiles,
    error: ConnectionError,
  }),
  Rpc.make("SetFileViewed", {
    payload: {
      pullRequestId: Schema.String,
      revision: Revision,
      path: Schema.String,
      viewed: Schema.Boolean,
    },
    error: Schema.Union([StaleRevision, ConnectionError]),
  }),
  Rpc.make("CreateDraft", {
    payload: NewDraft,
    success: Draft,
    error: CreateDraftError,
  }),
  Rpc.make("FindDrafts", {
    payload: DraftToFind,
    success: Schema.Array(FoundDraft),
    error: ConnectionError,
  }),
  Rpc.make("UpdateDraft", {
    payload: { id: Schema.String, body: Schema.NonEmptyString },
    error: UpdateDraftError,
  }),
  Rpc.make("DeleteDraft", {
    payload: { id: Schema.String },
    error: ConnectionError,
  }),
  Rpc.make("SubmitReview", {
    payload: {
      pullRequestId: Schema.String,
      revision: Revision,
      decision: ReviewDecision,
      summary: Schema.String,
    },
    error: SubmitReviewError,
  }),
  Rpc.make("MergePullRequest", {
    payload: { pullRequestId: Schema.String, revision: Revision, action: MergeAction },
    error: MergePullRequestError,
  }),
  Rpc.make("TurnOffAutoMerge", {
    payload: { pullRequestId: Schema.String },
    error: TurnOffAutoMergeError,
  }),
  Rpc.make("UpdatePullRequestDescription", {
    payload: {
      pullRequestId: Schema.String,
      previous: Schema.String,
      description: Schema.String,
    },
    success: SavedDescription,
    error: UpdateDescriptionError,
  }),
  Rpc.make("ReplyToReviewThread", {
    payload: { reviewThreadId: Schema.String, body: Schema.NonEmptyString },
    success: PublishedComment,
    error: ReplyError,
  }),
  Rpc.make("SetReviewThreadResolved", {
    payload: { reviewThreadId: Schema.String, resolved: Schema.Boolean },
    success: Schema.Boolean,
    error: ReviewThreadResolutionError,
  }),
  Rpc.make("SetReaction", {
    payload: { subjectId: Schema.String, reaction: Reaction, reacted: Schema.Boolean },
    success: Schema.Array(ReactionGroup),
    error: ReactionError,
  }),
  Rpc.make("RecordActivity", { payload: Activity }),
  Rpc.make("ListActivity", {
    payload: {
      limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: ACTIVITY_PAGE_SIZE })),
      beforeId: Schema.optionalKey(Schema.Int),
    },
    success: ActivityPage,
    error: Schema.Union([ConnectionError, ActivityLogError]),
  }),
  Rpc.make("ListActivityDays", {
    payload: { now: Schema.DateTimeUtcFromString },
    success: Schema.Array(ActivityDay).check(Schema.isMaxLength(ACTIVITY_CHART_DAYS)),
    error: Schema.Union([ConnectionError, ActivityLogError]),
  }),
  Rpc.make("ListToDos", { success: Schema.Array(ToDo), error: ToDoError }),
  Rpc.make("WatchToDos", { success: ListChange(ToDo), error: ToDoError, stream: true }),
  Rpc.make("AddToDo", {
    payload: { title: ToDoTitle, notes: Schema.String, images: ToDoImageUploads },
    ...toDoSave,
  }),
  Rpc.make("EditToDo", {
    payload: { id: Schema.Int, title: ToDoTitle, notes: Schema.String },
    error: ToDoError,
  }),
  Rpc.make("SetToDoDone", { payload: { id: Schema.Int, done: Schema.Boolean }, error: ToDoError }),
  Rpc.make("DeleteToDo", { payload: { id: Schema.Int }, error: ToDoError }),
  Rpc.make("AttachToDoImages", {
    payload: { id: Schema.Int, images: ToDoImageUploads },
    ...toDoSave,
  }),
  Rpc.make("RemoveToDoImage", { payload: { id: Schema.Int }, error: ToDoError }),
  Rpc.make("ReadToDoImage", {
    payload: { id: Schema.Int, size: ToDoImageSize },
    success: Image,
    error: ToDoError,
  }),
  Rpc.make("WatchThreads", {
    success: ThreadsChange,
    error: ThreadError,
    stream: true,
  }),
  Rpc.make("WatchThreadCleanup", {
    success: Schema.Array(Schema.String),
    stream: true,
    error: ThreadError,
  }),
  Rpc.make("ConfirmThreadCleanup", { payload: { threadId: Schema.String }, error: ThreadError }),
  Rpc.make("WatchFailedRemovals", { success: Schema.Array(FailedRemoval), stream: true }),
  Rpc.make("WatchThreadStandings", { success: ListChange(ListedStanding), stream: true }),
  Rpc.make("BringBackThread", {
    payload: { threadId: Schema.String },
    error: Schema.Union([ThreadNotFound, ThreadError]),
  }),
  Rpc.make("WatchHighlights", {
    payload: { threadId: Schema.String },
    success: Highlights,
    error: Schema.Union([ThreadNotFound, ThreadError]),
    stream: true,
  }),
  Rpc.make("SettleThread", {
    payload: { threadId: Schema.String },
    error: Schema.Union([ThreadNotFound, ThreadError]),
  }),
  Rpc.make("RenameThread", {
    payload: { threadId: Schema.String, name: MessageText },
    error: Schema.Union([ThreadNotFound, ThreadError]),
  }),
  Rpc.make("SetThreadGroup", {
    payload: { threadId: Schema.String, group: Schema.NullOr(NamedGroup) },
    error: Schema.Union([ThreadNotFound, ThreadError]),
  }),
  Rpc.make("UngroupThreads", {
    payload: { groupId: Schema.String },
    error: ThreadError,
  }),
  Rpc.make("RenameThreadGroup", {
    payload: NamedGroup,
    error: ThreadError,
  }),
  Rpc.make("WatchThreadPullRequests", {
    success: ListChange(ThreadPullRequest),
    error: ThreadError,
    stream: true,
  }),
  Rpc.make("WatchSubscriptions", {
    payload: { subscriber: Schema.String },
    success: Schema.Array(Subscription),
    error: ThreadError,
    stream: true,
  }),
  Rpc.make("SubscribeToPullRequest", {
    payload: { threadId: Schema.String, pullRequest: PullRequestRef },
    error: ThreadError,
  }),
  Rpc.make("EndSubscription", {
    payload: { subscriber: Schema.String, subscriptionId: Schema.String },
    error: ThreadError,
  }),
  Rpc.make("WatchSchedules", {
    success: Schema.Array(ListedSchedule),
    error: ThreadError,
    stream: true,
  }),
  Rpc.make("WatchInbox", { success: InboxItems, stream: true }),
  Rpc.make("WatchNeedsYou", { success: NeedsYouItems, stream: true }),
  Rpc.make("MarkTurnSeen", {
    payload: TurnSeen,
    error: ThreadError,
  }),
  Rpc.make("MarkTurnUnseen", {
    payload: { threadId: Schema.String },
    error: ThreadError,
  }),
  Rpc.make("GetInputAttachments", {
    payload: { id: Schema.String },
    success: Schema.Array(InputAttachment),
    error: AgentInputNotWaiting,
  }),
  Rpc.make("AnswerAgentInput", {
    payload: { id: Schema.String, answer: AgentInputAnswer },
    error: AgentInputNotWaiting,
  }),
  Rpc.make("GetCheckInChanges", {
    payload: { checkInId: Schema.String },
    success: CheckInChanges,
    error: CheckInNotWaiting,
  }),
  Rpc.make("ListCheckInNotes", {
    payload: { checkInId: Schema.String },
    success: Schema.Array(LineNote),
    error: Schema.Union([CheckInNotWaiting, CheckInError]),
  }),
  Rpc.make("SaveCheckInNote", {
    payload: { checkInId: Schema.String, note: LineNote },
    success: Schema.Array(LineNote),
    error: Schema.Union([CheckInNotWaiting, CheckInError]),
  }),
  Rpc.make("RemoveCheckInNote", {
    payload: { checkInId: Schema.String, noteId: Schema.String },
    success: Schema.Array(LineNote),
    error: Schema.Union([CheckInNotWaiting, CheckInError]),
  }),
  Rpc.make("AnswerCheckIn", {
    payload: { checkInId: Schema.String, answer: CheckInAnswer },
    error: Schema.Union([CheckInNotWaiting, CheckInError]),
  }),
  Rpc.make("GetMcpEndpoint", { success: Schema.Struct({ url: Schema.String }) }),
  Rpc.make("WatchOutsideAgents", { success: Schema.Array(OutsideAgent), stream: true }),
  Rpc.make("AnswerOutsideAgentRequest", {
    payload: { id: Schema.String, decision: OutsideAgentDecision },
    error: OutsideAgentRequestNotWaiting,
  }),
  Rpc.make("RevokeOutsideAgent", {
    payload: { id: Schema.String },
    error: OutsideAgentNotFound,
  }),
  Rpc.make("WatchTranscript", {
    payload: { threadId: Schema.String },
    success: TranscriptUpdate,
    error: Schema.Union([ThreadNotFound, ThreadError]),
    stream: true,
  }),
  Rpc.make("LoadEarlierTurns", {
    payload: { threadId: Schema.String, before: Schema.String },
    error: Schema.Union([ThreadNotFound, ThreadError]),
  }),
  Rpc.make("ListLocalCheckouts", {
    success: Schema.Array(LocalCheckout),
    error: ThreadError,
  }),
  Rpc.make("LinkLocalCheckout", {
    payload: { path: Schema.String, repository: Schema.optionalKey(FollowedRepository) },
    success: LocalCheckout,
    error: Schema.Union([InvalidLocalCheckout, ThreadError]),
  }),
  Rpc.make("SetSetupCommand", {
    payload: { repository: ThreadRepository, command: Schema.NullOr(Schema.String) },
    error: ThreadError,
  }),
  Rpc.make("GetNewThreadDefaultBranch", {
    payload: { place: ThreadPlace, repository: ThreadRepository },
    success: Schema.NullOr(Schema.String),
    error: Schema.Union([InvalidLocalCheckout, ConnectionError, ThreadError]),
  }),
  Rpc.make("ListNewThreadBranches", {
    payload: { place: ThreadPlace, repository: ThreadRepository },
    success: Schema.Array(Schema.String),
    error: Schema.Union([InvalidLocalCheckout, ConnectionError, ThreadError]),
  }),
  Rpc.make("WatchHarnesses", {
    payload: { place: ThreadPlace },
    success: HarnessStatuses,
    stream: true,
  }),
  Rpc.make("RefreshHarness", { payload: { harness: AgentHarness, place: ThreadPlace } }),
  Rpc.make("WatchHarnessVersions", { success: HarnessVersions, stream: true }),
  Rpc.make("UpgradeHarness", { payload: { harness: AgentHarness } }),
  Rpc.make("GetHarnessSettings", { success: HarnessSettings, error: SettingsError }),
  Rpc.make("SetHarnessSettings", {
    payload: { harnesses: HarnessSettings },
    success: HarnessSettings,
    error: SettingsError,
  }),
  Rpc.make("GetWorktreesFolder", { success: Schema.NullOr(Schema.String), error: SettingsError }),
  Rpc.make("SetWorktreesFolder", {
    payload: { folder: Schema.NullOr(Schema.String) },
    success: Schema.NullOr(Schema.String),
    error: Schema.Union([InvalidWorktreesFolder, SettingsError]),
  }),
  Rpc.make("ListNewThreadCommands", {
    payload: {
      harness: AgentHarness,
      place: ThreadPlace,
      repository: Schema.NullOr(ThreadRepository),
      localSkills: Schema.Boolean,
    },
    success: Schema.Array(AgentCommand),
    error: Schema.Union([InvalidLocalCheckout, ThreadError]),
  }),
  Rpc.make("ListThreadCommands", {
    payload: { threadId: Schema.String },
    success: Schema.Array(AgentCommand),
    error: Schema.Union([ThreadNotFound, ThreadError]),
  }),
  Rpc.make("SearchNewThreadFiles", {
    payload: { place: ThreadPlace, from: ThreadStart, query: Schema.String },
    success: Schema.Array(Schema.String),
    error: Schema.Union([InvalidLocalCheckout, ThreadError]),
  }),
  Rpc.make("SearchThreadFiles", {
    payload: { threadId: Schema.String, query: Schema.String },
    success: Schema.Array(Schema.String),
    error: Schema.Union([ThreadNotFound, ThreadError]),
  }),
  Rpc.make("FindThreadFiles", {
    payload: { threadId: Schema.String, paths: NamedPaths },
    success: Schema.Array(Schema.String),
    error: Schema.Union([ThreadNotFound, ThreadError]),
  }),
  Rpc.make("GetThreadFile", {
    payload: { threadId: Schema.String, path: Schema.String },
    success: ThreadFile,
    error: Schema.Union([ThreadNotFound, ThreadError]),
  }),
  Rpc.make("LocateThreadFile", {
    payload: { threadId: Schema.String, path: Schema.String },
    success: Schema.String,
    error: Schema.Union([ThreadNotFound, ThreadError]),
  }),
  Rpc.make("ListSandboxProviders", { success: Schema.Array(SandboxProviderInfo) }),
  Rpc.make("CreateThread", {
    payload: NewThread,
    success: Thread,
    error: Schema.Union([InvalidLocalCheckout, ThreadError]),
  }),
  Rpc.make("CreateLead", {
    payload: NewLead,
    success: Thread,
    error: Schema.Union([InvalidLocalCheckout, ThreadError]),
  }),
  Rpc.make("OpenSideChat", {
    payload: { threadId: Schema.String },
    success: Thread,
    error: Schema.Union([ThreadNotFound, ThreadError]),
  }),
  Rpc.make("CloseSideChat", {
    payload: { threadId: Schema.String },
    error: Schema.Union([ThreadNotFound, ThreadError]),
  }),
  Rpc.make("SendMessage", {
    payload: SendThreadMessage,
    error: Schema.Union([ThreadNotFound, RequestWaiting, ThreadError]),
  }),
  Rpc.make("AnswerLeadQuestion", {
    payload: AnswerLeadQuestionInput,
    error: Schema.Union([ThreadNotFound, RequestWaiting, ThreadError]),
  }),
  Rpc.make("Steer", {
    payload: { threadId: Schema.String, ...MessageInput.fields },
    error: Schema.Union([ThreadNotFound, RequestWaiting, ThreadError]),
  }),
  Rpc.make("CancelQueuedMessage", {
    payload: { threadId: Schema.String, queuedMessageId: Schema.String },
    success: Schema.Array(FeedbackNote),
    error: Schema.Union([ThreadNotFound, QueuedMessageStarted, ThreadError]),
  }),
  Rpc.make("SendQueuedMessage", {
    payload: { threadId: Schema.String, queuedMessageId: Schema.String },
    error: Schema.Union([ThreadNotFound, ThreadBusy, RequestWaiting, ThreadError]),
  }),
  Rpc.make("StopTurn", {
    payload: { threadId: Schema.String },
    error: Schema.Union([ThreadNotFound, ThreadError]),
  }),
  Rpc.make("StopBackgroundTask", {
    payload: { threadId: Schema.String, taskId: Schema.String },
    error: Schema.Union([ThreadNotFound, ThreadError]),
  }),
  Rpc.make("ReachSandbox", {
    payload: { threadId: Schema.String },
    error: Schema.Union([ThreadNotFound, ThreadError]),
  }),
  Rpc.make("GetUnsentMessage", {
    payload: { threadId: Schema.String },
    success: SentMessage,
    error: Schema.Union([ThreadNotFound, ThreadError]),
  }),
  Rpc.make("SaveUnsentMessage", {
    payload: { threadId: Schema.String, ...SentMessage.fields },
    error: Schema.Union([ThreadNotFound, ThreadError]),
  }),
  Rpc.make("GetNewThreadUnsentMessage", { success: SentMessage, error: ThreadError }),
  Rpc.make("SaveNewThreadUnsentMessage", { payload: SentMessage, error: ThreadError }),
  Rpc.make("ChangeThreadModel", {
    payload: { threadId: Schema.String, ...ThreadModelChoice.fields },
    success: Thread,
    error: Schema.Union([ThreadNotFound, ThreadError]),
  }),
  Rpc.make("ChangePermissionMode", {
    payload: { threadId: Schema.String, permissionMode: PermissionMode },
    success: Thread,
    error: Schema.Union([ThreadNotFound, ThreadError]),
  }),
  Rpc.make("ChangeLead", {
    payload: { threadId: Schema.String, change: LeadChange },
    success: Thread,
    error: Schema.Union([ThreadNotFound, ThreadError]),
  }),
  Rpc.make("WatchNotes", {
    payload: { threadId: Schema.String },
    success: Schema.Array(Note),
    error: ThreadError,
    stream: true,
  }),
  Rpc.make("WriteNote", {
    payload: {
      threadId: Schema.String,
      name: Schema.String,
      text: Schema.String,
      version: Schema.NullOr(Schema.Int),
    },
    success: Note,
    error: Schema.Union([NoteRefused, NoteChanged, ThreadError]),
  }),
  Rpc.make("DeleteNote", {
    payload: { threadId: Schema.String, name: Schema.String, version: Schema.Int },
    error: Schema.Union([NoteRefused, ThreadError]),
  }),
  Rpc.make("AnswerRequest", {
    payload: { threadId: Schema.String, requestId: Schema.String, answer: RequestAnswer },
    error: Schema.Union([ThreadNotFound, RequestNotWaiting, ThreadError]),
  }),
  Rpc.make("DismissQuestion", {
    payload: { threadId: Schema.String, requestId: Schema.String },
    error: Schema.Union([ThreadNotFound, RequestNotWaiting, ThreadError]),
  }),
  Rpc.make("GetThreadChanges", {
    payload: { threadId: Schema.String },
    success: ThreadChanges,
    error: Schema.Union([ThreadNotFound, ThreadError]),
  }),
  Rpc.make("ListFeedbackNotes", {
    payload: { threadId: Schema.String },
    success: Schema.Array(FeedbackNote),
    error: Schema.Union([ThreadNotFound, ThreadError]),
  }),
  Rpc.make("SaveFeedbackNote", {
    payload: { threadId: Schema.String, note: FeedbackNote },
    success: Schema.Array(FeedbackNote),
    error: Schema.Union([ThreadNotFound, ThreadError]),
  }),
  Rpc.make("RemoveFeedbackNote", {
    payload: { threadId: Schema.String, noteId: Schema.String },
    success: Schema.Array(FeedbackNote),
    error: Schema.Union([ThreadNotFound, ThreadError]),
  }),
  Rpc.make("RemoveThread", {
    payload: { threadId: Schema.String },
    error: Schema.Union([ThreadNotFound, ThreadError]),
  }),
  Rpc.make("RemoveSettledThreads", {
    payload: { threadIds: Schema.Array(Schema.String), force: Schema.Boolean },
    success: ThreadsRemoved,
  }),
  Rpc.make("GetGlobalChatModel", {
    success: ModelChoice,
    error: ThreadError,
  }),
  Rpc.make("ChangeGlobalChatModel", {
    payload: ModelChoice.fields,
    error: ThreadError,
  }),
  Rpc.make("WatchGlobalTranscript", {
    success: TranscriptUpdate,
    error: ThreadError,
    stream: true,
  }),
  Rpc.make("LoadEarlierGlobalTurns", {
    payload: { before: Schema.String },
    error: ThreadError,
  }),
  Rpc.make("SendGlobalMessage", {
    payload: SendGlobalMessage,
    error: Schema.Union([RequestWaiting, ThreadError]),
  }),
  Rpc.make("SteerGlobal", {
    payload: MessageInputWithContext,
    error: Schema.Union([RequestWaiting, ThreadError]),
  }),
  Rpc.make("CancelGlobalQueuedMessage", {
    payload: { queuedMessageId: Schema.String },
    error: Schema.Union([QueuedMessageStarted, ThreadError]),
  }),
  Rpc.make("SendGlobalQueuedMessage", {
    payload: { queuedMessageId: Schema.String },
    error: Schema.Union([ThreadBusy, RequestWaiting, ThreadError]),
  }),
  Rpc.make("StopGlobalTurn", { error: ThreadError }),
  Rpc.make("AnswerGlobalRequest", {
    payload: { requestId: Schema.String, answer: RequestAnswer },
    error: Schema.Union([RequestNotWaiting, ThreadError]),
  }),
  Rpc.make("DismissGlobalQuestion", {
    payload: { requestId: Schema.String },
    error: Schema.Union([RequestNotWaiting, ThreadError]),
  }),
  Rpc.make("GetGlobalUnsentMessage", { success: SentMessage, error: ThreadError }),
  Rpc.make("SaveGlobalUnsentMessage", { payload: SentMessage, error: ThreadError }),
  Rpc.make("WatchGlobalUnseen", { success: Schema.NullOr(TurnEnd), stream: true }),
  Rpc.make("MarkGlobalTurnSeen", {
    payload: { endedAt: Schema.DateTimeUtcFromString },
    error: ThreadError,
  }),
  Rpc.make("StartGlobalChatFresh", {
    error: Schema.Union([StartFreshRefused, ThreadError]),
  }),
  Rpc.make("ListEndedGlobalChatSessions", {
    success: Schema.Array(EndedGlobalChatSession),
    error: ThreadError,
  }),
  Rpc.make("WatchGlobalChatSession", {
    payload: { id: Schema.String },
    success: TranscriptUpdate,
    error: Schema.Union([GlobalChatSessionNotFound, ThreadError]),
    stream: true,
  }),
  Rpc.make("LoadEarlierGlobalChatSessionTurns", {
    payload: { id: Schema.String, before: Schema.String },
    error: Schema.Union([GlobalChatSessionNotFound, ThreadError]),
  }),
  Rpc.make("ReportRendererEvents", {
    payload: { events: Schema.Array(RendererEvent) },
  }),
) {}

export type GlassRpcError = Rpc.Error<RpcGroup.Rpcs<typeof GlassRpcs>>
