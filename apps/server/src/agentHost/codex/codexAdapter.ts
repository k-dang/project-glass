import { AgentModels, type PermissionMode, withContextOf } from "@glass/contracts"
import {
  type Cause,
  Deferred,
  type Duration,
  Effect,
  FileSystem,
  Option,
  Predicate,
  Queue,
  Redacted,
  Scope,
  Stream,
} from "effect"
import { ChildProcessSpawner } from "effect/process"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import type { HarnessAdapter, HarnessSession, SessionCopy, SessionStart } from "../adapter"
import { agentImages, type DeliveredMessage, type DeliveredTurn } from "../deliveredMessage"
import {
  couldNotSwitch,
  failure,
  type GlassToolsAccess,
  HostThreadError,
  notRunning,
  type ReviewBrief,
  type TurnSettings,
} from "../protocol"
import { promptText } from "../../prompt"
import { waitingRequests } from "../requests"
import { reviewTools } from "../reviewTools"
import type { WrittenSkills } from "../sentSkills"
import { skillWaitsForNextTurn } from "../skillReferences"
import { GLASS_TOOLS_MCP_SERVER } from "../toolCalls"
import { runTurns } from "../turnLoop"
import {
  answerToolCalls,
  type CodexAppServer,
  type CodexNotInstalled,
  type CodexRequestFailed,
  type CodexStopped,
  refuseAll,
  type ServedTool,
  type ServerRequestHandlers,
} from "./appServer"
import { connectCodex, isSignedOut, listModels, signedOut, userMcpServers } from "./codexConnection"
import {
  type Asked,
  commandApproval,
  fileChangeApproval,
  permissionsApproval,
  userInputQuestion,
} from "./codexRequests"
import {
  agentModel,
  mayNameSkills,
  modelOverrides,
  permissionOverrides,
  skillCommands,
  skillInput,
  type TurnOverrides,
} from "./codexSettings"
import { codexSteers, refusedSteer } from "./codexSteers"
import { couldntOpen, openCodexThread } from "./codexThreads"
import { Input, machine, type TurnState } from "./codexTurn"
import { dynamicTool, type Notification, type ThreadSettings, type UserInput } from "./protocol"
import { codexReviewLimits } from "../../agentTools"
import { warn } from "../../diagnosticLog"

const notInstalled = "Codex isn't installed. Install it, or set its command in Settings."

const startFailure = (error: CodexNotInstalled | CodexStopped | CodexRequestFailed) =>
  warn("Codex could not start", error).pipe(
    Effect.andThen(
      Effect.fail(
        new HostThreadError({
          message: Predicate.isTagged(error, "CodexNotInstalled")
            ? notInstalled
            : "Codex could not start. Check its installation.",
        }),
      ),
    ),
  )

const skillRoots = (skills: ReadonlyArray<WrittenSkills>) =>
  skills.map(({ plugin }) => join(plugin, "skills"))

const offerSkills = (server: CodexAppServer, skills: ReadonlyArray<WrittenSkills>) =>
  skills.length === 0
    ? Effect.void
    : Effect.asVoid(server.request("skills/extraRoots/set", { extraRoots: skillRoots(skills) }))

const couldNotList = failure("Codex didn't list its commands. Try again.")

const listCommands = (server: CodexAppServer, folder: string) =>
  server.request("skills/list", { cwds: [folder] }).pipe(Effect.map(skillCommands), couldNotList)

const glassToolsConfig = (tools: GlassToolsAccess) => ({
  [`mcp_servers.${GLASS_TOOLS_MCP_SERVER}`]: {
    url: tools.url,
    http_headers: { Authorization: `Bearer ${Redacted.value(tools.bearer)}` },
    default_tools_approval_mode: "approve",
  },
})

const askUserConfig = { "features.default_mode_request_user_input": true }

const askUserInstructions =
  "To ask the user something, call the message_user.request_user_input tool (in exec, tools.message_user__request_user_input) whenever your work depends on the answer, and always before anything hard to undo, such as a push, a merge, a deletion or a message to other people: it shows them the question and waits for their answer, and until you have it you do nothing the answer could change. Use request_user_input_async only when your work can sensibly go on without the answer: it returns at once, and the answer reaches you later as a message, maybe after your Turn, or never. Never ask in a plain message. Only if neither tool is available, ask in your reply."

const holdsAnswer = (state: TurnState | null, context: DeliveredMessage["context"]) => {
  if (state === null || !Predicate.isTagged(context, "QuestionAnswered")) return false

  const steered = state.turn.parts.flatMap((part) =>
    Predicate.isTagged(part, "Steer") ? part : [],
  )

  return [state.turn, ...state.steers, ...steered].some(
    (held) =>
      held.context !== null &&
      Predicate.isTagged(held.context, "QuestionAnswered") &&
      held.context.requestId === context.requestId,
  )
}

interface SessionPolicy {
  readonly opening: (
    server: CodexAppServer,
  ) => Effect.Effect<Omit<ThreadSettings, "cwd">, CodexRequestFailed | CodexStopped>
  readonly tools: ReadonlyArray<ServedTool>
  readonly permissionMode?: PermissionMode
  readonly trustsFolder: boolean
}

const threadPolicy = (tools: GlassToolsAccess, instructions: string): SessionPolicy => ({
  opening: () =>
    Effect.succeed({
      config: { ...glassToolsConfig(tools), ...askUserConfig },
      developerInstructions: `${instructions}\n\n${askUserInstructions}`,
    }),
  tools: [],
  trustsFolder: true,
})

const reviewPolicy = (brief: ReviewBrief, checkout: string): SessionPolicy => ({
  opening: (server) =>
    Effect.map(userMcpServers(server), (servers) => ({
      ...codexReviewLimits(servers, checkout),
      developerInstructions: brief.instructions,
    })),
  tools: reviewTools(brief.diffLines).map((tool) => ({
    ...tool,
    reply: (given) => Effect.sync(() => tool.reply(given)),
  })),
  permissionMode: "bypassPermissions",
  trustsFolder: false,
})

const userInput = Effect.fnUntraced(function* (
  server: CodexAppServer,
  folder: string,
  sent: Pick<DeliveredTurn, "prompt" | "images" | "mentionedImages">,
) {
  const images: ReadonlyArray<UserInput> = agentImages(sent).map(({ mediaType, data }) => ({
    type: "image",
    url: `data:${mediaType};base64,${data}`,
  }))

  const unchanged: ReturnType<typeof skillInput> = { text: promptText(sent.prompt), skills: [] }

  const { text, skills } = mayNameSkills(sent.prompt)
    ? yield* server.request("skills/list", { cwds: [folder] }).pipe(
        Effect.map((listed) => skillInput(sent.prompt, listed)),
        Effect.tapError((error) => warn("Codex didn't list its skills", error)),
        Effect.orElseSucceed(() => unchanged),
      )
    : unchanged

  const input: ReadonlyArray<UserInput> = [
    { type: "text", text, text_elements: [] },
    ...images,
    ...skills.map((skill) => ({ type: "skill" as const, ...skill })),
  ]

  return { input, invokesSkill: skills.length > 0 }
})

export const codexAdapter = (command: string, startTimeout: Duration.Input = "30 seconds") =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const fs = yield* FileSystem.FileSystem

    const withStartDeadline = Effect.timeoutOrElse({
      duration: startTimeout,
      orElse: () => Effect.fail(new HostThreadError({ message: "Codex could not start." })),
    })

    const open = (
      answer: ServerRequestHandlers,
      deliver: (notification: Notification) => Effect.Effect<void> = () => Effect.void,
      experimental = false,
    ) =>
      connectCodex({ command, answer, deliver, experimental }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.catch(startFailure),
      )

    const startSession = Effect.fnUntraced(function* (
      { folder, thread, skills, report, turnChanged }: SessionStart,
      policy: SessionPolicy,
      copy?: SessionCopy,
    ) {
      const scope = yield* Scope.Scope
      const inbox = yield* Queue.unbounded<Input, Cause.Done>()
      const requests = waitingRequests(inbox)

      const ask = <M extends keyof ServerRequestHandlers>(asked: Asked<M>) =>
        Effect.gen(function* () {
          const answered = yield* Deferred.make<ReturnType<Asked<M>["reply"]>>()
          yield* requests.ask(asked.part, (settled) =>
            Deferred.succeed(answered, asked.reply(settled)).pipe(Effect.asVoid),
          )

          return yield* Deferred.await(answered)
        })

      const steering = yield* codexSteers

      let codexThread: string | null = null
      let live: { id: string; glassId?: string } | null = null
      let lastCompleted: string | null = null
      let starting: { stopAsked: boolean } | null = null

      const deliver = Effect.fnUntraced(function* (notification: Notification) {
        if (notification.params.threadId !== codexThread) return

        if (notification.method === "turn/started" && live?.id !== notification.params.turn.id)
          live = { id: notification.params.turn.id }

        if (notification.method === "turn/completed") {
          if (live !== null && notification.params.turn.id !== live.id) return
          lastCompleted = notification.params.turn.id

          live = null
        }

        if (notification.method === "item/started" || notification.method === "item/completed")
          yield* steering.observe(notification.params.item)

        yield* Queue.offer(inbox, Input.Notified({ notification }))
      })

      const { server, codexHome } = yield* open(
        {
          "item/commandExecution/requestApproval": (params) =>
            ask(commandApproval(randomUUID(), params)),
          "item/fileChange/requestApproval": (params) =>
            ask(fileChangeApproval(randomUUID(), params)),
          "item/permissions/requestApproval": (params) =>
            ask(permissionsApproval(randomUUID(), params)),
          "item/tool/requestUserInput": (params) => ask(userInputQuestion(randomUUID(), params)),
          "item/tool/call": answerToolCalls(policy.tools),
        },
        deliver,
        policy.tools.length > 0,
      )

      yield* server.terminated.pipe(
        Effect.tapError((stopped) => warn("Codex stopped", stopped)),
        Effect.ignore,
        Effect.andThen(steering.finish),
        Effect.andThen(Queue.end(inbox)),
        Effect.forkIn(scope),
      )

      const [defaults] = yield* Effect.all(
        [
          listModels(server, policy.trustsFolder ? folder : undefined).pipe(
            failure("Codex didn't list its models. Try again."),
          ),
          offerSkills(server, skills).pipe(
            failure("Codex couldn't load the Thread's skills. Try again."),
          ),
        ],
        { concurrency: "unbounded" },
      )

      const { id: threadId, fresh } = yield* openCodexThread(
        fs,
        server,
        codexHome,
        thread,
        { cwd: folder, ...(yield* policy.opening(server).pipe(couldntOpen)) },
        policy.tools.map(dynamicTool),
        copy,
      )

      codexThread = threadId

      let overrides: TurnOverrides = {}

      const configure = (settings: TurnSettings) =>
        Effect.suspend(() => {
          const chosen = modelOverrides(settings, defaults)

          if (chosen === "model" || chosen === "effort")
            return Effect.fail(couldNotSwitch("Codex", chosen))

          overrides = {
            ...chosen,
            ...permissionOverrides(policy.permissionMode ?? settings.permissionMode),
          }

          return Effect.void
        })

      yield* configure({ model: null, effort: null, permissionMode: null })

      const interrupt = (turnId: string) =>
        server.request("turn/interrupt", { threadId, turnId }).pipe(
          Effect.catch((cause) => warn("Codex didn't stop its Turn", cause)),
          Effect.forkIn(scope, { startImmediately: true }),
          Effect.asVoid,
        )

      const events = Stream.fromQueue(inbox).pipe(
        Stream.tap((input) =>
          Input.$is("Notified")(input) && input.notification.method === "turn/completed"
            ? steering.finish
            : Effect.void,
        ),
      )

      const activeTurn = (): string | null => {
        const current = turns.current()

        if (current === null || live === null) return null

        return current.codexTurnId === live.id || current.turn.id === live.glassId ? live.id : null
      }

      const turns = yield* runTurns({
        harness: "Codex",
        machine,
        events,
        report,
        turnChanged,
        cancel: () =>
          Effect.suspend(() => {
            const active = activeTurn()

            if (active !== null) return interrupt(active)

            if (starting !== null) starting.stopAsked = true

            return Effect.void
          }).pipe(Effect.andThen(requests.withdrawAll), Effect.as({ steers: [], others: [] })),
        withdraw: requests.withdraw,
      })

      return {
        fresh,
        closed: turns.closed,
        stopped: turns.stopped,
        runningTurn: Effect.sync(() => {
          const current = turns.current()

          return current === null
            ? null
            : { id: current.turn.id, mark: current.codexTurnId ?? live?.id ?? null }
        }),
        configure,
        startTurn: Effect.fnUntraced(function* (turnId: string, sent: DeliveredTurn) {
          const previous = starting
          const start = { stopAsked: false }
          starting = start

          yield* turns.begin(turnId, withContextOf(sent)).pipe(
            Effect.tapError(() =>
              Effect.sync(() => {
                starting = previous
              }),
            ),
          )

          const started = yield* userInput(server, folder, sent).pipe(
            Effect.flatMap(({ input }) =>
              server.request("turn/start", {
                threadId,
                input,
                clientUserMessageId: turnId,
                ...overrides,
              }),
            ),
            Effect.tapError((error) => warn("Codex refused a message", error)),
            Effect.option,
          )

          if (starting === start) starting = null

          if (Option.isNone(started))
            return yield* Queue.offer(
              inbox,
              Input.Refused({ turnId, reason: "Codex didn't accept the message. Send it again." }),
            ).pipe(Effect.as("notTaken" as const))

          const begun = started.value.turn.id

          if (begun === lastCompleted) return "taken" as const

          if (live === null || live.id === begun) live = { id: begun, glassId: turnId }

          if (start.stopAsked) yield* interrupt(begun)

          return "taken" as const
        }),
        steer: Effect.fnUntraced(function* (sent: DeliveredMessage) {
          const expectedTurnId = activeTurn()

          if (expectedTurnId === null) return yield* starting === null ? notRunning : refusedSteer

          const { input, invokesSkill } = yield* userInput(server, folder, sent).pipe(
            Effect.mapError(() => refusedSteer),
          )

          if (invokesSkill) return yield* skillWaitsForNextTurn

          const steer = { ...sent, id: randomUUID() }

          return yield* steering.send(
            server,
            { threadId, expectedTurnId, input, clientUserMessageId: steer.id },
            Effect.suspend(() =>
              activeTurn() === expectedTurnId && !holdsAnswer(turns.current(), sent.context)
                ? turns.steer(steer)
                : Effect.succeed(false),
            ),
            turns.dropSteer(steer.id),
          )
        }),
        stopTurn: turns.stop,
        stopBackgroundTask: () =>
          Effect.fail(new HostThreadError({ message: "Codex has no background tasks to stop." })),
        answer: requests.answerWhile(turns.isRunning),
        commands: listCommands(server, folder),
      } satisfies HarnessSession
    })

    return {
      models: Effect.gen(function* () {
        const { server } = yield* open(refuseAll)

        if (
          yield* isSignedOut(server).pipe(
            failure("Codex didn't say whether it's signed in. Try again."),
          )
        )
          return yield* new HostThreadError({ message: signedOut })

        const defaults = yield* listModels(server).pipe(
          failure("Codex didn't list its models. Try again."),
        )

        const offered = defaults.models.filter(({ hidden }) => !hidden)
        const runsByDefault = defaults.models.find(({ model }) => model === defaults.model)

        return new AgentModels({
          defaultModel: runsByDefault === undefined ? null : agentModel(runsByDefault),
          models: offered.map(agentModel),
        })
      }).pipe(withStartDeadline, Effect.scoped),

      commands: (folder, skills) =>
        Effect.gen(function* () {
          const { server } = yield* open(refuseAll)

          return yield* offerSkills(server, skills).pipe(
            couldNotList,
            Effect.andThen(listCommands(server, folder)),
          )
        }).pipe(withStartDeadline, Effect.scoped),

      start: (options) =>
        startSession(options, threadPolicy(options.tools, options.instructions), options.copy).pipe(
          withStartDeadline,
        ),

      startReview: (options) =>
        startSession(options, reviewPolicy(options.review, options.folder)).pipe(withStartDeadline),
    } satisfies HarnessAdapter
  })
