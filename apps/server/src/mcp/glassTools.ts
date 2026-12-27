import {
  type ActivityLogError,
  type Issue,
  readyAt,
  sameReference,
  ACTIVITY_PAGE_SIZE,
  LoggedActivity,
  Thread,
  AgentHarness,
  ThreadError,
  AgentModels,
  type AgentReviewFailure,
  AgentReviewState,
  Branches,
  type ThreadNotFound,
  type ConnectionError,
  FollowedRepository,
  type InvalidLocalCheckout,
  type NoteChanged,
  type NoteRefused,
  LocalCheckout,
  isLocalFolder,
  repositoryKey,
  ThreadRepository,
  MessageText,
  type PullRequestAccessDenied,
  type PullRequestNotFound,
  type QueueError,
  type RequestNotWaiting,
  type RequestWaiting,
  SandboxProviderInfo,
  type SettingsError,
  type StaleRevision,
  SteerDelivery,
  type ToDoError,
  PullRequestListings,
  PullRequestRef,
  QueuedPullRequest,
  Revision,
  ToDo,
  type Turn,
  backgroundReplyText,
  TurnEnding,
  ThreadPlace,
  localPlace,
} from "@glass/contracts"
import {
  Context,
  DateTime,
  Duration,
  Effect,
  FileSystem,
  Match,
  Option,
  Predicate,
  Schema,
  Stream,
} from "effect"
import { Tool, Toolkit } from "effect/ai"
import { ActivityLog } from "../ActivityLog"
import { AgentReviews } from "../AgentReviews"
import { PullRequestMaterial, pullRequestMaterial } from "../agentReviewPrompt"
import type { FileMaterial } from "../tourPrompt"
import { readImageFiles } from "../imageFiles"
import { Issues } from "../Issues"
import { NeedsYou } from "../NeedsYou"
import { ThreadPullRequests } from "../ThreadPullRequests"
import { issueKey } from "../stalledIssues"
import { Threads } from "../Threads"
import type { DocError } from "../GlassDocs"
import { GitHubClient } from "../github/GitHubClient"
import { BackgroundGitHubRequest } from "../github/GitHubRequestPolicy"
import { FollowedRepositories } from "../FollowedRepositories"
import { LocalCheckouts } from "../LocalCheckouts"

import { forEveryoneButThreads, forLeads, forThreadsAndTheGlobalChat } from "./toolAudience"
import { callingThreadId, McpCaller, type McpCallerIdentity } from "./McpCredentials"

import { Sandboxes } from "../Sandboxes"
import { type Starter, StartedItem, StartedWork } from "../StartedWork"
import { PullRequestLists } from "../PullRequestLists"
import { Queue } from "../Queue"
import type { ReportRefused } from "../Reports"
import type { HighlightRefused } from "../Highlights"
import { ToDos } from "../ToDos"

export class GlassToolFailure extends Schema.TaggedError<GlassToolFailure>()("GlassToolFailure", {
  message: Schema.String,
}) {}

const toldOfThreads =
  "When you are the Global chat or a Thread, Glass sends you an update when it finishes, fails, or waits on the user (a Lead hears only of its Questions, not its Permission requests), so end your Turn rather than reading its transcript to wait; otherwise read_thread_transcript shows its progress. When the Thread is a Lead, Glass tells you only until it replies: after its next finish or failure, you hear nothing more unless you message it again."

const MAX_TURNS = 20

const MAX_TEXT_CHARS = 4_000

const MAX_DIFF_CHARS = 60_000

export const readOnly = Context.make(Tool.Readonly, true).pipe(
  Context.add(Tool.Destructive, false),
  Context.add(Tool.OpenWorld, false),
)

export const readsNotForThreads = readOnly.pipe(Context.merge(forEveryoneButThreads))

const ListPullRequests = Tool.make("list_pull_requests", {
  description:
    "Lists the user's PR lists in Glass: PRs that need their review, their own PRs, and PRs they are reviewing, grouped by followed repository.",
  success: PullRequestListings,
  failure: GlassToolFailure,
}).annotateMerge(readsNotForThreads)

const ListQueue = Tool.make("list_queue", {
  description:
    "Lists the PRs in the user's Queue: the PRs they lined up to review next, in order, each with the Revision Glass last saw.",
  success: Schema.Struct({ queue: Schema.Array(QueuedPullRequest) }),
  failure: GlassToolFailure,
}).annotateMerge(readsNotForThreads)

const ListToDos = Tool.make("list_to_dos", {
  description:
    "Lists the user's To-dos in Glass, done or not, with their notes. An image is an id and a media type; its file stays on this device.",
  success: Schema.Struct({ toDos: Schema.Array(ToDo) }),
  failure: GlassToolFailure,
}).annotateMerge(readsNotForThreads)

const ListRecentActivity = Tool.make("list_recent_activity", {
  description:
    "Lists the user's most recent Activity in Glass, newest first: PRs they opened, reviewed, and commented on, and other work they did.",
  parameters: Schema.Struct({
    limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: ACTIVITY_PAGE_SIZE })).annotate(
      {
        description: `How many Activities to list, at most ${ACTIVITY_PAGE_SIZE}.`,
      },
    ),
  }),
  success: Schema.Struct({ activities: Schema.Array(LoggedActivity), hasMore: Schema.Boolean }),
  failure: GlassToolFailure,
}).annotateMerge(readsNotForThreads)

const DONE_ISSUES_LISTED_FOR = Duration.days(7)

const LeadIssue = Schema.Struct({
  number: Schema.Int,
  title: Schema.String,
  standing: Schema.Literals(["InProgress", "NeedsYou", "Done"]),
  needsYou: Schema.optionalKey(Schema.String).annotate({
    description: "When it needs the user: what they must decide or answer, in the Lead's words.",
  }),
  choices: Schema.optionalKey(Schema.Array(Schema.String)).annotate({
    description: "The replies the Lead offered the user for that decision.",
  }),
  plan: Schema.optionalKey(
    Schema.Struct({ answer: Schema.String, options: Schema.Array(Schema.String) }),
  ).annotate({
    description:
      "The plan waiting for the user's choice: the one the Lead recommends, and the options' labels.",
  }),
  readyPullRequest: Schema.optionalKey(PullRequestRef).annotate({
    description:
      "The open PR the Lead checked and named ready for the user, at the head commit it has now. Left out once a new commit lands or the PR ends. Its checks may still be running: read_pull_request says.",
  }),
  stalled: Schema.Boolean.annotate({
    description:
      "Whether the Issue is in progress but nothing works on it: no Thread or Lead Turn runs, no PR is open, and no news is on its way to the Lead.",
  }),
  pullRequests: Schema.Array(PullRequestRef),
  changedAt: Schema.DateTimeUtcFromString,
})

const ListedThread = Schema.Struct({
  thread: Thread,
  waiting: Schema.Boolean.annotate({
    description:
      "Whether the Thread's agent is waiting for the user to answer a Question or Permission request.",
  }),
  issues: Schema.optionalKey(Schema.Array(LeadIssue)).annotate({
    description: `For a Lead: its Issues, oldest first, leaving out those Done more than ${Duration.toDays(DONE_ISSUES_LISTED_FOR)} days ago. A Thread's issue names the Issue of the Lead that started it.`,
  }),
})

const leadIssueOf = (
  issue: Issue,
  stalled: boolean,
  openHead: (pullRequest: PullRequestRef) => string | null | undefined,
): typeof LeadIssue.Type => {
  const { number, title, standing, pullRequests, changedAt } = issue
  const fields = { number, title, standing: standing._tag, stalled, pullRequests, changedAt }

  return Match.valueTags(standing, {
    InProgress: ({ ready }) =>
      ready !== undefined && readyAt(standing, ready.pullRequest, openHead(ready.pullRequest))
        ? { ...fields, readyPullRequest: ready.pullRequest }
        : fields,
    NeedsYou: ({ what, choices, plan }) => ({
      ...fields,
      needsYou: what,
      ...(choices !== undefined && { choices }),
      ...(plan !== undefined && {
        plan: { answer: plan.answer, options: plan.options.map(({ label }) => label) },
      }),
    }),
    Done: () => fields,
  })
}

const ListThreads = Tool.make("list_threads", {
  description:
    "Lists the user's Threads, each with its repository, base branch, harness, and whether it waits for the user's answer. Each Lead comes with its Issues and where each stands, so one call answers where all the user's Leads stand; read a Lead's transcript for more on one.",
  success: Schema.Struct({ threads: Schema.Array(ListedThread) }),
  failure: GlassToolFailure,
}).annotateMerge(readOnly)

const ListStartedWork = Tool.make("list_started_work", {
  description:
    "Lists the Threads and Agent reviews you started, or Threads you messaged except the one that started you, oldest first: each with its state now and the user's message that asked for it, and each Thread with its PRs. Answer how the work you started is going from this, not from the chat. Threads and reviews the user started themselves, and deleted Threads, aren't listed.",
  success: Schema.Struct({ items: Schema.Array(StartedItem) }),
  failure: GlassToolFailure,
}).annotateMerge(readOnly.pipe(Context.merge(forThreadsAndTheGlobalChat)))

const TurnSummary = Schema.Struct({
  message: Schema.String,
  sentAt: Schema.DateTimeUtcFromString,
  ending: Schema.NullOr(TurnEnding).annotate({
    description: "How the Turn ended, or null while it runs.",
  }),
  activity: Schema.Array(Schema.String).annotate({
    description: "What its agent wrote and did in the Turn, in order, with long text cut short.",
  }),
})

const ReadThreadTranscript = Tool.make("read_thread_transcript", {
  description:
    "Reads a Thread's most recent Turns: each message the user sent, what its agent wrote and which tools it used, and how the Turn ended. Includes Queued messages not yet delivered.",
  parameters: Schema.Struct({
    threadId: Schema.String.annotate({
      description: "The Thread's id, from list_threads.",
    }),
    turns: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MAX_TURNS })).annotate({
      description: `How many of the latest Turns to read, at most ${MAX_TURNS}.`,
    }),
  }),
  success: Schema.Struct({
    turns: Schema.Array(TurnSummary),
    earlierTurns: Schema.Int,
    queued: Schema.Array(Schema.String),
  }),
  failure: GlassToolFailure,
}).annotateMerge(readOnly)

const ReadPullRequest = Tool.make("read_pull_request", {
  description:
    "Reads a PR's title, description, changed files with their diffs, and published comments at one Revision. Pass the Revision the user means, such as the one in a message's glass_context; leave it out to read the PR as it is now.",
  parameters: Schema.Struct({
    pullRequest: PullRequestRef,
    revision: Schema.optional(Revision),
  }),
  success: Schema.Struct({
    revision: Revision,
    ...PullRequestMaterial.fields,
    diffsLeftOut: Schema.Array(Schema.String).annotate({
      description: "Files whose diff was left out to keep the material readable.",
    }),
  }),
  failure: GlassToolFailure,
}).annotateMerge(readOnly)

const ListThreadPlaces = Tool.make("list_thread_places", {
  description:
    "Lists where the user can start a Thread. A Thread on this device works in a copy of a Local checkout, so its repository must be one of localCheckouts, named by owner and repo, or by path when it isn't on GitHub. A LocalFolder is a plain folder without git: a Thread there works directly in the user's files, with no branch, Changes or PR. A Thread in a Sandbox works in any followed repository, in a Sandbox from one of sandboxProviders. Each place runs only the Agent harnesses listed with it.",
  success: Schema.Struct({
    local: Schema.Struct({
      harnesses: Schema.Array(AgentHarness),
      localCheckouts: Schema.Array(
        Schema.Struct({
          repository: LocalCheckout.fields.repository,
          path: LocalCheckout.fields.path,
        }),
      ),
    }),
    sandboxProviders: Schema.Array(SandboxProviderInfo),
    followedRepositories: Schema.Array(FollowedRepository),
  }),
  failure: GlassToolFailure,
}).annotateMerge(readOnly)

const ListThreadOptions = Tool.make("list_thread_options", {
  description:
    "Lists the base branches and models a Thread can start with, for a repository, place, and Agent harness from list_thread_places.",
  parameters: Schema.Struct({
    place: ThreadPlace,
    repository: ThreadRepository,
    harness: AgentHarness,
  }),
  success: Schema.Struct({
    ...Branches.fields,
    models: AgentModels,
  }),
  failure: GlassToolFailure,
}).annotateMerge(readOnly)

export const acting = Context.make(Tool.Readonly, false).pipe(
  Context.add(Tool.Destructive, false),
  Context.add(Tool.Idempotent, false),
  Context.add(Tool.OpenWorld, false),
)

const ImagePaths = Schema.optional(
  Schema.Array(Schema.String).check(Schema.isMaxLength(4)).annotate({
    description:
      "Absolute paths of up to four PNG, JPEG, GIF or WebP files on this device, 8 MiB in all, attached to the message so the Thread's agent sees them, even in a Sandbox. Attach an image rather than writing its path in the message. Only for a Thread on this device whose Permission mode is auto or bypass. If one can't be attached, nothing is sent.",
  }),
)

const CreateThread = Tool.make("create_thread", {
  description: `Creates a Thread: a named piece of work with a coding agent, on a branch of its own, made from a base branch of a repository, or directly in a plain folder. It starts its first Turn with the message, and appears in the user's Threads. To have it look after its PR, such as keeping it green, say so in the message: its agent subscribes its own Thread. This returns once Glass created the Thread, not when it finishes its Turn. ${toldOfThreads} A Thread that creates one gives it its own Permission mode, or where that harness doesn't offer it, the nearest one that asks the user more. It can't create one that asks the user less than it does, such as one in a Sandbox, unless it never asks either. The exception is a Lead on auto: its pi Threads never ask. A Thread in a Sandbox can only create Threads in a Sandbox. Choose the place, harness, base branch, and model from list_thread_places and list_thread_options, never from guesses. If this call fails without saying why, or is cut off, call list_threads before trying again rather than creating a second Thread.`,
  parameters: Schema.Struct({
    repository: ThreadRepository,
    baseBranch: Schema.NullOr(Schema.String).annotate({
      description: "The branch the Thread's branch starts from, or null for a LocalFolder.",
    }),
    place: ThreadPlace.annotate({
      description:
        "Where the Thread's agent works: on this device, or in a Sandbox from a provider.",
    }),
    harness: AgentHarness.annotate({
      description: "The Agent harness that runs the Thread.",
    }),
    model: Schema.NullOr(Schema.String).annotate({
      description: "A model id from list_thread_options, or null for the harness's default.",
    }),
    effort: Schema.NullOr(Schema.String).annotate({
      description: "One of the model's Efforts, or null for its default.",
    }),
    message: MessageText.annotate({ description: "The Thread's first message: its task." }),
    images: ImagePaths,
    issue: Schema.optional(
      Schema.Int.annotate({
        description:
          "For a Lead: the number of the Issue the Thread works on, which a Lead names for every Thread it creates. Leave it out otherwise.",
      }),
    ),
  }),
  success: Schema.Struct({ thread: Thread }),
  failure: GlassToolFailure,
}).annotateMerge(acting)

const SendThreadMessage = Tool.make("send_thread_message", {
  description: `Sends a message to one of the user's Threads, as the user would from the Thread. An idle Thread starts a Turn with it; a busy Thread keeps it as a Queued message and starts on it after its running Turn, unless a Lead steers. This returns once Glass accepted the message, not when its agent answers. ${toldOfThreads} The exception is the Thread that started you: Glass sends you no update about it, and its answer, if you need one, comes as a message. A Thread can't message itself, or one that asks the user less than it does, unless it is a Lead on auto and the other runs pi, and one in a Sandbox can only message Threads in a Sandbox. If this call fails without saying why, or is cut off, read the Thread's transcript before sending again rather than sending it twice.`,
  parameters: Schema.Struct({
    threadId: Schema.String.annotate({
      description: "The Thread's id, from list_threads.",
    }),
    message: MessageText,
    images: ImagePaths,
    steer: Schema.optional(
      Schema.Boolean.annotate({
        description:
          "For a Lead, on a Thread it started: true puts the message into the running Turn, for the agent to take in before it finishes, instead of behind it. Leave it out otherwise.",
      }),
    ),
  }),
  success: Schema.Struct({
    delivery: SteerDelivery.annotate({
      description:
        "steered: it went into the running Turn. started: the Thread started a Turn with it. queued: it waits behind the running Turn.",
    }),
  }),
  failure: GlassToolFailure,
}).annotateMerge(acting)

const StopThread = Tool.make("stop_thread", {
  description:
    "For a Lead: stops the running Turn of a Thread you started, as the user would from the Thread. The Thread, its branch and the work so far stay, its background tasks keep running, and you can send it new work. This returns once the Turn ended; Glass sends you no Update for a stopped Turn. It also cancels the messages you sent the Thread that its agent hasn't taken in, so send again what still holds. Messages from the user or other agents stay queued and run after the next Turn. On an idle Thread there is no Turn to stop.",
  parameters: Schema.Struct({
    threadId: Schema.String.annotate({ description: "The id of the Thread to stop." }),
  }),
  success: Schema.Struct({
    stopped: Schema.Boolean.annotate({
      description:
        "Whether a Turn was running when you called; false means the Thread was already idle.",
    }),
    canceled: Schema.Int.annotate({
      description: "How many of your messages it canceled before the agent took them in.",
    }),
    stillQueued: Schema.Int.annotate({
      description: "How many Queued messages from the user or other agents remain.",
    }),
  }),
  failure: GlassToolFailure,
}).annotateMerge(acting.pipe(Context.merge(forLeads)))

const ReadAgentReview = Tool.make("read_agent_review", {
  description:
    "Reads a PR's Agent review: the latest one written, with the Revision it reviewed, and whether one is being written now or failed.",
  parameters: Schema.Struct({ pullRequest: PullRequestRef }),
  success: AgentReviewState,
  failure: GlassToolFailure,
}).annotateMerge(readsNotForThreads)

const StartAgentReview = Tool.make("start_agent_review", {
  description:
    "Starts an Agent review of a PR at a Revision, as the user would from the PR. It appears beside the PR's diff once written. This returns once the review started, not when it is written, which takes minutes: read_agent_review shows its progress and result, or why it failed, such as the PR having changed since that Revision. Starting one replaces any review being written for the PR, so read_agent_review first and ask the user before replacing one.",
  parameters: Schema.Struct({
    pullRequest: PullRequestRef,
    revision: Revision.annotate({
      description: "The Revision to review, such as the one in a message's glass_context.",
    }),
  }),
  success: AgentReviewState,
  failure: GlassToolFailure,
}).annotateMerge(acting.pipe(Context.merge(forEveryoneButThreads)))

export const GlassTools = Toolkit.make(
  ListPullRequests,
  ListQueue,
  ListToDos,
  ListRecentActivity,
  ListThreads,

  ListStartedWork,
  ReadThreadTranscript,
  ReadPullRequest,
  ReadAgentReview,
  StartAgentReview,
  ListThreadPlaces,
  ListThreadOptions,
  CreateThread,
  SendThreadMessage,
  StopThread,
)

const startIn = (repository: ThreadRepository, baseBranch: string | null) => {
  if (isLocalFolder(repository)) return Effect.succeed(repository)

  return baseBranch === null
    ? Effect.fail(
        new ThreadError({
          message: `Choose a base branch of ${repositoryKey(repository)} from list_thread_options.`,
        }),
      )
    : Effect.succeed({ repository, baseBranch })
}

type ServiceFailure =
  | ActivityLogError
  | ThreadError
  | AgentReviewFailure
  | ThreadNotFound
  | ConnectionError
  | DocError
  | InvalidLocalCheckout
  | NoteChanged
  | NoteRefused
  | ReportRefused
  | HighlightRefused
  | PullRequestAccessDenied
  | PullRequestNotFound
  | QueueError
  | RequestWaiting
  | RequestNotWaiting
  | SettingsError
  | StaleRevision
  | ToDoError

export const callingThread = (notAThread: GlassToolFailure) =>
  callingThreadId.pipe(
    Effect.flatMap(Option.match({ onNone: () => Effect.fail(notAThread), onSome: Effect.succeed })),
  )

export const callingLead = (threads: Threads["Service"], notALead: GlassToolFailure) =>
  callingThread(notALead).pipe(
    Effect.flatMap((threadId) => threads.findLead(threadId).pipe(Effect.mapError(() => notALead))),
  )

export const explained = (error: ServiceFailure) =>
  new GlassToolFailure({
    message: Match.value(error).pipe(
      Match.tagsExhaustive({
        StaleRevision: () =>
          "The PR has changed since that Revision. Read it as it is now, and tell the user what changed.",
        PullRequestNotFound: () =>
          "GitHub has no such PR, or the user's GitHub login can't see it.",
        NoCredentials: () => "Glass isn't signed in to GitHub.",
        TokenRejected: () => "GitHub rejected Glass's GitHub login.",
        ThreadNotFound: () =>
          "There's no Thread with that id. list_threads names the Threads there are.",
        InvalidLocalCheckout: ({ message }) =>
          `${message} The user links one from New Thread in Threads; a Thread in a Sandbox needs none.`,
        PullRequestAccessDenied: ({ message }) => message,
        GitHubUnavailable: ({ message }) => message,
        ActivityLogError: ({ message }) => message,
        ThreadError: ({ message }) => message,
        AgentReviewFailure: ({ message }) => message,
        RequestWaiting: () =>
          "The Thread's agent is waiting for the user to answer its Question or Permission request, so it took no message. The user answers it in the Thread; the Lead that started the Thread can answer a Question too.",
        RequestNotWaiting: () =>
          "That Question is no longer waiting: the user may have answered it first, or its Turn ended. Read the Thread's transcript to see what happened.",
        QueueError: ({ message }) => message,
        SettingsError: ({ message }) => message,
        ToDoError: ({ message }) => message,
        DocError: ({ message }) => message,
        NoteRefused: ({ message }) => message,
        ReportRefused: ({ message }) => message,
        HighlightRefused: ({ message }) => message,
        NoteChanged: ({ name }) =>
          `"${name}" isn't at the version you wrote from: it changed since you read it. Read it again, then write your change into its text with the version it has now.`,
      }),
    ),
  })

const cannotSteer = new GlassToolFailure({
  message:
    "Only a Lead steers the Threads it started, and you aren't one. Send the message without steer.",
})

const cannotStop = new GlassToolFailure({
  message: "Only a Lead stops the Threads it started, and you aren't one. Ask the user to stop it.",
})

const withoutLongMiddle = (text: string) =>
  text.length > MAX_TEXT_CHARS
    ? `${text.slice(0, MAX_TEXT_CHARS / 2)}… (cut short) …${text.slice(-MAX_TEXT_CHARS / 2)}`
    : text

const activityOf = (turn: Turn) =>
  turn.parts.map((part) =>
    Match.value(part).pipe(
      Match.tagsExhaustive({
        Text: ({ text }) => withoutLongMiddle(text),
        Thinking: () => "(thought)",
        ToolCall: ({ name, inputSummary, status }) =>
          `Tool ${name} ${status}${inputSummary === "" ? "" : `: ${inputSummary}`}`,
        Steer: ({ message, context }) =>
          `${Predicate.isTagged(context, "AgentMessage") ? `Agent ${context.sender}` : "User"} steered: ${withoutLongMiddle(message)}`,
        PermissionRequest: ({ toolName, inputSummary, status }) =>
          `Permission request for ${toolName} (${inputSummary}): ${status}`,
        Question: ({ questions, status, answeredBy }) =>
          `Question (${status}${answeredBy === undefined ? "" : ` by the Lead ${answeredBy}`}): ${questions.map(({ question }) => question).join(" / ")}`,
        BackgroundReply: backgroundReplyText,
      }),
    ),
  )

const dropLargestDiffsToFit = (files: ReadonlyArray<FileMaterial>) => {
  const leftOut = new Set<FileMaterial>()
  let total = files.reduce((sum, file) => sum + (file.diff?.length ?? 0), 0)

  for (const file of files.toSorted((a, b) => (b.diff?.length ?? 0) - (a.diff?.length ?? 0))) {
    if (total <= MAX_DIFF_CHARS) break
    leftOut.add(file)
    total -= file.diff?.length ?? 0
  }

  return {
    files: files.map((file) => (leftOut.has(file) ? { ...file, diff: null } : file)),
    diffsLeftOut: files.flatMap((file) => (leftOut.has(file) ? [file.path] : [])),
  }
}

export const first = <A, E, R>(stream: Stream.Stream<A, E, R>) =>
  stream.pipe(Stream.runHead, Effect.map(Option.getOrThrow))

const starterOf = (caller: McpCallerIdentity): Option.Option<Starter> =>
  Match.value(caller).pipe(
    Match.tagsExhaustive({
      GlobalChat: ({ globalChatId, sessionId }) =>
        Option.some({ startedBy: globalChatId, sessionId }),
      Thread: ({ threadId }) => Option.some({ startedBy: threadId, sessionId: threadId }),
      OutsideAgent: () => Option.none(),
    }),
  )

const recordedFor = <A, E, R, E2>(
  work: Effect.Effect<A, E, R>,
  record: (starter: Starter, since: DateTime.Utc, done: A) => Effect.Effect<void, E2>,
) =>
  Effect.gen(function* () {
    const since = yield* DateTime.now
    const done = yield* work
    const starter = starterOf(yield* McpCaller.current)

    if (Option.isSome(starter)) yield* record(starter.value, since, done).pipe(Effect.ignore)

    return done
  }).pipe(Effect.uninterruptible)

export const GlassToolHandlers = GlassTools.toLayer(
  Effect.gen(function* () {
    const lists = yield* PullRequestLists
    const queue = yield* Queue
    const toDos = yield* ToDos
    const activityLog = yield* ActivityLog
    const github = yield* GitHubClient
    const threads = yield* Threads
    const followed = yield* FollowedRepositories
    const checkouts = yield* LocalCheckouts
    const sandboxes = yield* Sandboxes
    const agentReviews = yield* AgentReviews

    const startedWork = yield* StartedWork
    const issues = yield* Issues
    const needsYou = yield* NeedsYou
    const pullRequestsOfThreads = yield* ThreadPullRequests

    const fs = yield* FileSystem.FileSystem

    const attached = Effect.fnUntraced(function* (paths: ReadonlyArray<string> = []) {
      if (paths.length === 0) return []

      const sender = yield* callingThreadId

      if (Option.isNone(sender))
        return yield* new ThreadError({
          message: "Only a Thread can attach images. Send the message without images.",
        })

      yield* threads.refuseImageFiles(sender.value)

      return yield* readImageFiles(paths).pipe(Effect.provideService(FileSystem.FileSystem, fs))
    })

    const offeredModel = Effect.fnUntraced(function* ({
      harness,
      place,
      model,
      effort,
    }: Pick<Tool.Parameters<typeof CreateThread>, "harness" | "place" | "model" | "effort">) {
      if (model === null && effort === null) return null

      const { defaultModel, models } = yield* threads.models(harness, place)
      const asDefault = model === null || model === defaultModel?.id
      const chosen = asDefault ? defaultModel : models.find(({ id }) => id === model)

      if (!asDefault && chosen === undefined)
        yield* new ThreadError({
          message: `That place has no model "${model}". list_thread_options lists the models a place offers.`,
        })

      if (effort !== null && !(chosen?.efforts.includes(effort) ?? false))
        yield* new ThreadError({
          message: `That model has no Effort "${effort}". list_thread_options lists each model's Efforts.`,
        })

      return asDefault ? null : model
    })

    return GlassTools.of({
      list_pull_requests: () =>
        lists
          .list()
          .pipe(Effect.provideService(BackgroundGitHubRequest, true), Effect.mapError(explained)),
      list_queue: () =>
        queue.saved().pipe(
          Effect.map((queued) => ({ queue: queued })),
          Effect.mapError(explained),
        ),
      list_to_dos: () =>
        toDos.list().pipe(
          Effect.map((listed) => ({ toDos: listed })),
          Effect.mapError(explained),
        ),
      list_recent_activity: ({ limit }) =>
        github.knownViewer.pipe(
          Effect.flatMap(({ login }) => activityLog.list(login, limit)),
          Effect.map(({ activities, nextBeforeId }) => ({
            activities,
            hasMore: nextBeforeId !== null,
          })),
          Effect.mapError(explained),
        ),
      list_threads: () =>
        Effect.gen(function* () {
          const listed = yield* first(threads.watch())
          const waiting = yield* first(threads.watchWaiting())
          const filed = yield* first(issues.watch())
          const needs = yield* first(needsYou.watch())
          const threadPullRequests = yield* first(pullRequestsOfThreads.watch())
          const doneSince = DateTime.subtractDuration(yield* DateTime.now, DONE_ISSUES_LISTED_FOR)

          const stalled = new Set(
            needs.flatMap((item) =>
              Predicate.isTagged(item, "Issue") && Predicate.isTagged(item.reason, "Stalled")
                ? [issueKey({ leadId: item.lead.id, number: item.number })]
                : [],
            ),
          )

          const openHead = (pullRequest: PullRequestRef) => {
            const found = threadPullRequests.find(({ ref }) => sameReference(ref, pullRequest))

            return found && Predicate.isTagged(found.state, "Open") ? found.state.head : undefined
          }

          const issuesOf = (leadId: string) =>
            filed
              .filter(
                (issue) =>
                  issue.leadId === leadId &&
                  !(
                    Predicate.isTagged(issue.standing, "Done") &&
                    DateTime.isLessThan(issue.changedAt, doneSince)
                  ),
              )
              .toSorted((a, b) => a.number - b.number)
              .map((issue) => leadIssueOf(issue, stalled.has(issueKey(issue)), openHead))

          return {
            threads: listed
              .filter(({ forReview }) => !forReview)
              .map((thread) => ({
                thread,
                waiting: waiting.some((found) => found.thread.id === thread.id),
                ...(thread.lead !== null && { issues: issuesOf(thread.id) }),
              })),
          }
        }).pipe(Effect.mapError(explained)),
      list_started_work: () =>
        Effect.gen(function* () {
          const starter = starterOf(yield* McpCaller.current)

          if (Option.isNone(starter)) return { items: [] }

          const items = yield* startedWork
            .list(starter.value.startedBy)
            .pipe(Effect.mapError(explained))

          return {
            items: items.map((item) => ({
              ...item,
              askedWith: item.askedWith === null ? null : withoutLongMiddle(item.askedWith),
            })),
          }
        }),
      read_thread_transcript: ({ threadId, turns }) =>
        threads.readTranscript(threadId, turns).pipe(
          Effect.map((transcript) => ({
            turns: transcript.turns.map((turn) => ({
              message: withoutLongMiddle(turn.message),
              sentAt: turn.sentAt,
              ending: turn.ended?.ending ?? null,
              activity: activityOf(turn),
            })),
            earlierTurns: transcript.earlierTurns,
            queued: transcript.queued.map(({ message }) => withoutLongMiddle(message)),
          })),
          Effect.mapError(explained),
        ),
      read_pull_request: ({ pullRequest, revision }) =>
        Effect.gen(function* () {
          const input = yield* github.reviewInput(pullRequest, revision)
          const material = pullRequestMaterial(input)

          return { revision: input.revision, ...material, ...dropLargestDiffsToFit(material.files) }
        }).pipe(Effect.mapError(explained)),
      read_agent_review: ({ pullRequest }) =>
        first(agentReviews.watch(pullRequest)).pipe(Effect.mapError(explained)),
      start_agent_review: ({ pullRequest, revision }) =>
        recordedFor(agentReviews.start(pullRequest, revision), (starter, since) =>
          startedWork.startedAgentReview(starter, pullRequest, since),
        ).pipe(Effect.andThen(first(agentReviews.watch(pullRequest))), Effect.mapError(explained)),
      list_thread_places: () =>
        Effect.gen(function* () {
          return {
            local: {
              harnesses: yield* Effect.filter(
                AgentHarness.literals,
                (harness) => Effect.isSuccess(threads.models(harness, localPlace)),
                { concurrency: "unbounded" },
              ),
              localCheckouts: yield* checkouts.list(),
            },
            sandboxProviders: sandboxes.providers,
            followedRepositories: yield* followed.list(),
          }
        }).pipe(Effect.mapError(explained)),
      list_thread_options: ({ place, repository, harness }) =>
        Effect.all(
          {
            defaultBranch: threads.newThreadDefaultBranch(place, repository),
            branches: threads.newThreadBranches(place, repository),
            models: threads.models(harness, place),
          },
          { concurrency: "unbounded" },
        ).pipe(Effect.mapError(explained)),
      create_thread: ({ issue, repository, baseBranch, images, ...input }) =>
        Effect.gen(function* () {
          const checkout = yield* startIn(repository, baseBranch)
          const model = yield* offeredModel(input)

          const created = {
            ...input,
            checkout,
            model,
            localSkills: false,
            images: yield* attached(images),
          }

          const parent = yield* callingThreadId

          if (Option.isNone(parent)) yield* issues.forNewThread(null, issue ?? null)

          const thread = yield* recordedFor(
            Option.isSome(parent)
              ? threads.createFrom(parent.value, created, issue ?? null)
              : threads.create({ ...created, permissionMode: null }),
            (starter, since, { id }) => startedWork.linkThread(starter, id, since),
          )

          return { thread }
        }).pipe(Effect.mapError(explained)),
      send_thread_message: ({ threadId, message, images, steer }) =>
        Effect.gen(function* () {
          const caller = yield* McpCaller.current

          const input = {
            message,
            images: yield* attached(images).pipe(Effect.mapError(explained)),
          }

          const sending =
            steer === true
              ? threads.steerFrom(yield* callingLead(threads, cannotSteer), threadId, input)
              : threads.sendFrom(
                  Match.valueTags(caller, {
                    Thread: (sender) => ({ threadId: sender.threadId }),
                    GlobalChat: () => ({ name: "Global chat" }),
                    OutsideAgent: ({ name }) => ({ name }),
                  }),
                  threadId,
                  input,
                )

          const delivery = yield* recordedFor(sending, (starter, since) =>
            startedWork.linkThread(starter, threadId, since),
          ).pipe(Effect.mapError(explained))

          return { delivery }
        }),
      stop_thread: ({ threadId }) =>
        callingLead(threads, cannotStop).pipe(
          Effect.flatMap((lead) =>
            threads.stopFrom(lead, threadId).pipe(Effect.mapError(explained)),
          ),
        ),
    })
  }),
)
