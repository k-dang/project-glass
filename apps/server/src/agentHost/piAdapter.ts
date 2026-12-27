import {
  getAgentDir,
  type ModelRuntime,
  resolveModelScopeWithDiagnostics,
  SettingsManager,
} from "@earendil-works/pi-coding-agent"
import {
  type AgentCommand,
  type AgentModel,
  AgentModels,
  AgentStatusesChanged,
  type RequestPart,
  SUGGEST_DRAFT_TOOL,
  type TurnMessage,
  withContextOf,
} from "@glass/contracts"
import {
  type Cause,
  DateTime,
  Duration,
  Effect,
  FileSystem,
  Option,
  type PlatformError,
  Predicate,
  Queue,
  Schema,
  Scope,
  Stream,
} from "effect"
import { ChildProcessSpawner } from "effect/process"
import { randomUUID } from "node:crypto"
import { stripVTControlCharacters } from "node:util"
import { homedir } from "node:os"
import { join } from "node:path"
import type { HarnessSession, PiHarnessAdapter, SessionCopy, SessionStart } from "./adapter"
import { agentImages, type DeliveredMessage, type DeliveredTurn } from "./deliveredMessage"
import {
  AvailableCommands,
  AvailableModels,
  ClearedQueue,
  type DialogReply,
  type PiModel,
  type PiRpc,
  type PiStopped,
  PromptAccepted,
  SessionState,
  startPiRpc,
  type PiEvent,
} from "./piRpc"
import {
  beginTurn,
  Command,
  type Dialog,
  dialogQuestion,
  Input,
  isDialog,
  clearedSteers,
  machine,
  stoppedReason,
} from "./piTurn"
import { globalChatInstructions } from "./globalChatInstructions"
import { PI_GLASS_TOOLS, piGlassToolsEnvironment, piGlassToolsExtension } from "./piGlassTools"
import {
  couldNotSwitch,
  failure,
  type GlassToolsAccess,
  HostThreadError,
  notRunning,
  type ReviewBrief,
  type TurnSettings,
} from "./protocol"
import { gateAnswer, gatedCallIn, piPermissionGate, Ruling, rulingOn } from "./piPermissionGate"
import { denialReason, waitingRequests } from "./requests"
import {
  decodeEffortSettings,
  freshThinkingLevel,
  supportedThinkingLevels,
  userEffortSettings,
} from "./piEfforts"
import { copyFlags } from "./piCopy"
import { piFilesFolder, removeUnusedFiles, storedFile } from "./piFiles"
import type { WrittenSkills } from "./sentSkills"
import { isolatedPiResources, piTools } from "../agentTools"
import { piSubagentStatusExtension, piSubagentStatusKey } from "./piSubagentStatus"
import { PI_DIFF_LINES } from "./piReviewTools"
import { PI_QUESTION_TOOL, piQuestionExtension } from "./piQuestionTool"
import { SUBMIT_REVIEW_TOOL } from "./reviewTools"
import { parsePiModelId, piModelId } from "../piModelId"
import { permissionRequest } from "./toolCalls"
import { runTurns } from "./turnLoop"
import { redelivery, SessionEntries } from "./piRedelivery"
import piReviewToolsSource from "virtual:pi-review-tools"
import { warn } from "../diagnosticLog"

const toModel = (model: PiModel): AgentModel => ({
  id: piModelId(model),
  name: model.name ?? model.id,
  efforts: supportedThinkingLevels(model),
})

const inScope = (models: ReadonlyArray<PiModel>) =>
  Effect.tryPromise(async () => {
    const patterns = SettingsManager.create(homedir()).getEnabledModels() ?? []

    if (patterns.length === 0) return { scoped: [], warnings: [] }

    // SAFETY: pi-coding-agent 1.5.2's resolver reads only getAvailable() and each model's provider, id, name, and type; piAdapter.integration.test.ts catches a bump that reads more.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion, typescript/no-unsafe-class-instance-assignment -- See SAFETY above.
    const reported = { getAvailable: () => Promise.resolve(models) } as ModelRuntime
    const scope = await resolveModelScopeWithDiagnostics(patterns, reported)

    return {
      scoped: scope.scopedModels.flatMap(
        ({ model }) =>
          models.find(({ provider, id }) => provider === model.provider && id === model.id) ?? [],
      ),
      warnings: scope.diagnostics.map(({ message }) => message),
    }
  }).pipe(
    Effect.tap(({ warnings }) =>
      warnings.length === 0
        ? Effect.void
        : warn("pi reported a model scope warning", warnings.join("\n")),
    ),
    Effect.map(({ scoped }) => scoped),
    Effect.tapError((error) => warn("pi's model scope could not be read", error)),
    Effect.orElseSucceed((): ReadonlyArray<PiModel> => []),
  )

const piMessage = (type: "prompt" | "steer", delivered: DeliveredTurn) => ({
  type,
  message: delivered.prompt,
  images: agentImages(delivered).map(({ mediaType, data }) => ({
    type: "image" as const,
    data,
    mimeType: mediaType,
  })),
})

const stoppedOn = (error: string | PiStopped) =>
  new HostThreadError({
    message: stoppedReason(Predicate.isTagged(error, "PiStopped") ? error.lastError : null),
  })

const refused = (what: "model" | "effort", error: string) =>
  warn(`pi refused a ${what}`, error).pipe(Effect.andThen(Effect.fail(couldNotSwitch("pi", what))))

const switchFailed = (what: "model" | "effort") => (error: string | PiStopped) =>
  Predicate.isTagged(error, "PiStopped") ? Effect.fail(stoppedOn(error)) : refused(what, error)

const flagFile = (flag: string, name: string, source: string) =>
  storedFile(piFilesFolder, name, source).pipe(Effect.map((path) => [flag, path]))

const extension = (name: string, source: string) => flagFile("--extension", name, source)

const instructions = (source: string) =>
  flagFile("--append-system-prompt", "instructions.md", source)

const writtenFiles = (files: ReadonlyArray<ReturnType<typeof flagFile>>) =>
  Effect.all(files, { concurrency: "unbounded" }).pipe(Effect.map((flags) => flags.flat()))

const lockedDownFlags = (
  tools: ReadonlyArray<string>,
  files: ReadonlyArray<ReturnType<typeof flagFile>>,
) =>
  writtenFiles(files).pipe(
    Effect.map((flags) => ["--tools", tools.join(","), ...isolatedPiResources, ...flags]),
  )

const skillFlags = (skills: ReadonlyArray<WrittenSkills>) =>
  skills.flatMap((plugin) => plugin.skills.flatMap((skill) => ["--skill", skill]))

const threadFlags = Effect.fnUntraced(function* (
  tools: GlassToolsAccess,
  skills: ReadonlyArray<WrittenSkills>,
  threadInstructions: string,
) {
  const glassExtensions = [
    yield* storedFile(piFilesFolder, "ask-user.js", piQuestionExtension),
    yield* storedFile(piFilesFolder, "glass-tools.js", piGlassToolsExtension),
  ]

  const gate = yield* piPermissionGate(glassExtensions)

  const flags = yield* writtenFiles([
    extension("subagent-status.js", piSubagentStatusExtension),
    instructions(threadInstructions),
  ])

  return {
    flags: [
      ...skillFlags(skills),
      ...gate.flags,
      ...flags,
      ...glassExtensions.flatMap((path) => ["--extension", path]),
    ],
    env: piGlassToolsEnvironment(tools),
    gateToken: gate.token,
  }
})

const reviewFlags = Effect.fnUntraced(function* (review: ReviewBrief) {
  const diffLines = yield* storedFile(
    piFilesFolder,
    "diff-lines.json",
    JSON.stringify(review.diffLines),
  )

  const flags = yield* lockedDownFlags(
    [...piTools.review, SUBMIT_REVIEW_TOOL, SUGGEST_DRAFT_TOOL],
    [extension("review-tools.mjs", piReviewToolsSource), instructions(review.instructions)],
  )

  return {
    flags: ["--session-dir", join(getAgentDir(), "sessions", "glass-reviews"), ...flags],
    env: { [PI_DIFF_LINES]: diffLines },
    gateToken: null,
  }
})

const globalChatFlags = (tools: GlassToolsAccess) =>
  lockedDownFlags(
    [PI_QUESTION_TOOL, PI_GLASS_TOOLS],
    [
      extension("ask-user.js", piQuestionExtension),
      extension("glass-tools.js", piGlassToolsExtension),
      instructions(globalChatInstructions),
    ],
  ).pipe(Effect.map((flags) => ({ flags, env: piGlassToolsEnvironment(tools), gateToken: null })))

interface PiSetup {
  readonly launch: Effect.Effect<
    {
      readonly flags: ReadonlyArray<string>
      readonly env: Record<string, string>
      readonly gateToken: string | null
    },
    PlatformError.PlatformError,
    FileSystem.FileSystem
  >
  readonly retriesUpdates: boolean
  readonly copy: SessionCopy | undefined
}

const dialogReply = (method: string, settled: RequestPart): DialogReply => {
  if (Predicate.isTagged(settled, "PermissionRequest"))
    return { value: gateAnswer(settled.status === "allowed" ? null : denialReason(settled)) }

  const [reply] = settled.answers ?? []
  const value = reply?.text ?? reply?.chosen[0] ?? ""

  return method === "confirm" ? { confirmed: value === "Yes" } : { value }
}

const logProviderError = (event: PiEvent) =>
  event.type === "message_end" && event.message.stopReason === "error"
    ? warn("pi's model provider returned an error", event.message.errorMessage)
    : Effect.void

const refusedUnlessStopped = (
  turnId: string,
  error: string | PiStopped,
  offer: (input: Input) => Effect.Effect<unknown>,
) =>
  Predicate.isTagged(error, "PiStopped")
    ? Effect.void
    : Effect.asVoid(offer(Input.Refused({ turnId })))

const listCommands = (rpc: PiRpc) =>
  rpc.request({ type: "get_commands" }, AvailableCommands).pipe(
    Effect.map(({ commands }) =>
      commands.map(({ name, description }): AgentCommand => ({
        name,
        description: description ?? "",
      })),
    ),
    failure("pi didn't list its commands. Try again."),
  )

export const piAdapter = (command: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const fs = yield* FileSystem.FileSystem

    yield* removeUnusedFiles(piFilesFolder)

    const startPi = (
      folder: string,
      thread?: string,
      flags?: ReadonlyArray<string>,
      env?: Record<string, string>,
      deliver?: (event: PiEvent) => Effect.Effect<void>,
    ) =>
      startPiRpc(command, folder, thread, flags, env, deliver).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      )

    const startSession = Effect.fnUntraced(function* (
      { folder, thread, report, turnChanged, workingChanged }: SessionStart,
      setup: PiSetup,
    ) {
      const retriesDelivery = ({ context }: TurnMessage) =>
        setup.retriesUpdates && Predicate.isTagged(context, "Update")

      const scope = yield* Scope.Scope

      const { flags, env, gateToken } = yield* setup.launch.pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.tapError((error) => warn("Couldn't prepare pi's tools", error)),
        Effect.mapError(
          () => new HostThreadError({ message: "Couldn't prepare pi's tools. Try again." }),
        ),
      )

      const copied =
        setup.copy === undefined
          ? []
          : yield* copyFlags(folder, thread, setup.copy).pipe(
              Effect.provideService(FileSystem.FileSystem, fs),
            )

      const inbox = yield* Queue.unbounded<Input, Cause.Done>()
      const dialogs = waitingRequests(inbox)

      const ask = ({ id, method, timeout }: Dialog, part: RequestPart): Effect.Effect<void> =>
        Effect.gen(function* () {
          yield* dialogs.ask(part, (settled) =>
            rpc.send({
              type: "extension_ui_response",
              id,
              ...(settled === null ? { cancelled: true } : dialogReply(method, settled)),
            }),
          )

          if (timeout !== undefined)
            yield* dialogs.expire(part).pipe(
              Effect.delay(Duration.millis(timeout)),
              Effect.flatMap((expired) =>
                expired ? Queue.offer(inbox, Input.Expired({ requestId: id })) : Effect.void,
              ),
              Effect.forkIn(scope),
            )
        })

      let applied: TurnSettings = { model: null, effort: null, permissionMode: null }

      const rule = (dialog: Dialog, gatedCall: string): Effect.Effect<void> =>
        rulingOn(gatedCall, applied.permissionMode, folder).pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.flatMap(
            Ruling.$match({
              Answer: ({ refusal }) =>
                rpc.send({
                  type: "extension_ui_response",
                  id: dialog.id,
                  ...(turns.isRunning() ? { value: gateAnswer(refusal) } : { cancelled: true }),
                }),
              Ask: ({ toolName, input }) =>
                ask(dialog, permissionRequest(dialog.id, toolName, input)),
            }),
          ),
        )

      const openDialog = (dialog: Dialog) => {
        const gatedCall = gatedCallIn(dialog.placeholder, gateToken)

        return gatedCall !== null ? rule(dialog, gatedCall) : ask(dialog, dialogQuestion(dialog))
      }

      let effortSettings = userEffortSettings(folder)
      const statuses = new Map<string, string>()

      const showStatuses = Effect.suspend(() =>
        workingChanged(statuses.has(piSubagentStatusKey)).pipe(
          Effect.andThen(
            report(AgentStatusesChanged.make({ agentStatuses: [...statuses.values()] })),
          ),
        ),
      )

      const trackStatus = (event: PiEvent) => {
        if (
          event.type !== "extension_ui_request" ||
          event.method !== "setStatus" ||
          event.statusKey === undefined
        )
          return Effect.void

        if (event.statusKey === gateToken) {
          effortSettings = Option.getOrElse(decodeEffortSettings(event.statusText), () =>
            userEffortSettings(folder),
          )

          return Effect.void
        }

        const text = stripVTControlCharacters(event.statusText ?? "").trim()

        if (text === "") statuses.delete(event.statusKey)
        else statuses.set(event.statusKey, text)

        return showStatuses
      }

      let lastError: string | null = null

      const turns = yield* runTurns({
        harness: "pi",
        machine: {
          ...machine,
          begin: (turnId, sent, at) => beginTurn(turnId, sent, at, retriesDelivery(sent)),
          get exitInput() {
            return Input.Exited({ lastError })
          },
        },
        events: Stream.fromQueue(inbox),
        report,
        turnChanged,
        cancel: Effect.fnUntraced(function* (held) {
          const cleared = yield* rpc.request({ type: "clear_queue" }, ClearedQueue).pipe(
            Effect.tapError((error) => warn("pi didn't clear its queue", error)),
            Effect.orElseSucceed(() => ({ steering: [], followUp: [] })),
          )

          yield* dialogs.withdrawAll

          yield* rpc.request({ type: "abort" }, Schema.Unknown).pipe(
            Effect.catch((cause) => warn("pi didn't abort", cause)),
            Effect.forkIn(scope),
          )

          return clearedSteers(held, cleared)
        }),
        withdraw: dialogs.withdraw,
        run: (piCommand, offer) =>
          Command.$match(piCommand, {
            CheckIdle: ({ generation }) =>
              rpc.request({ type: "get_state" }, SessionState).pipe(
                Effect.map((state) => !state.isStreaming && !state.isCompacting),
                Effect.orElseSucceed(() => true),
                Effect.flatMap((idle) => offer(Input.Idle({ idle, generation }))),
                Effect.forkIn(scope),
                Effect.asVoid,
              ),
            Resume: ({ turnId, steers }) =>
              Effect.gen(function* () {
                const [first, ...rest] = steers

                if (first === undefined) return

                yield* rpc.request({ type: "clear_queue" }, ClearedQueue)
                yield* rpc.request(piMessage("prompt", first), PromptAccepted)
                yield* Effect.forEach(
                  rest,
                  (steer) => rpc.request(piMessage("steer", steer), PromptAccepted),
                  { concurrency: 1, discard: true },
                )
              }).pipe(
                Effect.tapError((error) => warn("pi refused a held Steer", error)),
                Effect.catch((error) => refusedUnlessStopped(turnId, error, offer)),
                Effect.forkIn(scope),
                Effect.asVoid,
              ),
          }),
      })

      const rpc: PiRpc = yield* startPi(folder, thread, [...copied, ...flags], env, (event) =>
        isDialog(event)
          ? openDialog(event)
          : trackStatus(event).pipe(
              Effect.andThen(logProviderError(event)),
              Effect.andThen(Queue.offer(inbox, Input.Event({ event }))),
              Effect.asVoid,
            ),
      )

      yield* rpc.exited.pipe(
        Effect.tap((stopped) =>
          Effect.sync(() => {
            lastError = stopped.lastError
          }),
        ),
        Effect.andThen(Queue.end(inbox)),
        Effect.andThen(
          Effect.suspend(() => {
            if (statuses.size === 0) return Effect.void
            statuses.clear()

            return showStatuses
          }),
        ),
        Effect.forkIn(scope),
      )

      const startingModel = (yield* rpc.request({ type: "get_state" }, SessionState).pipe(
        Effect.tapError((error) => warn("pi didn't report its state", error)),
        Effect.mapError(stoppedOn),
      )).model

      const startMessage = Effect.fnUntraced(function* (turnId: string, sent: DeliveredTurn) {
        yield* turns.begin(turnId, withContextOf(sent))

        yield* rpc.request(piMessage("prompt", sent), PromptAccepted).pipe(
          Effect.tapError((error) => warn("pi refused a message", error)),
          Effect.matchEffect({
            onSuccess: ({ disposition }) =>
              Effect.asVoid(
                Queue.offer(inbox, Input.Accepted({ turnId, handled: disposition === "handled" })),
              ),
            onFailure: (error) =>
              refusedUnlessStopped(turnId, error, (input) => Queue.offer(inbox, input)),
          }),
        )
      })

      const startRedelivered = Effect.fnUntraced(function* (turnId: string, sent: DeliveredTurn) {
        const delivery = yield* rpc.request({ type: "get_entries" }, SessionEntries).pipe(
          Effect.map((session) => redelivery(turnId, sent.prompt, session)),
          Effect.tapError((error) =>
            warn("Couldn't recover what pi was sent before Glass restarted", error),
          ),
          Effect.mapError(
            () =>
              new HostThreadError({
                message:
                  "Couldn't recover what pi was sent before Glass restarted. Restart Glass to try again.",
              }),
          ),
        )

        yield* turns.begin(turnId, withContextOf(sent))

        for (const event of delivery.events) yield* Queue.offer(inbox, Input.Event({ event }))

        if (delivery.state === "completed") {
          yield* Queue.offer(inbox, Input.Idle({ idle: true, generation: 0 }))

          return
        }

        const { disposition } = yield* rpc
          .request(piMessage("prompt", { ...sent, prompt: delivery.prompt }), PromptAccepted)
          .pipe(
            Effect.tapError(() => Queue.offer(inbox, Input.Refused({ turnId }))),
            Effect.tapError((error) => warn("Couldn't confirm pi got the Turn again", error)),
            Effect.mapError(
              () =>
                new HostThreadError({
                  message: "Couldn't confirm pi got the Turn again. Restart Glass to try again.",
                }),
            ),
          )

        yield* Queue.offer(inbox, Input.Accepted({ turnId, handled: disposition === "handled" }))
      })

      const choose = Effect.fnUntraced(function* ({ model, effort }: TurnSettings) {
        const target = model === null ? startingModel : parsePiModelId(model)

        if (model !== null && target === undefined) return yield* refused("model", model)

        if (target != null)
          yield* rpc
            .request(
              { type: "set_model", provider: target.provider, modelId: target.id },
              Schema.Unknown,
            )
            .pipe(Effect.catch(switchFailed("model")))

        const level = effort ?? (target == null ? null : freshThinkingLevel(effortSettings, target))

        if (level !== null)
          yield* rpc
            .request({ type: "set_thinking_level", level }, Schema.Unknown)
            .pipe(Effect.catch(switchFailed("effort")))

        return undefined
      })

      return {
        closed: turns.closed,
        stopped: turns.stopped,
        runningTurnMark: Effect.sync(() => {
          const running = turns.current()

          return running === null ? null : DateTime.formatIso(running.turn.sentAt)
        }),
        configure: Effect.fnUntraced(function* (settings) {
          if (settings.model !== applied.model || settings.effort !== applied.effort)
            yield* choose(settings)

          applied = settings
        }),
        startTurn: (turnId, sent) =>
          retriesDelivery(sent) ? startRedelivered(turnId, sent) : startMessage(turnId, sent),
        answer: dialogs.answerWhile(turns.isRunning),
        steer: Effect.fnUntraced(function* (sent: DeliveredMessage) {
          const steer = { ...sent, id: randomUUID() }

          if (!(yield* turns.steer(steer))) return yield* notRunning

          const accepted = yield* rpc.request(piMessage("steer", sent), PromptAccepted).pipe(
            Effect.map(({ disposition }) => disposition),
            Effect.tapError((error) => warn("pi refused a Steer", error)),
            Effect.option,
          )

          if (Option.isSome(accepted) && accepted.value !== "handled") return undefined

          yield* turns.dropSteer(steer.id)

          if (Option.isSome(accepted))
            return yield* Queue.offer(inbox, Input.SteerHandled({ steer }))

          return yield* new HostThreadError({ message: "pi didn't take the message in." })
        }),
        stopBackgroundTask: () =>
          Effect.fail(new HostThreadError({ message: "pi has no background tasks to stop." })),
        stopTurn: turns.stop,
        commands: listCommands(rpc),
      } satisfies HarnessSession
    })

    return {
      models: Effect.gen(function* () {
        const rpc = yield* startPi(homedir())

        const [available, state] = yield* Effect.all(
          [
            rpc.request({ type: "get_available_models" }, AvailableModels),
            rpc.request({ type: "get_state" }, SessionState),
          ],
          { concurrency: "unbounded" },
        ).pipe(
          Effect.tapError((error) => warn("pi didn't list its models", error)),
          Effect.mapError(
            () => new HostThreadError({ message: "pi didn't list its models. Try again." }),
          ),
        )

        const scoped = yield* inScope(available.models)

        return new AgentModels({
          defaultModel: state.model == null ? null : toModel(state.model),
          models: (scoped.length > 0 ? scoped : available.models).map(toModel),
        })
      }).pipe(Effect.scoped),

      commands: (folder: string, skills: ReadonlyArray<WrittenSkills>) =>
        startPi(folder, undefined, skillFlags(skills)).pipe(
          Effect.flatMap(listCommands),
          Effect.scoped,
        ),

      start: (options) =>
        startSession(options, {
          launch: threadFlags(options.tools, options.skills, options.instructions),
          retriesUpdates: false,
          copy: options.copy,
        }),

      startReview: (options) =>
        startSession(options, {
          launch: reviewFlags(options.review),
          retriesUpdates: false,
          copy: undefined,
        }),

      startGlobalChat: (options) =>
        startSession(options, {
          launch: globalChatFlags(options.tools),
          retriesUpdates: true,
          copy: undefined,
        }),
    } satisfies PiHarnessAdapter
  })
