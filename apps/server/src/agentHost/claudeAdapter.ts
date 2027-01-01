import {
  type CanUseTool,
  createSdkMcpServer,
  type EffortLevel as SdkEffortLevel,
  getSessionInfo,
  getSessionMessages,
  type McpServerProvenance,
  type Options,
  type ModelInfo,
  type PermissionResult,
  type Query,
  query,
  type SDKControlInitializeResponse,
  type SDKMessage,
  type SDKUserMessage,
  type SlashCommand,
  tool,
} from "@anthropic-ai/claude-agent-sdk"
import {
  type AgentCommand,
  type AgentModel,
  AgentModels,
  AgentStatusesChanged,
  backgroundActivityOf,
  QuestionPart,
  type QuestionReply,
  type RequestPart,
  withContextOf,
} from "@glass/contracts"
import {
  DateTime,
  Deferred,
  Effect,
  FiberSet,
  Option,
  Predicate,
  Queue,
  Record,
  Redacted,
  Schema,
  type Scope,
  Stream,
} from "effect"
import * as z from "zod"
import { randomUUID } from "node:crypto"
import { homedir } from "node:os"
import { sdkExecutable } from "../processes"
import { claudeTools } from "../agentTools"
import {
  type HarnessAdapter,
  type HarnessSession,
  nothingToCopy,
  readBesideRunningTurn,
  type SessionCopy,
  type SessionStart,
} from "./adapter"
import {
  backgroundActivity,
  noBackgroundTasks,
  trackBackgroundTasks,
} from "./claudeBackgroundTasks"
import { claudeProcess } from "./claudeProcess"
import { Input, isFailure, isStamped, isWakeResult, machine } from "./claudeTurn"
import { agentImages, type DeliveredMessage, type DeliveredTurn } from "./deliveredMessage"
import {
  couldNotSwitch,
  failure,
  type GlassToolsAccess,
  HostThreadError,
  notRunning,
  type ReviewBrief,
} from "./protocol"
import { denialReason, waitingRequests } from "./requests"
import type { WrittenSkills } from "./sentSkills"
import { claudeTexts, invokesSkill, skillWaitsForNextTurn } from "./skillReferences"
import { block, promptText } from "../prompt"
import type { HostTool } from "./hostTool"
import { reviewTools } from "./reviewTools"
import { GLASS_MCP_SERVER, GLASS_TOOLS_MCP_SERVER, permissionRequest, ToolInput } from "./toolCalls"
import { runTurns } from "./turnLoop"
import { warn } from "../diagnosticLog"

const QUESTION_TOOL = "AskUserQuestion"

const START_TIMEOUT = "60 seconds"

const effortLevels = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const satisfies ReadonlyArray<SdkEffortLevel>

const EffortLevel = Schema.NullOr(Schema.Literals(effortLevels))

export interface ClaudeQuery extends AsyncIterable<SDKMessage> {
  readonly initializationResult: () => Promise<
    Pick<SDKControlInitializeResponse, "models" | "commands">
  >
  readonly close: Query["close"]
  readonly setModel: Query["setModel"]
  readonly setPermissionMode: Query["setPermissionMode"]
  readonly applyFlagSettings: Query["applyFlagSettings"]
  readonly interrupt: Query["interrupt"]
  readonly stopTask: Query["stopTask"]
  readonly setMcpServers: Query["setMcpServers"]
  readonly supportedCommands: Query["supportedCommands"]
}

export interface ClaudeSdk {
  readonly query: (input: Parameters<typeof query>[0]) => ClaudeQuery
  readonly getSessionInfo: typeof getSessionInfo
  readonly getSessionMessages: typeof getSessionMessages
}

const liveSdk: ClaudeSdk = { query, getSessionInfo, getSessionMessages }

const startFailure = (cause: unknown) =>
  new HostThreadError({
    message: /ENOENT|not found/i.test(String(cause))
      ? "Claude Code isn't installed. Install it, or set its command in Settings."
      : "Claude Code could not start. Check its installation.",
  })

const claudeTool = ({ name, description, parameters, reply }: HostTool) =>
  tool(
    name,
    description,
    Record.map(parameters.properties, (property) => z.fromJSONSchema(property)),
    async (input) => {
      const { accepted, text } = reply(input)

      return { content: [{ type: "text" as const, text }], isError: !accepted }
    },
  )

interface ClaudeLaunch {
  readonly options: Pick<
    Options,
    | "systemPrompt"
    | "disallowedTools"
    | "tools"
    | "settingSources"
    | "strictMcpConfig"
    | "mcpServers"
    | "sessionId"
    | "resume"
    | "resumeSessionAt"
    | "forkSession"
    | "plugins"
    | "settings"
    | "persistSession"
    | "allowDangerouslySkipPermissions"
    | "includePartialMessages"
    | "env"
  >
  readonly connect?: (session: ClaudeQuery) => Promise<Record<string, string>>
}

interface SessionPolicy extends ClaudeLaunch {
  readonly approves: (toolName: string, server?: McpServerProvenance) => boolean
}

const threadPolicy = (tools: GlassToolsAccess, instructions: string): SessionPolicy => {
  let connected = false

  return {
    options: {
      systemPrompt: { type: "preset", preset: "claude_code", append: instructions },
      disallowedTools: ["CronCreate", "CronDelete", "CronList", "ScheduleWakeup", "RemoteTrigger"],
    },
    connect: async (session) => {
      const { added, errors } = await session.setMcpServers({
        [GLASS_TOOLS_MCP_SERVER]: {
          type: "http",
          url: tools.url,
          headers: { authorization: `Bearer ${Redacted.value(tools.bearer)}` },
        },
      })

      connected =
        added.includes(GLASS_TOOLS_MCP_SERVER) && !Object.hasOwn(errors, GLASS_TOOLS_MCP_SERVER)

      return errors
    },
    approves: (_, server) =>
      connected && server?.source === "dynamic" && server.name === GLASS_TOOLS_MCP_SERVER,
  }
}

const reviewPolicy = (brief: ReviewBrief): SessionPolicy => ({
  options: {
    systemPrompt: { type: "preset", preset: "claude_code", append: brief.instructions },
    tools: [...claudeTools.review],
    settingSources: [],
    strictMcpConfig: true,
    mcpServers: {
      [GLASS_MCP_SERVER]: createSdkMcpServer({
        name: GLASS_MCP_SERVER,
        tools: reviewTools(brief.diffLines).map(claudeTool),
      }),
    },
  },
  approves: (name, server) =>
    server === undefined
      ? claudeTools.review.includes(name)
      : server.source === "sdk" && server.name === GLASS_MCP_SERVER,
})

const pluginOptions = (skills: ReadonlyArray<WrittenSkills>): Pick<Options, "plugins"> =>
  skills.length === 0
    ? {}
    : {
        plugins: skills.map(({ plugin }) => ({
          type: "local",
          path: plugin,
          skipMcpDiscovery: true,
        })),
      }

const startClaude = (
  sdk: ClaudeSdk,
  command: string,
  folder: string,
  prompt: AsyncIterable<SDKUserMessage>,
  canUseTool: CanUseTool,
  { options, connect }: ClaudeLaunch,
): Effect.Effect<
  {
    readonly session: ClaudeQuery
    readonly initialized: Pick<SDKControlInitializeResponse, "models" | "commands">
  },
  HostThreadError,
  Scope.Scope
> =>
  Effect.gen(function* () {
    const runFork = yield* FiberSet.makeRuntime()

    const claude = claudeProcess((text) => {
      if (text.trim() !== "") runFork(warn("claude wrote to stderr", text))
    })

    const session = yield* Effect.acquireRelease(
      Effect.sync(() =>
        sdk.query({
          prompt,
          options: {
            pathToClaudeCodeExecutable: sdkExecutable(command),
            cwd: folder,
            systemPrompt: { type: "preset", preset: "claude_code" },
            ...options,
            canUseTool,
            spawnClaudeCodeProcess: claude.spawn,
          },
        }),
      ),
      (opened) => Effect.sync(() => opened.close()).pipe(Effect.andThen(claude.exitedAfterClose)),
    )

    const { initialized, unconnected } = yield* Effect.tryPromise({
      try: async () => ({
        initialized: await session.initializationResult(),
        unconnected: (await connect?.(session)) ?? {},
      }),
      catch: (error) => error,
    }).pipe(
      Effect.timeoutOrElse({
        duration: START_TIMEOUT,
        orElse: () => Effect.fail("claude didn't finish starting"),
      }),
      Effect.tapError((cause) => warn("Claude Code could not start", cause)),
      Effect.mapError(startFailure),
    )

    if (Object.keys(unconnected).length > 0)
      yield* warn("Claude Code couldn't connect to MCP servers", unconnected)

    return { session, initialized }
  })

const modelName = ({ displayName, resolvedModel }: ModelInfo): string => {
  const [, family, major, minor] =
    /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?!\d)/.exec(resolvedModel ?? "") ?? []

  if (family === undefined || major === undefined) return displayName

  const version = minor === undefined ? major : `${major}.${minor}`

  return displayName.replace(new RegExp(`^${family}\\b(?! \\d)`, "i"), `$& ${version}`)
}

const isOlder = (model: ModelInfo & { readonly overflow?: boolean }) => model.overflow === true

const toModel = (info: ModelInfo): AgentModel => ({
  id: info.value,
  name: modelName(info),
  efforts: info.supportedEffortLevels ?? [],
})

const userMessage = (
  delivered: DeliveredTurn,
  texts: ReadonlyArray<string> = [promptText(delivered.prompt)],
): SDKUserMessage => {
  const [only, ...more] = texts
  const images = agentImages(delivered)

  return {
    type: "user",
    message: {
      role: "user",
      content:
        images.length === 0 && only !== undefined && more.length === 0
          ? only
          : [
              ...images.map(({ mediaType, data }) => ({
                type: "image" as const,
                source: { type: "base64" as const, media_type: mediaType, data },
              })),
              ...texts.map((text) => ({ type: "text" as const, text })),
            ],
    },
    parent_tool_use_id: null,
  }
}

interface CancellingInterrupt {
  interrupt(options: { readonly cancelQueued: boolean }): ReturnType<Query["interrupt"]>
}

const interruptAll = (session: ClaudeQuery) =>
  Effect.tryPromise(async () => {
    // SAFETY: SDK 0.3.322's interrupt reads { cancelQueued } and sends it as cancel_queued, but its types declare interrupt() without options.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- See SAFETY above.
    const cancelling = session as unknown as CancellingInterrupt
    const receipt = await cancelling.interrupt({ cancelQueued: true })

    return receipt?.cancelled ?? []
  }).pipe(
    Effect.tapError((cause) => warn("Claude Code refused to stop", cause)),
    Effect.orElseSucceed((): ReadonlyArray<string> => []),
  )

const sameActivity = Schema.toEquivalence(AgentStatusesChanged)

const control = (what: "model" | "effort" | "Permission mode", call: () => Promise<void>) =>
  Effect.tryPromise(call).pipe(
    Effect.tapError((cause) => warn(`Claude Code refused a ${what}`, cause)),
    Effect.mapError(() => couldNotSwitch("Claude Code", what)),
  )

const AskedQuestions = Schema.Struct({
  questions: Schema.Array(
    Schema.Struct({
      question: Schema.String,
      header: Schema.optional(Schema.String),
      options: Schema.Array(
        Schema.Struct({ label: Schema.String, description: Schema.optional(Schema.String) }),
      ),
      multiSelect: Schema.optional(Schema.Boolean),
    }),
  ),
})

const decodeQuestions = Schema.decodeUnknownOption(AskedQuestions)

const decodeToolInput = Schema.decodeUnknownOption(ToolInput)

const requestOf = (requestId: string, toolName: string, input: ToolInput) => {
  if (toolName === QUESTION_TOOL) {
    const asked = decodeQuestions(input)

    if (Option.isSome(asked))
      return QuestionPart.make({
        requestId,
        questions: asked.value.questions.map((question) => ({
          header: question.header ?? null,
          question: question.question,
          detail: null,
          options: question.options.map(({ label, description }) => ({
            label,
            description: description ?? null,
          })),
          multiSelect: question.multiSelect ?? false,
          freeText: true,
        })),
        status: "waiting",
        answers: null,
      })
  }

  return permissionRequest(requestId, toolName, input)
}

const replyText = (reply: QuestionReply | undefined) =>
  reply?.text ?? reply?.chosen.join(", ") ?? ""

const permissionResult = (settled: RequestPart, input: ToolInput): PermissionResult => {
  if (Predicate.isTagged(settled, "Question")) {
    const answers = settled.answers ?? []

    return {
      behavior: "allow",
      updatedInput: {
        ...input,
        answers: Object.fromEntries(
          settled.questions.map(({ question }, index) => [question, replyText(answers[index])]),
        ),
      },
    }
  }

  return settled.status === "denied"
    ? { behavior: "deny", message: denialReason(settled) }
    : { behavior: "allow", updatedInput: input }
}

const unanswered: PermissionResult = {
  behavior: "deny",
  message:
    "Permission denied: the main agent's turn has ended, so nobody can answer this request. Don't try again: report what you needed, so the main agent can ask for it.",
}

const agentCommands = (commands: ReadonlyArray<SlashCommand>) => {
  const builtin = new Set(commands.flatMap((command) => (command.builtin ? [command.name] : [])))

  return commands.map(({ name, description }): AgentCommand => ({
    name,
    description,
    ...(!builtin.has(name) && { skill: name }),
  }))
}

const startClaudeForDiscovery = (
  sdk: ClaudeSdk,
  command: string,
  folder: string,
  options: Pick<Options, "plugins" | "settingSources">,
) =>
  startClaude(
    sdk,
    command,
    folder,
    Stream.toAsyncIterable(Stream.never),
    () => Promise.resolve({ behavior: "deny", message: "Glass is only asking what it offers." }),
    {
      options: {
        ...options,
        strictMcpConfig: true,
        persistSession: false,
        settings: { disableAllHooks: true },
      },
    },
  ).pipe(
    Effect.map(({ initialized }) => initialized),
    Effect.scoped,
  )

const lookedUp = <A>(look: () => Promise<A>) =>
  Effect.tryPromise(look).pipe(
    Effect.tapError((cause) => warn("Couldn't look up a Claude Code session", cause)),
    Effect.mapError(
      () =>
        new HostThreadError({
          message: "Glass couldn't look up this Thread's Claude Code session. Try again.",
        }),
    ),
  )

const isTaskNotification = Schema.is(
  Schema.Struct({ content: Schema.String.check(Schema.isStartingWith("<task-notification>")) }),
)

const copyOptions = Effect.fnUntraced(function* (sdk: ClaudeSdk, dir: string, copy: SessionCopy) {
  const { thread } = copy

  const { saved: messages, mark } = yield* readBesideRunningTurn(
    copy,
    lookedUp(() => sdk.getSessionMessages(thread, { dir })),
  )

  const at = messages.findIndex(({ uuid }) => uuid === mark)
  const finished = at === -1 ? messages : messages.slice(0, at)

  const last = finished.findLast(({ message }) => !isTaskNotification(message))

  if (last === undefined) return yield* nothingToCopy

  return { resume: thread, forkSession: true, resumeSessionAt: last.uuid }
})

const startSession = Effect.fnUntraced(function* (
  sdk: ClaudeSdk,
  command: string,
  { folder, thread, skills, report, turnChanged, workingChanged }: SessionStart,
  makePolicy: () => SessionPolicy,
  copy?: SessionCopy,
) {
  const policy = makePolicy()
  const prompts = yield* Queue.unbounded<SDKUserMessage>()
  const requests = yield* Queue.unbounded<Input>()
  const waiting = waitingRequests(requests)
  const runPromise = yield* FiberSet.makeRuntimePromise()

  const ask = (toolName: string, input: ToolInput, requestId: string) => {
    const part = requestOf(requestId, toolName, input)

    return Effect.gen(function* () {
      const answered = yield* Deferred.make<PermissionResult>()
      yield* waiting.ask(part, (settled) =>
        Deferred.succeed(
          answered,
          settled === null ? unanswered : permissionResult(settled, input),
        ).pipe(Effect.asVoid),
      )

      return yield* Deferred.await(answered)
    }).pipe(
      Effect.onInterrupt(() =>
        Effect.flatMap(waiting.expire(part), (expired) =>
          expired ? Queue.offer(requests, Input.Expired({ requestId })) : Effect.void,
        ),
      ),
    )
  }

  const saved = yield* lookedUp(() => sdk.getSessionInfo(thread, { dir: folder }))
  const copies = saved === undefined && copy !== undefined

  let untold = copies ? copy.instructions : null

  const opened = copies
    ? { sessionId: thread, ...(yield* copyOptions(sdk, folder, copy)) }
    : saved === undefined
      ? { sessionId: thread }
      : { resume: thread }

  const canUseTool: CanUseTool = (toolName, input, { toolUseID, signal, mcpServer }) =>
    policy.approves(toolName, mcpServer)
      ? Promise.resolve({ behavior: "allow", updatedInput: input })
      : runPromise(
          ask(
            toolName,
            Option.getOrElse(decodeToolInput(input), () => ({})),
            toolUseID,
          ),
          { signal },
        )

  const { session } = yield* startClaude(
    sdk,
    command,
    folder,
    Stream.toAsyncIterable(Stream.fromQueue(prompts)),
    canUseTool,
    {
      ...policy,
      options: {
        ...opened,
        ...policy.options,
        includePartialMessages: true,
        env: { ...process.env, CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: "1" },
        allowDangerouslySkipPermissions: true,
        ...pluginOptions(skills),
      },
    },
  )

  let background = noBackgroundTasks
  let shown = backgroundActivity(background)
  let stampsAnswers = false

  const show = (activity: AgentStatusesChanged) =>
    Effect.suspend(() => {
      if (sameActivity(activity, shown)) return Effect.void

      shown = activity

      return workingChanged(backgroundActivityOf(activity) !== null).pipe(
        Effect.andThen(report(activity)),
      )
    })

  const follow = (message: SDKMessage) =>
    Effect.flatMap(DateTime.now, (now) => {
      const tracked = trackBackgroundTasks(background, message, now)
      background = tracked.tasks
      stampsAnswers ||= isStamped(message)

      const inputs = [
        stampsAnswers && isWakeResult(message)
          ? Input.WakeEnded({ result: message })
          : Input.Message({ message }),
        ...(tracked.ended === null ? [] : [Input.BackgroundWorkEnded(tracked.ended)]),
      ]

      return show(backgroundActivity(background)).pipe(Effect.as(inputs))
    })

  const turns = yield* runTurns({
    harness: "Claude Code",
    machine,
    events: Stream.fromAsyncIterable(session, (cause) => cause).pipe(
      Stream.tap((message) =>
        isFailure(message)
          ? warn(
              "Claude Code ended a Turn with an error",
              message.subtype === "success" ? message.result : message.errors.join("\n"),
            )
          : Effect.void,
      ),
      Stream.mapEffect(follow),
      Stream.flattenIterable,
      Stream.ensuring(show(backgroundActivity(noBackgroundTasks))),
      Stream.merge(Stream.fromQueue(requests), { haltStrategy: "left" }),
    ),
    report,
    turnChanged,
    cancel: () => Effect.map(interruptAll(session), (steers) => ({ steers, others: [] })),
    withdraw: waiting.withdraw,
  })

  yield* Effect.addFinalizer(() =>
    waiting.size === 0
      ? Effect.void
      : interruptAll(session).pipe(Effect.timeoutOption("1 second"), Effect.asVoid),
  )

  const commands = Effect.tryPromise(() => session.supportedCommands()).pipe(
    Effect.map(agentCommands),
    failure("Claude Code didn't list its commands. Try again."),
  )

  const offered = commands.pipe(Effect.orElseSucceed((): ReadonlyArray<AgentCommand> => []))

  return {
    fresh: saved === undefined && !copies,
    closed: turns.closed,
    stopped: turns.stopped,
    runningTurn: Effect.sync(() => {
      const running = turns.current()

      return running === null ? null : { id: running.turn.id, mark: running.firstEntry }
    }),
    configure: Effect.fnUntraced(function* ({ model, effort, permissionMode }) {
      const effortLevel = yield* Schema.decodeUnknownEffect(EffortLevel)(effort).pipe(
        Effect.mapError(() => couldNotSwitch("Claude Code", "effort")),
      )

      yield* control("model", () => session.setModel(model ?? undefined))
      yield* control("effort", () => session.applyFlagSettings({ effortLevel }))

      if (permissionMode !== null)
        yield* control("Permission mode", () => session.setPermissionMode(permissionMode))
    }),
    startTurn: Effect.fnUntraced(function* (turnId: string, sent: DeliveredTurn) {
      const listed = yield* offered
      const uuid = randomUUID()
      yield* turns.begin(turnId, withContextOf(sent))
      yield* turns.offer(Input.MessageSent({ uuid }))

      const told =
        untold === null
          ? sent
          : {
              ...sent,
              prompt: {
                ...sent.prompt,
                blocks: [...sent.prompt.blocks, block("glass_side_chat", [untold])],
              },
            }

      untold = null

      return yield* Queue.offer(prompts, {
        ...userMessage(told, claudeTexts(told.prompt, listed)),
        uuid,
      }).pipe(Effect.as("taken" as const))
    }),
    steer: Effect.fnUntraced(function* (sent: DeliveredMessage) {
      if (invokesSkill(sent.prompt, yield* offered)) return yield* skillWaitsForNextTurn

      const uuid = randomUUID()

      if (!(yield* turns.steer({ ...sent, id: uuid }))) return yield* notRunning

      return yield* Queue.offer(prompts, { ...userMessage(sent), uuid, priority: "next" }).pipe(
        Effect.asVoid,
      )
    }),
    stopTurn: turns.stop,
    stopBackgroundTask: (taskId) =>
      Effect.tryPromise(() => session.stopTask(taskId)).pipe(
        Effect.tapError((cause) => warn("Claude Code refused to stop a background task", cause)),
        Effect.mapError(
          () => new HostThreadError({ message: "Claude Code couldn't stop that task. Try again." }),
        ),
      ),
    answer: waiting.answerWhile(turns.isRunning),
    commands,
  } satisfies HarnessSession
})

export const claudeAdapter = (command: string, sdk: ClaudeSdk = liveSdk): HarnessAdapter => ({
  models: Effect.gen(function* () {
    const { models } = yield* startClaudeForDiscovery(sdk, command, homedir(), {
      settingSources: ["user"],
    })

    const defaultModelEntry = models.find((model) => model.value === "default")
    const others = models.filter((model) => model !== defaultModelEntry)

    const resolved = others.find(
      (model) =>
        defaultModelEntry?.resolvedModel !== undefined &&
        model.resolvedModel === defaultModelEntry.resolvedModel,
    )

    return new AgentModels({
      defaultModel:
        defaultModelEntry === undefined
          ? null
          : {
              ...toModel(defaultModelEntry),
              name: modelName(resolved ?? defaultModelEntry),
            },
      models: others.filter((model) => !isOlder(model)).map(toModel),
    })
  }),

  commands: (folder, skills) =>
    startClaudeForDiscovery(sdk, command, folder, pluginOptions(skills)).pipe(
      Effect.map(({ commands }) => agentCommands(commands)),
    ),

  start: (options) =>
    startSession(
      sdk,
      command,
      options,
      () => threadPolicy(options.tools, options.instructions),
      options.copy,
    ),

  startReview: (options) => startSession(sdk, command, options, () => reviewPolicy(options.review)),
})
