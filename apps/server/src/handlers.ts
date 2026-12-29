import {
  GlassRpcs,
  listChanges,
  ListedStanding,
  ThreadPullRequest,
  Issue,
  ToDo,
  threadChanges,
} from "@glass/contracts"
import { Clock, Effect, Option, Predicate, Stream, Tracer } from "effect"
import type { Rpc } from "effect/rpc"
import { ActivityLog } from "./ActivityLog"
import { CliAccess } from "./access"
import { AgentReviews } from "./AgentReviews"
import { Asks } from "./Asks"
import { threadPullRequestKey, ThreadPullRequests } from "./ThreadPullRequests"
import { Reports } from "./Reports"
import { HarnessUpgrades } from "./HarnessUpgrades"
import { Highlights } from "./Highlights"
import { Threads } from "./Threads"
import { Issues } from "./Issues"
import { GitHubClient } from "./github/GitHubClient"
import type { MergedPullRequest } from "./github/merging"
import { GitHubSource } from "./GitHubSource"
import { GlobalChat } from "./GlobalChat"
import { BackgroundGitHubRequest } from "./github/GitHubRequestPolicy"
import { FollowedRepositories } from "./FollowedRepositories"
import { LeadNotes } from "./LeadNotes"
import { LocalCheckouts } from "./LocalCheckouts"
import { Inbox } from "./Inbox"
import { NeedsYou } from "./NeedsYou"
import { OutsideAgents } from "./OutsideAgents"
import { AgentInputs } from "./AgentInputs"
import { CheckIns } from "./CheckIns"
import { McpCredentials } from "./mcp/McpCredentials"
import { McpOAuth } from "./mcp/McpOAuth"
import { PullRequestLists } from "./PullRequestLists"
import { PullRequestStatuses } from "./pullRequestStatus"
import { PullRequestWorkspaces } from "./PullRequestWorkspaces"
import { Queue } from "./Queue"
import { reportRendererEvents, warn } from "./diagnosticLog"
import { engineSettingsOf, SettingsStore, withEngineSettings } from "./SettingsStore"
import { chooseWorktreesFolder } from "./worktreesFolder"
import { Sandboxes } from "./Sandboxes"
import { SavedPlaces } from "./SavedPlaces"
import { ThreadStandings } from "./ThreadStandings"
import { ScheduleList } from "./ScheduleList"
import { subscribeThreadToPullRequest } from "./subscribeThreadToPullRequest"
import { Subscriptions } from "./Subscriptions"
import { issueKey } from "./stalledIssues"
import { Storage } from "./Storage"
import { ToDos } from "./ToDos"
import { Tours } from "./Tours"
import { tracingDetails } from "./wideEvents"

const standingChanges = listChanges(ListedStanding, ({ threadId }) => threadId)

const issueChanges = listChanges(Issue, issueKey)

const associationChanges = listChanges(ThreadPullRequest, threadPullRequestKey)

const toDoChanges = listChanges(ToDo, ({ id }) => id)

export const tracingValues =
  <P, A, E, R>(watch: (payload: P) => Stream.Stream<A, E, R>) =>
  (payload: P, { rpc }: { readonly rpc: Rpc.Any }) =>
    Stream.unwrap(
      Effect.gen(function* () {
        if (!(yield* tracingDetails)) return watch(payload)
        const parent = yield* Effect.serviceOption(Tracer.ParentSpan)

        if (Option.isSome(parent) && !parent.value.sampled) return watch(payload)

        const estimatedJsonBytes = Option.liftThrowable((value: A) =>
          Buffer.byteLength(JSON.stringify(value)),
        )

        const subscribedAt = yield* Clock.monotonicTimeNanos
        let nth = 0

        return Stream.mapArrayEffect(watch(payload), (values) =>
          Effect.gen(function* () {
            const sinceSubscribeMs = Number((yield* Clock.monotonicTimeNanos) - subscribedAt) / 1e6

            for (const value of values)
              yield* Effect.useSpan("stream.value", (span) => {
                if (span.sampled) {
                  span.attribute("rpc", rpc._tag)
                  span.attribute("nth", nth)
                  span.attribute("since_subscribe_ms", Math.round(sinceSubscribeMs))
                  const size = estimatedJsonBytes(value)

                  if (Option.isSome(size)) span.attribute("estimated_json_bytes", size.value)
                }

                nth++

                return Effect.void
              })

            return values
          }),
        )
      }),
    )

export const GlassRpcHandlers = GlassRpcs.toLayer(
  Effect.gen(function* () {
    const github = yield* GitHubClient
    const status = yield* PullRequestStatuses
    const activityLog = yield* ActivityLog
    const repositories = yield* FollowedRepositories
    const lists = yield* PullRequestLists
    const toDos = yield* ToDos
    const tours = yield* Tours
    const agentReviews = yield* AgentReviews
    const asks = yield* Asks
    const queue = yield* Queue
    const workspaces = yield* PullRequestWorkspaces
    const settings = yield* SettingsStore
    const savedPlaces = yield* SavedPlaces
    const threads = yield* Threads
    const harnessUpgrades = yield* HarnessUpgrades
    const issues = yield* Issues
    const leadNotes = yield* LeadNotes
    const globalChat = yield* GlobalChat
    const sandboxes = yield* Sandboxes
    const checkouts = yield* LocalCheckouts
    const storage = yield* Storage
    const inbox = yield* Inbox
    const needsYou = yield* NeedsYou
    const gitHubSource = yield* GitHubSource
    const threadPullRequests = yield* ThreadPullRequests
    const reports = yield* Reports
    const highlights = yield* Highlights
    const standings = yield* ThreadStandings
    const subscriptions = yield* Subscriptions
    const subscribeToPullRequest = yield* subscribeThreadToPullRequest
    const scheduleList = yield* ScheduleList
    const agentInputs = yield* AgentInputs
    const checkIns = yield* CheckIns
    const outsideAgents = yield* OutsideAgents
    const oauth = yield* McpOAuth
    const mcpCredentials = yield* McpCredentials
    const backend = yield* CliAccess

    // WARNING: Settling before recording lets a running refresh end the Subscription untold.
    const recordMerged = (merged: MergedPullRequest) =>
      gitHubSource.recordMerged(merged).pipe(
        Effect.andThen(threadPullRequests.recordMerged(merged)),
        Effect.catch((error) => warn("Couldn't record a merge", error)),
      )

    return GlassRpcs.of({
      GetBackendId: () => Effect.succeed(backend.id),
      GetSavedPlaces: () => savedPlaces.list(),
      SavePlace: ({ destination }) => savedPlaces.save(destination),
      WriteTour: ({ pullRequest, revision }) => tours.write(pullRequest, revision),
      CancelTour: ({ pullRequest }) => tours.cancel(pullRequest),
      WatchTour: tracingValues(({ pullRequest }) => tours.watch(pullRequest)),
      StartAgentReview: ({ pullRequest, revision }) => agentReviews.start(pullRequest, revision),
      CancelAgentReview: ({ pullRequest }) => agentReviews.cancel(pullRequest),
      Ask: ({ pullRequest, revision, place, question }) =>
        asks.ask(pullRequest, revision, place, question),
      WatchAgentReview: tracingValues(({ pullRequest }) => agentReviews.watch(pullRequest)),
      WatchSettingsChanges: tracingValues(() => settings.changes.pipe(Stream.as(undefined))),
      GetReviewPrompt: () => settings.read().pipe(Effect.map(({ reviewPrompt }) => reviewPrompt)),
      SetReviewPrompt: ({ prompt }) =>
        settings
          .update((current) => ({ ...current, reviewPrompt: prompt }))
          .pipe(Effect.map(({ reviewPrompt }) => reviewPrompt)),
      GetEngineSettings: ({ feature }) =>
        settings.read().pipe(Effect.map((current) => engineSettingsOf(current, feature))),
      SetEngineSettings: ({ feature, engineSettings }) =>
        settings
          .update((current) => withEngineSettings(current, feature, engineSettings))
          .pipe(Effect.map((updated) => engineSettingsOf(updated, feature))),
      GetQueueWork: ({ feature }) => queue.enabled(feature),
      SetQueueWork: ({ feature, enabled }) => queue.setEnabled(feature, enabled),
      GetStorageBreakdown: () => storage.breakdown,
      ListFollowedRepositories: () => repositories.list(),
      FollowRepository: ({ input }) => repositories.follow(input),
      UnfollowRepository: ({ repository }) => repositories.unfollow(repository),
      ListPullRequests: () =>
        lists.list().pipe(Effect.provideService(BackgroundGitHubRequest, true)),
      WatchPullRequests: tracingValues(() => lists.watch()),
      WatchQueue: tracingValues(() => queue.watch()),
      WatchQueueRefresh: tracingValues(() => queue.watchRefresh()),
      RefreshQueue: () => queue.refresh(),
      AddToQueue: ({ references }) => queue.add(references),
      RemoveFromQueue: ({ reference }) => queue.remove(reference),
      RestoreToQueue: ({ queued }) => queue.restore(queued),
      GetConnection: () => github.viewer,
      LoadPullRequest: ({ pullRequest: ref }) => workspaces.open(ref),
      WatchPullRequestStatus: tracingValues(status.watch),
      RefreshPullRequestStatus: ({ pullRequestId }) => status.refresh(pullRequestId),
      GetFileContents: ({ pullRequest, revision, side, path }) =>
        github.fileContents(pullRequest, revision, side, path),
      ListRepositoryFiles: ({ pullRequest, revision }) =>
        github.repositoryFiles(pullRequest, revision.head),
      SetFileViewed: ({ pullRequestId, revision, path, viewed }) =>
        github.setFileViewed(pullRequestId, revision, path, viewed),
      CreateDraft: (draft) => github.createDraft(draft),
      FindDrafts: (draft) => github.findDrafts(draft),
      UpdateDraft: ({ id, body }) => github.updateDraft(id, body),
      DeleteDraft: ({ id }) => github.deleteDraft(id),
      SubmitReview: ({ pullRequestId, revision, decision, summary }) =>
        github
          .submitReview(pullRequestId, revision, decision, summary)
          .pipe(Effect.tap(() => queue.reviewed(pullRequestId))),
      ReplyToReviewThread: ({ reviewThreadId, body }) =>
        github.replyToReviewThread(reviewThreadId, body),
      MergePullRequest: ({ pullRequestId, revision, action }) =>
        github.mergePullRequest(pullRequestId, revision, action).pipe(
          Effect.tap(() => status.merged(pullRequestId)),
          Effect.flatMap((merged) => (merged === null ? Effect.void : recordMerged(merged))),
          Effect.ensuring(lists.refreshSoon),
        ),
      UpdatePullRequestDescription: ({ pullRequestId, previous, description }) =>
        github.updateDescription(pullRequestId, previous, description),
      SetReviewThreadResolved: ({ reviewThreadId, resolved }) =>
        github.setReviewThreadResolved(reviewThreadId, resolved),
      SetReaction: ({ subjectId, reaction, reacted }) =>
        github.setReaction(subjectId, reaction, reacted),
      RecordActivity: (activity) =>
        activityLog
          .record(activity)
          .pipe(
            Effect.andThen(
              Predicate.isTagged(activity, "PullRequestOpened")
                ? queue.opened(activity.pullRequest.ref)
                : Effect.void,
            ),
          ),
      ListActivity: ({ limit, beforeId }) =>
        github.viewer.pipe(Effect.flatMap(({ login }) => activityLog.list(login, limit, beforeId))),
      ListActivityDays: ({ now }) =>
        github.viewer.pipe(Effect.flatMap(({ login }) => activityLog.dailyCounts(login, now))),
      ListToDos: () => toDos.list(),
      WatchToDos: tracingValues(() => toDos.watch().pipe(toDoChanges)),
      AddToDo: ({ title, notes, images = [] }) => toDos.add(title, notes, images),
      EditToDo: ({ id, title, notes }) => toDos.edit(id, title, notes),
      SetToDoDone: ({ id, done }) => toDos.setDone(id, done),
      DeleteToDo: ({ id }) => toDos.remove(id),
      AttachToDoImages: ({ id, images = [] }) => toDos.attach(id, images),
      RemoveToDoImage: ({ id }) => toDos.removeImage(id),
      ReadToDoImage: ({ id, size }) => toDos.readImage(id, size),
      WatchThreads: tracingValues(() => threads.watch().pipe(threadChanges)),
      WatchTranscript: tracingValues(({ threadId }) => threads.transcript(threadId)),
      LoadEarlierTurns: ({ threadId, before }) => threads.loadEarlierTurns(threadId, before),
      ListLocalCheckouts: () => checkouts.list(),
      LinkLocalCheckout: ({ path, repository }) => checkouts.link(path, repository),
      SetSetupCommand: ({ repository, command }) => checkouts.setSetupCommand(repository, command),
      GetNewThreadDefaultBranch: ({ place, repository }) =>
        threads.newThreadDefaultBranch(place, repository),
      ListNewThreadBranches: ({ place, repository }) =>
        threads.newThreadBranches(place, repository),
      WatchHarnesses: ({ place }) => threads.harnesses(place),
      RefreshHarness: ({ harness, place }) =>
        Effect.all(
          [
            threads.refreshHarness(harness, place),
            Predicate.isTagged(place, "local") ? harnessUpgrades.check(harness) : Effect.void,
          ],
          { concurrency: "unbounded", discard: true },
        ),
      WatchHarnessVersions: () => harnessUpgrades.versions,
      UpgradeHarness: ({ harness }) => harnessUpgrades.upgrade(harness),
      GetHarnessSettings: () => settings.read().pipe(Effect.map(({ harnesses }) => harnesses)),
      SetHarnessSettings: ({ harnesses }) =>
        settings
          .update((current) => ({ ...current, harnesses }))
          .pipe(Effect.map((updated) => updated.harnesses)),
      GetWorktreesFolder: () =>
        settings.read().pipe(Effect.map(({ worktreesFolder }) => worktreesFolder)),
      SetWorktreesFolder: ({ folder }) => chooseWorktreesFolder(settings, folder),
      ListNewThreadCommands: ({ harness, place, repository, localSkills }) =>
        threads.newThreadCommands(harness, place, repository, localSkills),
      ListThreadCommands: ({ threadId }) => threads.commands(threadId),
      SearchNewThreadFiles: ({ place, from, query }) =>
        threads.searchNewThreadFiles(place, from, query),
      SearchThreadFiles: ({ threadId, query }) => threads.searchFiles(threadId, query),
      FindThreadFiles: ({ threadId, paths }) => threads.existingFiles(threadId, paths),
      GetThreadFile: ({ threadId, path }) => threads.file(threadId, path),
      LocateThreadFile: ({ threadId, path }) => threads.locateFile(threadId, path),
      ListSandboxProviders: () => Effect.succeed(sandboxes.providers),
      CreateThread: (input) => threads.create(input),
      WatchThreadCleanup: tracingValues(() => threads.watchThreadCleanup()),
      ConfirmThreadCleanup: ({ threadId }) => threads.confirmThreadCleanup(threadId),
      WatchFailedRemovals: tracingValues(() => threads.watchFailedRemovals()),
      CreateLead: (input) => threads.createLead(input),
      OpenSideChat: ({ threadId }) => threads.openSideChat(threadId),
      CloseSideChat: ({ threadId }) => threads.closeSideChat(threadId),
      WatchIssues: tracingValues(() => issues.watch().pipe(issueChanges)),
      WatchThreadPullRequests: tracingValues(() =>
        threadPullRequests.watch().pipe(associationChanges),
      ),
      WatchThreadReport: tracingValues(({ threadId }) => reports.watchThread(threadId)),
      WatchHighlights: tracingValues(({ threadId }) => highlights.watch(threadId)),
      ReadReportPicture: ({ id }) => reports.picture(id),
      WatchThreadStandings: tracingValues(() => standings.watch().pipe(standingChanges)),
      WatchSubscriptions: tracingValues(({ subscriber }) => subscriptions.watch(subscriber)),
      SubscribeToPullRequest: ({ threadId, pullRequest }) =>
        subscribeToPullRequest(threadId, pullRequest),
      EndSubscription: ({ subscriber, subscriptionId }) =>
        subscriptions.end(subscriber, subscriptionId).pipe(Effect.asVoid),
      WatchSchedules: tracingValues(() => scheduleList.watch),
      BringBackThread: ({ threadId }) => threads.bringBack(threadId),
      SettleThread: ({ threadId }) => threads.settle(threadId),
      RenameThread: ({ threadId, name }) => threads.rename(threadId, name),
      SetThreadGroup: ({ threadId, group }) => threads.setGroup(threadId, group),
      UngroupThreads: ({ groupId }) => threads.ungroup(groupId),
      RenameThreadGroup: (group) => threads.renameGroup(group),
      WatchInbox: tracingValues(() => inbox.watch()),
      WatchNeedsYou: tracingValues(() => needsYou.watch()),
      MarkTurnSeen: ({ threadId, endedAt }) => threads.markTurnSeen(threadId, endedAt),
      MarkTurnUnseen: ({ threadId }) => threads.markTurnUnseen(threadId),
      GetInputAttachments: ({ id }) => agentInputs.attachments(id),
      AnswerAgentInput: ({ id, answer }) => agentInputs.answer(id, answer),
      GetCheckInChanges: ({ checkInId }) => checkIns.changes(checkInId),
      ListCheckInNotes: ({ checkInId }) => checkIns.notes(checkInId),
      SaveCheckInNote: ({ checkInId, note }) => checkIns.saveNote(checkInId, note),
      RemoveCheckInNote: ({ checkInId, noteId }) => checkIns.removeNote(checkInId, noteId),
      AnswerCheckIn: ({ checkInId, answer }) => checkIns.answer(checkInId, answer),
      GetMcpEndpoint: () => mcpCredentials.endpoint.pipe(Effect.map((url) => ({ url }))),
      WatchOutsideAgents: tracingValues(() => outsideAgents.watch()),
      AnswerOutsideAgentRequest: ({ id, decision }) => oauth.answer(id, decision),
      RevokeOutsideAgent: ({ id }) => outsideAgents.revoke(id),
      ChangeThreadModel: ({ threadId, model, effort }) =>
        threads.changeModel(threadId, { model, effort }),
      ChangePermissionMode: ({ threadId, permissionMode }) =>
        threads.changePermissionMode(threadId, permissionMode),
      AnswerRequest: ({ threadId, requestId, answer }) =>
        threads.answer(threadId, requestId, answer),
      SendMessage: (input) => threads.reply(input),
      AnswerIssue: (input) => threads.answerIssue(input),
      Steer: ({ threadId, message, images }) => threads.steer(threadId, { message, images }),
      CancelQueuedMessage: ({ threadId, queuedMessageId }) =>
        threads.cancelQueued(threadId, queuedMessageId),
      SendQueuedMessage: ({ threadId, queuedMessageId }) =>
        threads.sendQueued(threadId, queuedMessageId),
      StopTurn: ({ threadId }) => threads.stop(threadId),
      StopBackgroundTask: ({ threadId, taskId }) => threads.stopBackgroundTask(threadId, taskId),
      ReachSandbox: ({ threadId }) => threads.reachSandbox(threadId),
      GetUnsentMessage: ({ threadId }) => threads.unsent(threadId),
      SaveUnsentMessage: ({ threadId, message, images }) =>
        threads.saveUnsent(threadId, { message, images }),
      GetNewThreadUnsentMessage: () => threads.newThreadUnsent,
      SaveNewThreadUnsentMessage: (unsent) => threads.saveNewThreadUnsent(unsent),
      GetThreadChanges: ({ threadId }) => threads.changes(threadId),
      ListFeedbackNotes: ({ threadId }) => threads.feedbackNotes(threadId),
      SaveFeedbackNote: ({ threadId, note }) => threads.saveFeedbackNote(threadId, note),
      RemoveFeedbackNote: ({ threadId, noteId }) => threads.removeFeedbackNote(threadId, noteId),
      ChangeLead: ({ threadId, change }) => threads.changeLead(threadId, change),
      WatchNotes: tracingValues(({ threadId }) => leadNotes.watch(threadId)),
      WriteNote: ({ threadId, name, text, version }) =>
        leadNotes.write(threadId, { name, text, version, writer: null }),
      RemoveThread: ({ threadId }) => threads.remove(threadId),
      RemoveSettledThreads: ({ threadIds, force }) => standings.removeSettled(threadIds, force),
      ReportRendererEvents: ({ events }) => reportRendererEvents(events),
      GetGlobalChatModel: () => globalChat.model,
      ChangeGlobalChatModel: (choice) => globalChat.changeModel(choice),
      WatchGlobalTranscript: tracingValues(() => globalChat.transcript),
      LoadEarlierGlobalTurns: ({ before }) => globalChat.loadEarlier(before),
      SendGlobalMessage: (input) => globalChat.send(input),
      SteerGlobal: (input) => globalChat.steer(input),
      CancelGlobalQueuedMessage: ({ queuedMessageId }) => globalChat.cancelQueued(queuedMessageId),
      SendGlobalQueuedMessage: ({ queuedMessageId }) => globalChat.sendQueued(queuedMessageId),
      StopGlobalTurn: () => globalChat.stop,
      AnswerGlobalRequest: ({ requestId, answer }) => globalChat.answer(requestId, answer),
      GetGlobalUnsentMessage: () => globalChat.unsent,
      SaveGlobalUnsentMessage: (unsent) => globalChat.saveUnsent(unsent),
      WatchGlobalUnseen: tracingValues(() => globalChat.unseen),
      MarkGlobalTurnSeen: ({ endedAt }) => globalChat.markSeen(endedAt),
      StartGlobalChatFresh: () => globalChat.startFresh,
      ListEndedGlobalChatSessions: () => globalChat.endedSessions,
      WatchGlobalChatSession: tracingValues(({ id }) => globalChat.watchSession(id)),
      LoadEarlierGlobalChatSessionTurns: ({ id, before }) =>
        globalChat.loadEarlierInSession(id, before),
    })
  }),
)
