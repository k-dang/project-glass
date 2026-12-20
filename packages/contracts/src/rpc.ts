import { Schema } from "effect"
import { AddSwarmMember, NewSwarm, PlanEdit, SendSwarmMessage, Swarm, SwarmMessage } from "./swarm"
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
import { AgentHarness, HarnessSettings, PermissionMode } from "./harness"
import {
  Thread,
  ListedStanding,
  ThreadsChange,
  ThreadBusy,
  ThreadChanges,
  AgentCommand,
  ThreadError,
  ChosenSkills,
  HarnessStatuses,
  ThreadPlace,
  ThreadNotFound,
  ThreadsRemoved,
  EndedGlobalChatSession,
  GlobalChatSessionNotFound,
  Image,
  InvalidLocalCheckout,
  LocalCheckout,
  MessageInput,
  MessageInputWithContext,
  Lead,
  ModelChoice,
  NewLead,
  NewThread,
  QueuedMessageStarted,
  FailedRemoval,
  RequestAnswer,
  RequestNotWaiting,
  RequestWaiting,
  SandboxProviderInfo,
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
import { EngineFeature, EngineSettings } from "./engine"
import { FeedbackNote, LineNote } from "./feedbackNote"
import { Note, NoteChanged, NoteRefused } from "./leadNote"
import { CheckInAnswer, CheckInChanges, CheckInError, CheckInNotWaiting } from "./checkIn"
import { FollowedRepository, InvalidRepositoryInput } from "./followedRepository"
import { MergeAction, MergePullRequestError } from "./merge"
import {
  InputAttachment,
  InboxItems,
  AgentInputAnswer,
  AgentInputNotWaiting,
  TurnSeen,
} from "./inbox"
import { Issue } from "./issue"
import { ListChange } from "./listChange"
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
import { Queue, QueueAddition, QueueError, QueuedPullRequest } from "./queue"
import { FileContents, GetFileContentsError, RepositoryFiles } from "./repository"
import { ReviewDecision, SubmitReviewError } from "./review"
import { Revision, RevisionSide, StaleRevision } from "./revision"
import { ResumableDestination, SavedPlace, SavedPlaceError } from "./savedPlace"
import { SettingsError } from "./settings"
import {
  InvalidSkillPackName,
  InvalidSkillPackUrl,
  LocalSkillsError,
  SkillPack,
  SkillPackError,
  SkillPackNameTaken,
  SkillPackNotFound,
  SkillPackNotReadable,
  SkillPackPreview,
  SkillPackSource,
  SkillPackUpdate,
} from "./skillPack"
import { ThreadReport } from "./report"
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

const toDoSave = {
  success: Schema.Struct({ id: Schema.Int, savedImages: Schema.Int }),
  error: ToDoError,
}

const skillPackList = { success: Schema.Array(SkillPack), error: SkillPackError }

const SkillPackReadError = Schema.Union([SkillPackNotReadable, SkillPackError, ConnectionError])

export class GlassRpcs extends RpcGroup.make(
  Rpc.make("GetBackendId", { success: Schema.String }),
  Rpc.make("GetSavedPlaces", { success: Schema.Array(SavedPlace), error: SavedPlaceError }),
  Rpc.make("SavePlace", {
    payload: { destination: ResumableDestination },
    success: SavedPlace,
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
  Rpc.make("GetQueueWork", {
    payload: { feature: EngineFeature },
    success: Schema.Boolean,
    error: SettingsError,
  }),
  Rpc.make("SetQueueWork", {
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
  Rpc.make("ListSkillPacks", skillPackList),
  Rpc.make("PreviewSkillPack", {
    payload: { url: Schema.String },
    success: SkillPackPreview,
    error: Schema.Union([InvalidSkillPackUrl, SkillPackReadError]),
  }),
  Rpc.make("AddSkillPack", {
    payload: { source: SkillPackSource, commit: Schema.String, name: Schema.String },
    success: Schema.Array(SkillPack),
    error: Schema.Union([InvalidSkillPackName, SkillPackNameTaken, SkillPackReadError]),
  }),
  Rpc.make("PreviewSkillPackUpdate", {
    payload: { name: Schema.String },
    success: SkillPackUpdate,
    error: Schema.Union([SkillPackNotFound, SkillPackReadError]),
  }),
  Rpc.make("UpdateSkillPack", {
    payload: { name: Schema.String, commit: Schema.String },
    success: Schema.Array(SkillPack),
    error: Schema.Union([SkillPackNotFound, SkillPackReadError]),
  }),
  Rpc.make("RemoveSkillPack", { payload: { name: Schema.String }, ...skillPackList }),
  Rpc.make("ListLocalSkills", {
    payload: { harness: AgentHarness },
    success: Schema.Array(Schema.String),
    error: LocalSkillsError,
  }),
  Rpc.make("ListPullRequests", {
    success: PullRequestListings,
    error: Schema.Union([SettingsError, ConnectionError]),
  }),
  Rpc.make("WatchPullRequests", { success: LatestPullRequestListings, stream: true }),
  Rpc.make("WatchQueue", { success: Queue, error: QueueError, stream: true }),
  Rpc.make("WatchQueueRefresh", {
    success: Schema.NullOr(Schema.Union([QueueError, ConnectionError])),
    stream: true,
  }),
  Rpc.make("RefreshQueue", { error: Schema.Union([QueueError, ConnectionError]) }),
  Rpc.make("AddToQueue", {
    payload: { references: Schema.Array(PullRequestRef) },
    success: QueueAddition,
    error: Schema.Union([QueueError, ConnectionError]),
  }),
  Rpc.make("RemoveFromQueue", {
    payload: { reference: PullRequestRef },
    success: Schema.NullOr(QueuedPullRequest),
    error: QueueError,
  }),
  Rpc.make("RestoreToQueue", {
    payload: { queued: QueuedPullRequest },
    error: QueueError,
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
  Rpc.make("WatchPullRequestStatus", {
    payload: {
      pullRequestId: Schema.String,
      workspace: Schema.NullOr(
        Schema.Struct({
          revision: Revision,
          updatedAt: Schema.DateTimeUtcFromString,
          requestedReviewers: Schema.Array(Schema.String),
        }),
      ),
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
    payload: {
      pullRequestId: Schema.String,
      pullRequest: PullRequestRef,
      revision: Revision,
      action: MergeAction,
    },
    error: MergePullRequestError,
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
  Rpc.make("WatchIssues", { success: ListChange(Issue), stream: true }),
  Rpc.make("BringBackThread", {
    payload: { threadId: Schema.String },
    error: Schema.Union([ThreadNotFound, ThreadError]),
  }),
  Rpc.make("WatchThreadReport", {
    payload: { threadId: Schema.String },
    success: Schema.NullOr(ThreadReport),
    stream: true,
  }),
  Rpc.make("ReadReportPicture", {
    payload: { id: Schema.String },
    success: Image,
    error: ThreadError,
  }),
  Rpc.make("SettleThread", {
    payload: { threadId: Schema.String },
    error: Schema.Union([ThreadNotFound, ThreadError]),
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
  Rpc.make("MarkTurnSeen", {
    payload: TurnSeen,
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
    payload: { path: Schema.String },
    success: LocalCheckout,
    error: Schema.Union([InvalidLocalCheckout, ThreadError]),
  }),
  Rpc.make("GetNewThreadDefaultBranch", {
    payload: { place: ThreadPlace, repository: FollowedRepository },
    success: Schema.NullOr(Schema.String),
    error: Schema.Union([InvalidLocalCheckout, ConnectionError, ThreadError]),
  }),
  Rpc.make("ListNewThreadBranches", {
    payload: { place: ThreadPlace, repository: FollowedRepository },
    success: Schema.Array(Schema.String),
    error: Schema.Union([InvalidLocalCheckout, ConnectionError, ThreadError]),
  }),
  Rpc.make("WatchHarnesses", {
    payload: { place: ThreadPlace },
    success: HarnessStatuses,
    stream: true,
  }),
  Rpc.make("RefreshHarness", { payload: { harness: AgentHarness, place: ThreadPlace } }),
  Rpc.make("GetHarnessSettings", { success: HarnessSettings, error: SettingsError }),
  Rpc.make("SetHarnessSettings", {
    payload: { harnesses: HarnessSettings },
    success: HarnessSettings,
    error: SettingsError,
  }),
  Rpc.make("ListNewThreadCommands", {
    payload: {
      harness: AgentHarness,
      place: ThreadPlace,
      repository: FollowedRepository,
      ...ChosenSkills.fields,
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
    payload: {
      place: ThreadPlace,
      repository: FollowedRepository,
      baseBranch: Schema.String,
      query: Schema.String,
    },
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
  Rpc.make("ListSandboxProviders", { success: Schema.Array(SandboxProviderInfo) }),
  Rpc.make("WatchSwarms", { success: Schema.Array(Swarm), stream: true }),
  Rpc.make("WatchSwarmMessages", {
    payload: { id: Schema.String },
    success: Schema.Array(SwarmMessage),
    error: ThreadError,
    stream: true,
  }),
  Rpc.make("ReviseSwarmPlan", {
    payload: { id: Schema.String, ...PlanEdit.fields },
    success: Schema.Struct({ planVersion: Schema.Int }),
    error: ThreadError,
  }),
  Rpc.make("SendSwarmMessage", {
    payload: SendSwarmMessage,
    success: SwarmMessage,
    error: ThreadError,
  }),
  Rpc.make("AddSwarmMember", { payload: AddSwarmMember, success: Swarm, error: ThreadError }),
  Rpc.make("RemoveSwarmMember", {
    payload: { id: Schema.String, threadId: Schema.String },
    success: Swarm,
    error: ThreadError,
  }),
  Rpc.make("ReviewSwarmRecruit", {
    payload: { id: Schema.String, threadId: Schema.String, approve: Schema.Boolean },
    success: Swarm,
    error: ThreadError,
  }),
  Rpc.make("StartSwarm", { payload: NewSwarm, success: Swarm, error: ThreadError }),
  Rpc.make("RetrySwarm", { payload: { id: Schema.String }, success: Swarm, error: ThreadError }),
  Rpc.make("SetSwarmOn", {
    payload: { id: Schema.String, on: Schema.Boolean },
    success: Swarm,
    error: ThreadError,
  }),
  Rpc.make("RemoveSwarm", {
    payload: { id: Schema.String, discardUncommitted: Schema.Boolean },
    error: ThreadError,
  }),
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
  Rpc.make("SendMessage", {
    payload: SendThreadMessage,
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
    error: Schema.Union([ThreadNotFound, ThreadBusy, ThreadError]),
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
    payload: { threadId: Schema.String, ...ModelChoice.fields },
    success: Thread,
    error: Schema.Union([ThreadNotFound, ThreadError]),
  }),
  Rpc.make("ChangePermissionMode", {
    payload: { threadId: Schema.String, permissionMode: PermissionMode },
    success: Thread,
    error: Schema.Union([ThreadNotFound, ThreadError]),
  }),
  Rpc.make("ChangeLead", {
    payload: { threadId: Schema.String, lead: Lead },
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
  Rpc.make("AnswerRequest", {
    payload: { threadId: Schema.String, requestId: Schema.String, answer: RequestAnswer },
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
    payload: MessageInputWithContext,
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
    error: Schema.Union([ThreadBusy, ThreadError]),
  }),
  Rpc.make("StopGlobalTurn", { error: ThreadError }),
  Rpc.make("AnswerGlobalRequest", {
    payload: { requestId: Schema.String, answer: RequestAnswer },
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
