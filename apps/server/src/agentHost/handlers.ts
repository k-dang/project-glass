import { Effect } from "effect"
import { AgentHostRpcs, failure, HOST_PROTOCOL } from "./protocol"
import { Changes } from "../Changes"
import { FolderFiles } from "./FolderFiles"
import { HostGlassTools } from "./HostGlassTools"
import { HostHarnesses } from "./HostHarnesses"
import { HostThreads } from "./HostThreads"
import { Journal } from "./Journal"

export const AgentHostHandlers = AgentHostRpcs.toLayer(
  Effect.gen(function* () {
    const threads = yield* HostThreads
    const harnesses = yield* HostHarnesses
    const journal = yield* Journal
    const changes = yield* Changes
    const folderFiles = yield* FolderFiles
    const glassTools = yield* HostGlassTools

    return AgentHostRpcs.of({
      Hello: () => Effect.succeed({ host: journal.host, protocol: HOST_PROTOCOL }),
      ConfigureHarnesses: ({ harnesses: settings, probe }) => harnesses.configure(settings, probe),
      WatchHarnesses: () => harnesses.statuses,
      RecheckHarness: ({ harness }) => harnesses.recheck(harness),
      ListCommands: (listing) => threads.commands(listing),
      StartThread: (start) => threads.start(start),
      StartGlobalChat: (start) => threads.startGlobalChat(start),
      StartTurn: ({ threadId, turnId, model, effort, permissionMode, ...message }) =>
        threads.startTurn(threadId, turnId, message, { model, effort, permissionMode }),
      Steer: ({ threadId, ...message }) => threads.steer(threadId, message),
      StopTurn: ({ threadId, turnId }) => threads.stopTurn(threadId, turnId),
      StopBackgroundTask: ({ threadId, taskId }) => threads.stopBackgroundTask(threadId, taskId),
      AnswerRequest: ({ threadId, requestId, answer }) =>
        threads.answer(threadId, requestId, answer),
      StopThread: ({ threadId }) => threads.stop(threadId),
      GetChanges: ({ folder, baseRef }) =>
        changes.since(folder, baseRef).pipe(failure("Couldn't read the Thread's changes.")),
      HasUncommittedChanges: ({ folder }) =>
        changes
          .uncommitted(folder)
          .pipe(failure("Couldn't check the Thread's folder for changes.")),
      CurrentBranch: ({ folder }) =>
        changes.branch(folder).pipe(failure("Couldn't read the Thread's branch.")),
      ReadBranch: ({ folder, baseRef }) =>
        changes.readBranch(folder, baseRef).pipe(failure("Couldn't read the Thread's branch.")),
      UseBranch: ({ folder, from, branch }) =>
        changes
          .useBranch(folder, from, branch)
          .pipe(
            failure(
              "Couldn't rename the Thread's branch.",
              `Couldn't rename the Thread's branch to ${branch}.`,
            ),
          ),
      SearchFiles: ({ folder, query }) =>
        changes
          .searchFiles(folder, query)
          .pipe(failure("Couldn't list the files in the Thread's folder.")),
      ExistingFiles: ({ folder, paths }) => folderFiles.existing(folder, paths),
      PlacedFiles: ({ folder, paths }) => folderFiles.placed(folder, paths),
      ReadFile: ({ folder, path }) => folderFiles.read(folder, path),
      ReadFilePart: ({ folder, path, start, end }) =>
        folderFiles.readPart(folder, path, start, end),
      WatchJournal: ({ host, after }) => journal.watch(host, after),
      Acknowledge: ({ host, through }) => journal.acknowledge(host, through),
      UnacknowledgedTurns: () => threads.unacknowledgedTurns,
      OfferGlassTools: ({ host, tools }) => glassTools.offer(host, tools),
      WatchToolCalls: ({ host }) => glassTools.watch(host),
      AnswerToolCall: ({ host, callId, result }) => glassTools.answer(host, callId, result),
    })
  }),
)
