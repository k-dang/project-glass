import { assert, it } from "@effect/vitest"
import type {
  CanUseTool,
  McpServerConfig,
  McpServerProvenance,
  Options,
  SDKMessage,
  SDKUserMessage,
  SpawnedProcess,
} from "@anthropic-ai/claude-agent-sdk"
import {
  applyTranscriptUpdate,
  BackgroundReplyPart,
  emptyTranscript,
  SteerPart,
  TextPart,
  TurnDone,
  type TurnPart,
  TurnStopped,
} from "@glass/contracts"
import {
  type Cause,
  DateTime,
  Deferred,
  Effect,
  Fiber,
  Predicate,
  Queue,
  Redacted,
  Stream,
} from "effect"
import { isRunning } from "../../test/agentHostProcesses"
import { eventually } from "../../test/eventually"
import { sdkMessage } from "../../test/sdkMessage"
import { claudeAdapter, type ClaudeQuery } from "./claudeAdapter"
import type { RunningTurn } from "./adapter"
import type { HostEvent } from "./protocol"
import { threadInstructions } from "./threadInstructions"
import { asWritten } from "../prompt"

const idleQuery = (overrides: Partial<ClaudeQuery> = {}): ClaudeQuery => ({
  [Symbol.asyncIterator]: () => Stream.toAsyncIterable(Stream.never)[Symbol.asyncIterator](),
  initializationResult: async () => ({ models: [], commands: [] }),
  close: () => {},
  setModel: async () => {},
  setPermissionMode: async () => {},
  applyFlagSettings: async () => {},
  interrupt: async () => undefined,
  stopTask: async () => {},
  setMcpServers: async () => ({ added: [], removed: [], errors: {} }),
  supportedCommands: async () => [],
  ...overrides,
})

const tools = { url: "http://127.0.0.1:9/mcp", bearer: Redacted.make("thread-bearer-sentinel") }

const startThread = (
  query: (options: Options | undefined) => ClaudeQuery,
  {
    report = () => Effect.succeed(false),
  }: {
    report?: (event: HostEvent) => Effect.Effect<boolean>
  } = {},
) =>
  claudeAdapter("claude-test", {
    query: ({ options }) => query(options),
    getSessionInfo: async () => undefined,
    getSessionMessages: async () => [],
  }).start({
    folder: "checkout",
    thread: "new",
    tools,
    instructions: threadInstructions,
    skills: [],
    report,
    turnChanged: () => Effect.void,
    workingChanged: () => Effect.void,
  })

const delivered = (text: string) => ({
  message: text,
  images: [],
  context: null,
  prompt: asWritten(text),
})

const promptEntry = (uuid: string) => ({ type: "user" as const, uuid, content: "Question" })

const replyEntry = (uuid: string) => ({ type: "assistant" as const, uuid, content: [] })

const secondTurn = { id: "turn-2", mark: "asked-2" }

const throughFirst = [promptEntry("asked-1"), replyEntry("replied-1")]

const throughSecond = [...throughFirst, promptEntry("asked-2"), replyEntry("replied-2")]

for (const { when, running, lookups, resumeSessionAt, leftOut } of [
  {
    when: "to its end while the Thread rests",
    running: null,
    lookups: [{ saved: [...throughFirst, promptEntry("interrupted-1")], next: null }],
    resumeSessionAt: "interrupted-1",
    leftOut: null,
  },
  {
    when: "without the Turn that runs all along",
    running: secondTurn,
    lookups: [{ saved: throughSecond, next: secondTurn }],
    resumeSessionAt: "replied-1",
    leftOut: "turn-2",
  },
  {
    when: "without a running Turn whose message isn't saved yet",
    running: { id: "turn-2", mark: null },
    lookups: [{ saved: throughFirst, next: { id: "turn-2", mark: null } }],
    resumeSessionAt: "replied-1",
    leftOut: "turn-2",
  },
  {
    when: "without a Turn that starts during the copy",
    running: null,
    lookups: [
      { saved: throughSecond, next: secondTurn },
      { saved: throughSecond, next: secondTurn },
    ],
    resumeSessionAt: "replied-1",
    leftOut: "turn-2",
  },
  {
    when: "with all of a Turn that ends during the copy",
    running: secondTurn,
    lookups: [
      { saved: [...throughFirst, promptEntry("asked-2")], next: null },
      { saved: throughSecond, next: null },
    ],
    resumeSessionAt: "replied-2",
    leftOut: null,
  },
  {
    when: "with a Turn that ends during the copy, but not the next one",
    running: secondTurn,
    lookups: [
      {
        saved: [...throughFirst, promptEntry("asked-2")],
        next: { id: "turn-3", mark: "asked-3" },
      },
      {
        saved: [...throughSecond, promptEntry("asked-3")],
        next: { id: "turn-3", mark: "asked-3" },
      },
    ],
    resumeSessionAt: "replied-2",
    leftOut: "turn-3",
  },
  {
    when: "without a Turn that a background task just started",
    running: null,
    lookups: [
      {
        saved: [
          ...throughFirst,
          { ...promptEntry("woken"), content: "<task-notification>\nDone\n</task-notification>" },
        ],
        next: null,
      },
    ],
    resumeSessionAt: "replied-1",
    leftOut: null,
  },
])
  it.live(`starts a side chat from a copy of its Thread's session, ${when}`, () =>
    Effect.gen(function* () {
      const launched: Array<Options | undefined> = []
      let prompts: AsyncIterator<SDKUserMessage> | undefined
      const left = [...lookups]
      const leavesOut: Array<string | null> = []
      let beside: RunningTurn | null = running

      const session = yield* claudeAdapter("claude-test", {
        query: ({ prompt, options }) => {
          launched.push(options)

          if (!Predicate.isString(prompt)) prompts = prompt[Symbol.asyncIterator]()

          return idleQuery()
        },
        getSessionInfo: async () => undefined,
        getSessionMessages: async () => {
          const lookup = left.shift()

          if (lookup === undefined) assert.fail("Looked the session up once too often")
          beside = lookup.next

          return lookup.saved.map(({ type, uuid, content }) => ({
            type,
            uuid,
            session_id: "original",
            message: { content },
            parent_tool_use_id: null,
            parent_agent_id: null,
          }))
        },
      }).start({
        folder: "checkout",
        thread: "new",
        tools,
        instructions: "instructions",
        copy: {
          thread: "original",
          runningTurn: Effect.sync(() => beside),
          leavesOut: (turnId) => Effect.sync(() => void leavesOut.push(turnId)),
          instructions: "You are a side chat.",
        },
        skills: [],
        report: () => Effect.succeed(false),
        turnChanged: () => Effect.void,
        workingChanged: () => Effect.void,
      })

      const sentText = Effect.promise(async () =>
        JSON.stringify((await prompts?.next())?.value?.message.content),
      )

      yield* session.startTurn("turn-1", delivered("What did we decide?"))

      assert.deepInclude(launched[0], { sessionId: "new", resume: "original", forkSession: true })
      assert.equal(launched[0]?.resumeSessionAt, resumeSessionAt)
      assert.deepStrictEqual(leavesOut, [leftOut])
      assert.lengthOf(left, 0)
      assert.match(yield* sentText, /What did we decide\?.*You are a side chat\./)
    }).pipe(Effect.scoped),
  )

it.live("says Claude Code isn't installed when the SDK can't find it, and closes the query", () =>
  Effect.gen(function* () {
    let closed = false

    const failed = yield* startThread(() =>
      idleQuery({
        initializationResult: async () => {
          throw new ReferenceError("Claude Code native binary not found at nowhere-claude")
        },
        close: () => {
          closed = true
        },
      }),
    ).pipe(Effect.scoped, Effect.flip)

    assert.equal(
      failed.message,
      "Claude Code isn't installed. Install it, or set its command in Settings.",
    )
    assert.isTrue(closed)
  }),
)

const runScript = (options: Options | undefined, script: string) =>
  options?.spawnClaudeCodeProcess?.({
    command: process.execPath,
    args: ["-e", script],
    env: process.env,
    signal: new AbortController().signal,
  })

const exitsSoonAfterClose = "process.stdin.on('end', () => setTimeout(process.exit, 300)).resume()"

it.live("a Thread has stopped only when its Claude Code process has exited", () =>
  Effect.gen(function* () {
    let claude: SpawnedProcess | undefined

    yield* startThread((options) => {
      claude = runScript(options, exitsSoonAfterClose)

      return idleQuery({ close: () => claude?.stdin.end() })
    }).pipe(Effect.scoped)

    assert.equal(claude?.exitCode, 0)
  }),
)

it.live("stopping a Thread while it starts waits for its Claude Code process too", () =>
  Effect.gen(function* () {
    let claude: SpawnedProcess | undefined
    const initializing = yield* Deferred.make<void>()

    const starting = yield* startThread((options) => {
      claude = runScript(options, exitsSoonAfterClose)

      return idleQuery({
        initializationResult: () => {
          Deferred.doneUnsafe(initializing, Effect.void)

          return new Promise(() => {})
        },
        close: () => claude?.stdin.end(),
      })
    }).pipe(Effect.scoped, Effect.forkChild)

    yield* Deferred.await(initializing)
    yield* Fiber.interrupt(starting)

    assert.equal(claude?.exitCode, 0)
  }),
)

it.live.runIf(process.platform === "win32")(
  "ends a Claude Code process that won't exit by itself, with the commands it runs",
  () =>
    Effect.gen(function* () {
      let commandPid = 0

      yield* startThread((options) => {
        const claude = runScript(
          options,
          `
            const { spawn } = require("node:child_process")
            const wait = "setInterval(() => {}, 1000)"
            console.log(spawn(process.execPath, ["-e", wait], { detached: true, stdio: "ignore" }).pid)
            eval(wait)
          `,
        )

        return idleQuery({
          initializationResult: async () => {
            for await (const printed of claude?.stdout ?? []) {
              commandPid = Number(printed)
              break
            }

            return { models: [], commands: [] }
          },
        })
      }).pipe(Effect.scoped)

      assert.isAbove(commandPid, 0)
      assert.isFalse(isRunning(commandPid))
    }),
)

it.live(
  "adds a Thread's Glass tools server only after Claude Code starts, keeping its bearer off the command line",
  () =>
    Effect.gen(function* () {
      const started: Array<Options> = []
      const added: Array<Record<string, McpServerConfig>> = []
      const modes: Array<string> = []
      const order: Array<string> = []

      const query = (options: Options | undefined) => {
        if (options !== undefined) started.push(options)

        return idleQuery({
          initializationResult: async () => {
            await Promise.resolve()
            order.push("initialized")

            return { models: [], commands: [] }
          },
          setPermissionMode: async (mode) => {
            modes.push(mode)
          },
          setMcpServers: async (servers) => {
            order.push("connected")
            added.push(servers)

            return { added: Object.keys(servers), removed: [], errors: {} }
          },
        })
      }

      const session = yield* startThread(query)
      yield* session.configure({ model: null, effort: null, permissionMode: "default" })
      yield* session.configure({ model: null, effort: null, permissionMode: "bypassPermissions" })
      assert.notInclude(JSON.stringify(started), Redacted.value(tools.bearer))
      assert.deepStrictEqual(order, ["initialized", "connected"])
      assert.deepStrictEqual(modes, ["default", "bypassPermissions"])

      assert.lengthOf(started, 1)
      const [startup] = started
      assert.isDefined(startup)
      assert.isUndefined(startup.mcpServers)
      assert.isUndefined(startup.permissionMode)
      assert.isTrue(startup.allowDangerouslySkipPermissions)
      assert.isUndefined(startup.allowedTools)
      assert.deepStrictEqual(startup.systemPrompt, {
        type: "preset",
        preset: "claude_code",
        append: threadInstructions,
      })
      assert.sameMembers(startup.disallowedTools ?? [], [
        "CronCreate",
        "CronDelete",
        "CronList",
        "ScheduleWakeup",
        "RemoteTrigger",
      ])

      assert.deepStrictEqual(added, [
        {
          glass_tools: {
            type: "http",
            url: tools.url,
            headers: { authorization: "Bearer thread-bearer-sentinel" },
          },
        },
      ])
    }).pipe(Effect.scoped),
)

for (const connected of [true, false])
  it.live(`limits automatic approvals to a Thread's own tools (connected: ${connected})`, () =>
    Effect.gen(function* () {
      const given: Array<CanUseTool> = []
      const asked: Array<string> = []
      const approved: Array<string> = []

      const session = yield* startThread(
        (options) => {
          if (options?.canUseTool !== undefined) given.push(options.canUseTool)

          return idleQuery({
            setMcpServers: async () =>
              connected
                ? { added: ["glass_tools"], removed: [], errors: {} }
                : { added: [], removed: [], errors: { glass_tools: "unavailable" } },
          })
        },
        {
          report: (event) =>
            Effect.sync(() => {
              if (
                Predicate.isTagged(event, "PartSet") &&
                Predicate.isTagged(event.part, "PermissionRequest")
              )
                asked.push(event.part.requestId)

              return false
            }),
        },
      )

      yield* session.startTurn("turn-1", delivered("Use the tools"))

      const [canUseTool] = given
      assert.isDefined(canUseTool)

      const call = (toolUseID: string, served: { mcpServer?: McpServerProvenance }) => {
        void canUseTool(
          "mcp__glass__x__run",
          {},
          { signal: new AbortController().signal, toolUseID, requestId: toolUseID, ...served },
        ).then(
          (result) => {
            if (result?.behavior === "allow") approved.push(toolUseID)
          },
          () => {},
        )
      }

      call("glass", { mcpServer: { name: "glass", source: "sdk" } })
      call("glass-tools", { mcpServer: { name: "glass_tools", source: "dynamic" } })
      call("look-alike", { mcpServer: { name: "glass__x", source: "project" } })
      call("configured-glass-tools", { mcpServer: { name: "glass_tools", source: "project" } })
      call("unknown-server", {})

      yield* eventually(Effect.sync(() => assert.equal(approved.length + asked.length, 5)))
      assert.deepStrictEqual(approved, connected ? ["glass-tools"] : [])
      assert.sameMembers(asked, [
        "glass",
        ...(connected ? [] : ["glass-tools"]),
        "look-alike",
        "configured-glass-tools",
        "unknown-server",
      ])
    }).pipe(Effect.scoped),
  )

it.live("interrupts a pending tool request before closing the Claude Code session", () =>
  Effect.gen(function* () {
    const calls: Array<string> = []
    const asked = yield* Deferred.make<void>()
    const given: Array<CanUseTool> = []

    yield* Effect.gen(function* () {
      const session = yield* startThread(
        (options) => {
          if (options?.canUseTool !== undefined) given.push(options.canUseTool)

          return idleQuery({
            interrupt: async () => {
              calls.push("interrupt")
            },
            close: () => calls.push("close"),
          })
        },
        {
          report: (event) =>
            Predicate.isTagged(event, "PartSet") &&
            Predicate.isTagged(event.part, "PermissionRequest")
              ? Deferred.succeed(asked, undefined).pipe(Effect.as(false))
              : Effect.succeed(false),
        },
      )

      yield* session.startTurn("turn", delivered("Use a tool"))
      const [canUseTool] = given
      assert.isDefined(canUseTool)
      void canUseTool(
        "Bash",
        {},
        {
          signal: new AbortController().signal,
          toolUseID: "tool",
          requestId: "tool",
        },
      ).catch(() => {})
      yield* Deferred.await(asked)
    }).pipe(Effect.scoped)

    assert.deepStrictEqual(calls, ["interrupt", "close"])
  }),
)

const stoppableTurn = Effect.fnUntraced(function* () {
  const messages = yield* Queue.unbounded<SDKMessage, Cause.Done>()
  const ended = yield* Deferred.make<void>()
  const events: Array<HostEvent> = []
  const cancelled: Array<string> = []
  let prompts: AsyncIterator<SDKUserMessage> | undefined
  let canUseTool: CanUseTool | undefined
  let receipt = Promise.resolve()

  const interrupt = async () => {
    await receipt

    return { cancelled }
  }

  const query = idleQuery({
    [Symbol.asyncIterator]: () =>
      Stream.toAsyncIterable(Stream.fromQueue(messages))[Symbol.asyncIterator](),
    // SAFETY: Claude Code's interrupt answers with the queued messages it cancelled, which the SDK's types leave out.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- See SAFETY above.
    interrupt: interrupt as unknown as ClaudeQuery["interrupt"],
  })

  const session = yield* claudeAdapter("claude-test", {
    query: ({ prompt, options }) => {
      canUseTool = options?.canUseTool

      if (!Predicate.isString(prompt)) prompts = prompt[Symbol.asyncIterator]()

      return query
    },
    getSessionInfo: async () => undefined,
    getSessionMessages: async () => [],
  }).start({
    folder: "checkout",
    thread: "new",
    tools,
    instructions: threadInstructions,
    skills: [],
    turnChanged: () => Effect.void,
    workingChanged: () => Effect.void,
    report: (event) =>
      Effect.sync(() => events.push(event)).pipe(
        Effect.andThen(
          Predicate.isTagged(event, "TurnEnded") ? Deferred.succeed(ended, undefined) : Effect.void,
        ),
        Effect.as(false),
      ),
  })

  const sentUuid = Effect.promise(async () => (await prompts?.next())?.value?.uuid ?? "")

  yield* session.startTurn("turn-1", delivered("Build it"))
  const firstUuid = yield* sentUuid

  let shown = 0

  return {
    session,
    events,
    cancelled,
    firstUuid,
    sentUuid,
    ask: (id: string) =>
      Effect.promise(
        async () =>
          await canUseTool?.(
            "Bash",
            { command: "touch made.txt" },
            { signal: new AbortController().signal, toolUseID: id, requestId: id },
          ),
      ),
    steer: (text: string) => session.steer(delivered(text)).pipe(Effect.andThen(sentUuid)),
    holdReceipt: () => {
      const held = Promise.withResolvers<void>()
      receipt = held.promise

      return Effect.sync(() => held.resolve())
    },
    exit: Queue.end(messages).pipe(Effect.andThen(Deferred.await(ended)), Effect.as(events)),
    send: Effect.fnUntraced(function* (
      sent: ReadonlyArray<SDKMessage>,
      activity: ReadonlyArray<string>,
    ) {
      yield* Queue.offerAll(messages, sent)
      yield* eventually(
        Effect.sync(() => assert.deepStrictEqual(activityOf(events).slice(shown), activity)),
      )
      shown += activity.length
    }),
    end: Queue.offer(messages, doneResult).pipe(
      Effect.andThen(Deferred.await(ended)),
      Effect.as(events),
    ),
  }
})

const doneResult = sdkMessage({
  type: "result",
  subtype: "success",
  is_error: false,
  result: "done",
})

const system = (subtype: string, fields: Parameters<typeof sdkMessage>[0]) =>
  sdkMessage({ type: "system", subtype, ...fields })

const taskRuns = (type: string, ids: ReadonlyArray<string> = ["1"]) =>
  system("background_tasks_changed", {
    tasks: ids.map((id) => ({ task_id: id, task_type: type, description: "Trace it" })),
  })

const taskEnds = (status: string) => [
  system("task_notification", { task_id: "1", status }),
  system("background_tasks_changed", { tasks: [] }),
]

const requesting = system("status", { status: "requesting" })

const sessionIdle = system("session_state_changed", { state: "idle" })

const replies = sdkMessage({
  type: "stream_event",
  event: { type: "message_start" },
  parent_tool_use_id: null,
})

const activityOf = (events: ReadonlyArray<HostEvent>) =>
  events.flatMap((event) =>
    Predicate.isTagged(event, "AgentStatusesChanged")
      ? [event.awaitsTurn ? "awaits a Turn" : `${event.backgroundTasks.length} running`]
      : Predicate.isTagged(event, "TurnStarted") || Predicate.isTagged(event, "TurnEnded")
        ? [event._tag]
        : [],
  )

const handedBack = (events: ReadonlyArray<HostEvent>) =>
  events.flatMap((event) =>
    Predicate.isTagged(event, "TurnEnded")
      ? (event.steersNotTakenIn ?? []).map(({ message }) => message)
      : [],
  )

const shownSteers = (events: ReadonlyArray<HostEvent>) =>
  events.flatMap((event) =>
    Predicate.isTagged(event, "PartSet") && Predicate.isTagged(event.part, "Steer")
      ? [event.part.message]
      : [],
  )

it.live(
  "shows the Steers Claude Code took in before a stop and hands back those it cancelled",
  () =>
    Effect.gen(function* () {
      const turn = yield* stoppableTurn()

      yield* turn.steer("Use tabs")
      turn.cancelled.push(yield* turn.steer("Use spaces"))

      assert.isTrue(yield* turn.session.stopTurn("turn-1"))

      const events = yield* turn.end
      assert.deepStrictEqual(shownSteers(events), ["Use tabs"])
      assert.deepStrictEqual(handedBack(events), ["Use spaces"])
    }).pipe(Effect.scoped),
)

it.live("refuses a Steer once its Turn is stopping, so Glass queues it instead", () =>
  Effect.gen(function* () {
    const turn = yield* stoppableTurn()

    yield* turn.session.stopTurn("turn-1")
    const refused = yield* turn.steer("Use tabs").pipe(Effect.flip)

    assert.equal(refused._tag, "HostThreadError")
    assert.deepStrictEqual(shownSteers(yield* turn.end), [])
  }).pipe(Effect.scoped),
)

it.live(
  "shows the Steers a stopping Turn holds when Claude Code exits before the stop's receipt",
  () =>
    Effect.gen(function* () {
      const turn = yield* stoppableTurn()

      turn.cancelled.push(yield* turn.steer("Use spaces"))
      const release = turn.holdReceipt()

      const stopping = yield* turn.session.stopTurn("turn-1").pipe(Effect.forkChild)

      const exiting = yield* turn.exit.pipe(Effect.forkChild)
      yield* eventually(
        Effect.sync(() => assert.deepStrictEqual(shownSteers(turn.events), ["Use spaces"])),
      )
      yield* release
      assert.isTrue(yield* Fiber.join(stopping))

      assert.deepStrictEqual(handedBack(yield* Fiber.join(exiting)), [])
    }).pipe(Effect.scoped),
)

it.live("denies a background subagent's request once no Turn is left to answer it in", () =>
  Effect.gen(function* () {
    const turn = yield* stoppableTurn()

    const requests = () =>
      turn.events.flatMap((event) =>
        Predicate.isTagged(event, "PartSet") && Predicate.isTagged(event.part, "PermissionRequest")
          ? [`${event.part.requestId} ${event.part.status}`]
          : [],
      )

    const waiting = yield* turn.ask("waiting").pipe(Effect.forkChild)
    yield* eventually(Effect.sync(() => assert.deepStrictEqual(requests(), ["waiting waiting"])))
    yield* turn.end

    const denied = yield* Fiber.join(waiting)
    assert.equal(denied?.behavior, "deny")
    assert.include(denied?.behavior === "deny" ? denied.message : "", "turn has ended")
    assert.deepStrictEqual(yield* turn.ask("late"), denied)
    assert.deepStrictEqual(requests(), ["waiting waiting", "waiting expired"])
  }).pipe(Effect.scoped),
)

it.live("won't Steer Claude Code with a skill, which it only expands at the start of a Turn", () =>
  Effect.gen(function* () {
    const session = yield* startThread(() =>
      idleQuery({
        supportedCommands: async () => [
          { name: "greet", description: "Greets.", argumentHint: "" },
          { name: "verify", description: "The user's own.", argumentHint: "" },
          { name: "verify", description: "Verifies.", argumentHint: "", builtin: true },
        ],
      }),
    )

    yield* session.startTurn("turn-1", delivered("Begin"))

    const refused = yield* Effect.flip(session.steer(delivered("Now $greet Ada")))
    assert.equal(refused.message, "The agent can only use a skill at the start of a Turn.")
    yield* session.steer(delivered("Now $verify it"))
  }).pipe(Effect.scoped),
)

it.live("lists models and Commands without starting the MCP servers a folder names", () =>
  Effect.gen(function* () {
    const launched: Array<Options | undefined> = []

    const adapter = claudeAdapter("claude-test", {
      query: ({ options }) => {
        launched.push(options)

        return idleQuery()
      },
      getSessionInfo: async () => undefined,
      getSessionMessages: async () => [],
    })

    yield* adapter.models
    yield* adapter.commands("checkout", [])

    assert.deepStrictEqual(
      launched.map((options) => options?.strictMcpConfig),
      [true, true],
    )
  }),
)

it.live("adds a model's version to its name only when the name lacks one and its ID has one", () =>
  Effect.gen(function* () {
    const listed = [
      ["Opus", "claude-opus-5", "Opus 5"],
      ["Opus", "claude-opus-4-20250514", "Opus 4"],
      ["Opus (1M context)", "claude-opus-5-5[1m]", "Opus 5.5 (1M context)"],
      ["Opus 5.5", "claude-opus-5-5", "Opus 5.5"],
      ["Opus", undefined, "Opus"],
      ["Custom", "my-gateway/opus", "Custom"],
    ] as const

    const { models } = yield* claudeAdapter("claude-test", {
      query: () =>
        idleQuery({
          initializationResult: async () => ({
            models: listed.map(([displayName, resolvedModel], index) => ({
              value: `model-${index}`,
              displayName,
              description: "",
              ...(resolvedModel !== undefined && { resolvedModel }),
            })),
            commands: [],
          }),
        }),
      getSessionInfo: async () => undefined,
      getSessionMessages: async () => [],
    }).models

    assert.deepStrictEqual(
      models.map(({ name }) => name),
      listed.map(([, , expected]) => expected),
    )
  }),
)

it.live("leaves out the older models Claude Code marks as overflow", () =>
  Effect.gen(function* () {
    const { models } = yield* claudeAdapter("claude-test", {
      query: () =>
        idleQuery({
          initializationResult: async () => ({
            models: [
              { value: "opus", displayName: "Opus 5.6", description: "" },
              Object.assign(
                { value: "claude-opus-5-5", displayName: "Opus 5.5", description: "" },
                { overflow: true },
              ),
            ],
            commands: [],
          }),
        }),
      getSessionInfo: async () => undefined,
      getSessionMessages: async () => [],
    }).models

    assert.deepStrictEqual(
      models.map(({ id }) => id),
      ["opus"],
    )
  }),
)

const taskStarts = (id: string, type: string, fields: Parameters<typeof sdkMessage>[0] = {}) =>
  system("task_started", { task_id: id, task_type: type, description: `Work ${id}`, ...fields })

const taskFinishes = (id: string, status = "completed") =>
  system("task_notification", { task_id: id, status })

const causesOf = (events: ReadonlyArray<HostEvent>) =>
  events.flatMap((event) =>
    Predicate.isTagged(event, "TurnStarted") &&
    Predicate.isTagged(event.context, "BackgroundWorkEnded")
      ? event.context.work.map(({ description }) => description)
      : [],
  )

it.live("lists only the main agent's own background work as what woke it", () =>
  Effect.gen(function* () {
    const turn = yield* stoppableTurn()
    const subagents = { parent_task_id: "agent" }

    yield* turn.send(
      [
        taskStarts("agent", "local_agent", { is_backgrounded: true }),
        taskStarts("command", "local_bash", { is_backgrounded: true }),
        taskStarts("stopped", "local_bash", { is_backgrounded: true }),
        doneResult,
        taskStarts("foreground", "local_bash", { ...subagents, is_backgrounded: false }),
        taskStarts("background", "local_bash", { ...subagents, is_backgrounded: true }),
        taskStarts("nested", "local_agent", { ...subagents, is_backgrounded: true }),
        ...["foreground", "background", "nested"].map((id) => taskFinishes(id)),
        taskFinishes("stopped", "stopped"),
        taskFinishes("agent"),
        taskFinishes("command", "failed"),
        replies,
      ],
      ["TurnEnded", "TurnStarted"],
    )

    assert.deepStrictEqual(causesOf(turn.events), ["subagent: Work agent", "Work command"])
  }).pipe(Effect.scoped),
)

const reply = (uuid: string) =>
  sdkMessage({ type: "assistant", parent_tool_use_id: null, uuid, message: { content: [] } })

it.live("names its running Turn together with that Turn's first entry in the session", () =>
  Effect.gen(function* () {
    const turn = yield* stoppableTurn()
    const { runningTurn } = turn.session

    yield* turn.send([taskStarts("command", "local_bash", { is_backgrounded: true })], [])
    assert.deepStrictEqual(yield* runningTurn, { id: "turn-1", mark: turn.firstUuid })

    yield* turn.send([reply("replied-1"), doneResult], ["TurnEnded"])
    assert.isNull(yield* runningTurn)

    yield* turn.send([taskFinishes("command"), reply("own-1"), reply("own-2")], ["TurnStarted"])

    const [own] = turn.events.flatMap((event) =>
      Predicate.isTagged(event, "TurnStarted") ? [event.turnId] : [],
    )

    assert.isDefined(own)

    yield* eventually(
      Effect.map(runningTurn, (running) =>
        assert.deepStrictEqual(running, { id: own, mark: "own-1" }),
      ),
    )
  }).pipe(Effect.scoped),
)

const says = (text: string) => [
  sdkMessage({
    type: "stream_event",
    parent_tool_use_id: null,
    event: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  }),
  sdkMessage({
    type: "stream_event",
    parent_tool_use_id: null,
    event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
  }),
]

const runStarts = (...uuids: ReadonlyArray<string>) => system("init", { user_message_uuids: uuids })

const runEnds = (fields: Parameters<typeof sdkMessage>[0]) =>
  sdkMessage({
    type: "result",
    subtype: "success",
    is_error: false,
    num_turns: 1,
    result: "",
    ...fields,
  })

const wakeEnds = (fields: Parameters<typeof sdkMessage>[0] = {}) =>
  runEnds({ origin: { kind: "task-notification" }, ...fields })

const wakeReplies = [replies, ...says("PONG")]

const messageDuringWake = Effect.fnUntraced(function* (
  stampsAnswers: boolean,
  sent = delivered("Say PROMPTED"),
) {
  const turn = yield* stoppableTurn()

  yield* turn.send(
    [
      ...(stampsAnswers ? [runStarts("prompt-1")] : []),
      taskStarts("command", "local_bash", { is_backgrounded: true }),
      doneResult,
      taskFinishes("command"),
    ],
    ["TurnEnded"],
  )
  yield* turn.session.startTurn("turn-2", sent)

  return {
    ...turn,
    message: yield* turn.sentUuid,
    second: () =>
      turn.events.reduce(applyTranscriptUpdate, {
        ...emptyTranscript,
        turns: [
          {
            id: "turn-2",
            message: "Say PROMPTED",
            images: [],
            context: null,
            feedback: [],
            sentAt: DateTime.makeUnsafe(0),
            ended: null,
            parts: [],
          },
        ],
      }).turns[0],
  }
})

const pong = TextPart.make({ text: "PONG" })

const prompted = TextPart.make({ text: "PROMPTED" })

const backgroundReply = (
  partCount: number,
  { of = "command", failure = null }: { of?: string; failure?: string | null } = {},
) =>
  BackgroundReplyPart.make({
    partCount,
    work: [{ kind: "command", description: `Work ${of}`, outcome: "completed" }],
    failure,
  })

it.live("keeps a resumed session's report of lost background work from ending the Turn", () =>
  Effect.gen(function* () {
    const turn = yield* stoppableTurn()

    yield* turn.send(
      [
        taskFinishes("lost", "stopped"),
        wakeEnds({ num_turns: 0 }),
        replies,
        doneResult,
        sessionIdle,
      ],
      ["TurnEnded"],
    )
  }).pipe(Effect.scoped),
)

it.live.each<{
  readonly when: string
  readonly sent: (message: string) => ReadonlyArray<SDKMessage>
  readonly parts: ReadonlyArray<TurnPart>
}>([
  {
    when: "its own run follows the wake's",
    sent: (message) => [
      ...wakeReplies,
      wakeEnds(),
      runStarts(message),
      replies,
      ...says("PROMPTED"),
      runEnds({ user_message_uuids: [message] }),
    ],
    parts: [pong, backgroundReply(1), prompted],
  },
  {
    when: "the wake's run took it in",
    sent: (message) => [
      ...wakeReplies,
      runStarts(message),
      replies,
      ...says("PROMPTED"),
      wakeEnds({ user_message_uuids: [message] }),
    ],
    parts: [pong, backgroundReply(1), prompted],
  },
  {
    when: "the wake failed",
    sent: (message) => [
      wakeEnds({ is_error: true, result: "overloaded" }),
      runStarts(message),
      ...says("PROMPTED"),
      runEnds({ user_message_uuids: [message] }),
    ],
    parts: [
      backgroundReply(0, { failure: "Claude Code stopped with an error: overloaded" }),
      prompted,
    ],
  },
  {
    when: "a second wake that fails comes first too",
    sent: (message) => [
      taskStarts("later", "local_bash", { is_backgrounded: true }),
      ...wakeReplies,
      taskFinishes("later"),
      wakeEnds(),
      ...says("AGAIN"),
      wakeEnds({ is_error: true, result: "overloaded" }),
      runStarts(message),
      ...says("PROMPTED"),
      runEnds({ user_message_uuids: [message] }),
    ],
    parts: [
      pong,
      backgroundReply(1),
      TextPart.make({ text: "AGAIN" }),
      backgroundReply(1, {
        of: "later",
        failure: "Claude Code stopped with an error: overloaded",
      }),
      prompted,
    ],
  },
  {
    when: "Claude Code goes idle without answering it",
    sent: () => [...wakeReplies, wakeEnds(), sessionIdle],
    parts: [pong, backgroundReply(1)],
  },
])("ends a message's Turn once when $when", ({ sent, parts }) =>
  Effect.gen(function* () {
    const turn = yield* messageDuringWake(true)

    yield* turn.send([...sent(turn.message), taskRuns("local_bash")], ["TurnEnded", "1 running"])

    assert.deepStrictEqual(turn.second()?.parts, parts)
    assert.deepStrictEqual(turn.second()?.ended?.ending, TurnDone.make({}))
  }).pipe(Effect.scoped),
)

it.live("waits for the answer to Feedback notes sent without a message during the wake", () =>
  Effect.gen(function* () {
    const turn = yield* messageDuringWake(true, {
      ...delivered(""),
      prompt: asWritten("Say PROMPTED"),
    })

    yield* turn.send(
      [
        ...wakeReplies,
        wakeEnds(),
        runStarts(turn.message),
        ...says("PROMPTED"),
        runEnds({ user_message_uuids: [turn.message] }),
      ],
      ["TurnEnded"],
    )

    assert.deepStrictEqual(turn.second()?.parts, [pong, backgroundReply(1), prompted])
  }).pipe(Effect.scoped),
)

it.live("ends a message's Turn on the wake's result when the session never stamped an answer", () =>
  Effect.gen(function* () {
    const turn = yield* messageDuringWake(false)

    yield* turn.send([...wakeReplies, wakeEnds()], ["TurnEnded"])
  }).pipe(Effect.scoped),
)

it.live("shows a Steer sent during the wake after the wake's reply", () =>
  Effect.gen(function* () {
    const turn = yield* messageDuringWake(true)
    const steer = yield* turn.steer("Say STEERED")

    yield* turn.send(
      [
        ...wakeReplies,
        wakeEnds(),
        runStarts(turn.message, steer),
        ...says("PROMPTED"),
        runEnds({ user_message_uuids: [turn.message, steer] }),
      ],
      ["TurnEnded"],
    )

    assert.deepStrictEqual(turn.second()?.parts, [
      pong,
      backgroundReply(1),
      SteerPart.make({ message: "Say STEERED", images: [], context: null }),
      prompted,
    ])
  }).pipe(Effect.scoped),
)

it.live("waits for the message's own run when the wake took in only a Steer", () =>
  Effect.gen(function* () {
    const turn = yield* messageDuringWake(true)
    const steer = yield* turn.steer("Say STEERED")

    yield* turn.send(
      [
        ...wakeReplies,
        runStarts(steer),
        ...says("STEERED"),
        wakeEnds({ user_message_uuids: [steer] }),
        runStarts(turn.message),
        ...says("PROMPTED"),
        runEnds({ user_message_uuids: [turn.message] }),
        taskRuns("local_bash"),
      ],
      ["TurnEnded", "1 running"],
    )

    assert.deepStrictEqual(turn.second()?.parts, [
      pong,
      backgroundReply(1),
      SteerPart.make({ message: "Say STEERED", images: [], context: null }),
      TextPart.make({ text: "STEERED" }),
      prompted,
    ])
  }).pipe(Effect.scoped),
)

it.live.each<{
  readonly when: string
  readonly before: ReadonlyArray<SDKMessage>
  readonly last: SDKMessage
}>([
  {
    when: "the wake's interrupted result",
    before: wakeReplies,
    last: wakeEnds({ is_error: true }),
  },
  {
    when: "idle, when the wake's run was over",
    before: [...wakeReplies, wakeEnds()],
    last: sessionIdle,
  },
  {
    when: "idle, after a report of lost work",
    before: [wakeEnds({ num_turns: 0 })],
    last: sessionIdle,
  },
])("ends a message's Turn stopped during the wake on $when", ({ before, last }) =>
  Effect.gen(function* () {
    const turn = yield* messageDuringWake(true)

    yield* turn.send(before, [])
    yield* turn.session.stopTurn("turn-2")
    yield* turn.send([last], ["TurnEnded"])

    assert.deepStrictEqual(turn.second()?.ended?.ending, TurnStopped.make({}))
  }).pipe(Effect.scoped),
)

it.live("fails a message's Turn when Claude Code exits after the wake's result", () =>
  Effect.gen(function* () {
    const turn = yield* messageDuringWake(true)

    yield* turn.send([...wakeReplies, wakeEnds()], [])
    yield* turn.exit
    yield* turn.send([], ["TurnEnded"])

    assert.isTrue(Predicate.isTagged(turn.second()?.ended?.ending, "Failed"))
  }).pipe(Effect.scoped),
)

it.live("awaits a Turn from when the last background task ends until its Turn ends", () =>
  Effect.gen(function* () {
    const turn = yield* stoppableTurn()

    yield* turn.send([taskRuns("local_agent"), doneResult], ["1 running", "TurnEnded"])
    yield* turn.send([...taskEnds("completed"), requesting], ["awaits a Turn"])
    yield* turn.send([replies], ["TurnStarted"])
    yield* turn.send([doneResult], ["0 running", "TurnEnded"])
  }).pipe(Effect.scoped),
)

it.live("awaits a Turn when one command ends while another still runs", () =>
  Effect.gen(function* () {
    const turn = yield* stoppableTurn()

    yield* turn.send(
      [taskRuns("local_bash", ["server", "tests"]), doneResult],
      ["2 running", "TurnEnded"],
    )
    yield* turn.send([taskFinishes("tests"), requesting], ["awaits a Turn"])
    yield* turn.send([taskRuns("local_bash", ["server"]), replies], ["TurnStarted"])
    yield* turn.send([doneResult], ["1 running", "TurnEnded"])
  }).pipe(Effect.scoped),
)

it.live("awaits the next Turn when a background task ends too late for the running one", () =>
  Effect.gen(function* () {
    const turn = yield* stoppableTurn()

    yield* turn.send([taskRuns("local_agent"), requesting], ["1 running"])
    yield* turn.send(
      [...taskEnds("completed"), replies, doneResult],
      ["awaits a Turn", "TurnEnded"],
    )
    yield* turn.send([requesting, replies], ["TurnStarted"])
    yield* turn.send([doneResult], ["0 running", "TurnEnded"])
  }).pipe(Effect.scoped),
)

it.live("awaits no Turn after a stopped command or once Claude Code goes idle", () =>
  Effect.gen(function* () {
    const turn = yield* stoppableTurn()

    yield* turn.send([taskRuns("local_bash"), doneResult], ["1 running", "TurnEnded"])
    yield* turn.send(taskEnds("stopped"), ["0 running"])
    yield* turn.send([taskRuns("local_agent")], ["1 running"])
    yield* turn.send(taskEnds("stopped"), ["awaits a Turn"])
    yield* turn.send([sessionIdle], ["0 running"])
  }).pipe(Effect.scoped),
)
