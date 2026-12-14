import {
  AgentModels,
  type HostAnswer,
  RequestNotWaiting,
  type RequestPart,
  withContextOf,
} from "@glass/contracts"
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
import type { HarnessAdapter, HarnessSession, SessionStart } from "../adapter"
import { agentImages, type DeliveredMessage, type DeliveredTurn } from "../deliveredMessage"
import {
  couldNotSwitch,
  failure,
  type GlassToolsAccess,
  HostThreadError,
  notRunning,
  type TurnSettings,
} from "../protocol"
import { settleWith } from "../requests"
import { pathInside, type WrittenSkills } from "../sentSkills"
import { GLASS_TOOLS_MCP_SERVER } from "../toolCalls"
import { runTurns } from "../turnLoop"
import {
  type CodexAppServer,
  type CodexNotInstalled,
  type CodexRequestFailed,
  type CodexStopped,
  refuseAll,
  type ServerRequestHandlers,
  startCodexAppServer,
} from "./appServer"
import {
  type Asked,
  commandApproval,
  fileChangeApproval,
  permissionsApproval,
  userInputQuestion,
} from "./codexRequests"
import {
  agentModel,
  defaultsOf,
  invokedSkill,
  modelOverrides,
  permissionOverrides,
  skillCommands,
  skillInput,
  type TurnOverrides,
} from "./codexSettings"
import { Command, Input, machine } from "./codexTurn"
import type { Model, Notification, RequestResult, ThreadStartParams, UserInput } from "./protocol"

const notInstalled = "Codex isn't installed. Install it, or set its command in Settings."

const startFailure = (error: CodexNotInstalled | CodexStopped | CodexRequestFailed) =>
  Effect.logWarning("Codex could not start", error).pipe(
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

const listModels = Effect.fnUntraced(function* (server: CodexAppServer, cwd?: string) {
  const { config } = yield* server.request("config/read", cwd === undefined ? {} : { cwd })
  const models: Array<Model> = []
  let cursor: string | null = null

  do {
    const page: RequestResult<"model/list"> = yield* server.request(
      "model/list",
      cursor === null ? {} : { cursor },
    )

    models.push(...page.data)
    cursor = page.nextCursor
  } while (cursor !== null)

  return defaultsOf(models, config)
})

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

// WARNING: The codex-resume-lost and codex-resume-archived recordings pin Codex 0.177.3's refusal messages.
const openThread = (server: CodexAppServer, opening: ThreadStartParams, saved: string | null) => {
  const fresh = server.request("thread/start", opening)

  if (saved === null) return fresh

  const resume = server.request("thread/resume", {
    ...opening,
    threadId: saved,
    excludeTurns: true,
  })

  return resume.pipe(
    Effect.catchTag("CodexRequestFailed", (error) => {
      if (error.message.startsWith(`session ${saved} is archived.`))
        return server.request("thread/unarchive", { threadId: saved }).pipe(Effect.andThen(resume))

      if (error.message.includes("no rollout found"))
        return Effect.logWarning("Codex no longer has a Thread's thread", error).pipe(
          Effect.andThen(fresh),
        )

      return Effect.fail(error)
    }),
  )
}

const waitingRequests = (inbox: Queue.Enqueue<Input>) => {
  const waiting = new Map<
    string,
    {
      readonly part: RequestPart
      readonly settle: (settled: RequestPart | null) => Effect.Effect<void>
    }
  >()

  const withdraw = (requestId: string) =>
    Effect.suspend(() => {
      const asked = waiting.get(requestId)
      waiting.delete(requestId)

      return asked === undefined ? Effect.void : asked.settle(null)
    })

  return {
    ask: <M extends keyof ServerRequestHandlers>(asked: Asked<M>) =>
      Effect.gen(function* () {
        const answered = yield* Deferred.make<ReturnType<Asked<M>["reply"]>>()

        waiting.set(asked.part.requestId, {
          part: asked.part,
          settle: (settled) => Deferred.succeed(answered, asked.reply(settled)).pipe(Effect.asVoid),
        })
        yield* Queue.offer(inbox, Input.Asked({ part: asked.part }))

        return yield* Deferred.await(answered)
      }),
    withdraw,
    withdrawAll: Effect.suspend(() =>
      Effect.forEach(Array.from(waiting.keys()), withdraw, {
        concurrency: "unbounded",
        discard: true,
      }),
    ),
    answer: Effect.fnUntraced(function* (requestId: string, answer: HostAnswer) {
      const asked = waiting.get(requestId)

      if (asked === undefined) return yield* new RequestNotWaiting()

      const settled = yield* settleWith(asked.part, answer)
      waiting.delete(requestId)
      yield* Queue.offer(inbox, Input.Answered({ requestId, answer }))
      yield* asked.settle(settled)

      return undefined
    }),
  }
}

const userInput = Effect.fnUntraced(function* (
  server: CodexAppServer,
  folder: string,
  sent: Pick<DeliveredTurn, "prompt" | "images" | "mentionedImages">,
) {
  const images: ReadonlyArray<UserInput> = agentImages(sent).map(({ mediaType, data }) => ({
    type: "image",
    url: `data:${mediaType};base64,${data}`,
  }))

  const invoked =
    invokedSkill(sent.prompt) === null
      ? null
      : yield* server.request("skills/list", { cwds: [folder] }).pipe(
          Effect.map((listed) => skillInput(sent.prompt, listed)),
          Effect.tapError((error) => Effect.logWarning("Codex didn't list its skills", error)),
          Effect.orElseSucceed(() => null),
        )

  const text: UserInput = { type: "text", text: invoked?.text ?? sent.prompt, text_elements: [] }

  return [
    text,
    ...images,
    ...(invoked === null ? [] : [{ type: "skill" as const, ...invoked.skill }]),
  ]
})

// WARNING: Codex names a thread itself on thread/start, so Glass keeps which Codex thread each Thread is, beside Codex's own saved threads.
const savedThreadFile = (codexHome: string, thread: string) => {
  const folder = join(codexHome, "glass", "threads")
  const file = pathInside(folder, thread)

  return file === null
    ? Effect.fail(new HostThreadError({ message: "Glass couldn't open this Thread on Codex." }))
    : Effect.succeed({ folder, file })
}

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
    ) =>
      Effect.gen(function* () {
        const server = yield* startCodexAppServer({ command, answer, deliver })

        const { codexHome } = yield* server.request("initialize", {
          clientInfo: { name: "glass", title: "Glass", version: "1" },
          capabilities: null,
        })

        yield* server.notify("initialized")

        return { server, codexHome }
      }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.catch(startFailure),
      )

    const savedThread = (file: string) =>
      fs.readFileString(file).pipe(
        Effect.map((saved) => saved.trim()),
        Effect.map((saved) => (saved === "" ? null : saved)),
        Effect.catchTag("PlatformError", (error) =>
          Predicate.isTagged(error.reason, "NotFound") ? Effect.succeed(null) : Effect.fail(error),
        ),
        failure("Glass couldn't look up this Thread's Codex thread. Try again."),
      )

    const startSession = Effect.fnUntraced(function* (
      { folder, thread, skills, report, turnChanged }: SessionStart,
      tools: GlassToolsAccess,
      instructions: string,
    ) {
      const scope = yield* Scope.Scope
      const inbox = yield* Queue.unbounded<Input, Cause.Done>()
      const requests = waitingRequests(inbox)
      let codexThread: string | null = null
      let codexTurn: string | null = null
      let lastCompleted: string | null = null
      let starting: { stopAsked: boolean } | null = null

      const deliver = (notification: Notification) =>
        Effect.suspend(() => {
          if (notification.params.threadId !== codexThread) return Effect.void

          if (notification.method === "turn/started") codexTurn = notification.params.turn.id

          if (notification.method === "turn/completed") {
            lastCompleted = notification.params.turn.id

            if (lastCompleted === codexTurn) codexTurn = null
          }

          return Queue.offer(inbox, Input.Notified({ notification })).pipe(Effect.asVoid)
        })

      const { server, codexHome } = yield* open(
        {
          "item/commandExecution/requestApproval": (params) =>
            requests.ask(commandApproval(randomUUID(), params)),
          "item/fileChange/requestApproval": (params) =>
            requests.ask(fileChangeApproval(randomUUID(), params)),
          "item/permissions/requestApproval": (params) =>
            requests.ask(permissionsApproval(randomUUID(), params)),
          "item/tool/requestUserInput": (params) =>
            requests.ask(userInputQuestion(randomUUID(), params)),
        },
        deliver,
      )

      yield* server.terminated.pipe(
        Effect.tapError((stopped) => Effect.logWarning("Codex stopped", stopped)),
        Effect.ignore,
        Effect.andThen(Queue.end(inbox)),
        Effect.forkIn(scope),
      )

      const kept = yield* savedThreadFile(codexHome, thread)

      const [defaults, saved] = yield* Effect.all(
        [
          listModels(server, folder).pipe(failure("Codex didn't list its models. Try again.")),
          savedThread(kept.file),
          offerSkills(server, skills).pipe(
            failure("Codex couldn't load the Thread's skills. Try again."),
          ),
        ],
        { concurrency: "unbounded" },
      )

      const opened = yield* openThread(
        server,
        { cwd: folder, config: glassToolsConfig(tools), developerInstructions: instructions },
        saved,
      ).pipe(failure("Codex couldn't open this Thread. Try again."))

      const threadId = opened.thread.id
      codexThread = threadId
      let keptThread = saved

      const keepThread = Effect.suspend(() => {
        if (keptThread === threadId) return Effect.void

        keptThread = threadId

        return fs
          .makeDirectory(kept.folder, { recursive: true })
          .pipe(
            Effect.andThen(fs.writeFileString(kept.file, threadId)),
            Effect.ignore({ log: "Warn", message: "Couldn't keep which Codex thread a Thread is" }),
          )
      })

      let overrides: TurnOverrides = {}

      const configure = (settings: TurnSettings) =>
        Effect.suspend(() => {
          const chosen = modelOverrides(settings, defaults)

          if (chosen === "model" || chosen === "effort")
            return Effect.fail(couldNotSwitch("Codex", chosen))

          overrides = { ...chosen, ...permissionOverrides(settings.permissionMode) }

          return Effect.void
        })

      yield* configure({ model: null, effort: null, permissionMode: null })

      const interrupt = (turnId: string) =>
        server
          .request("turn/interrupt", { threadId, turnId })
          .pipe(
            Effect.ignore({ log: "Warn", message: "Codex didn't stop its Turn" }),
            Effect.forkIn(scope),
            Effect.asVoid,
          )

      const turns = yield* runTurns({
        harness: "Codex",
        machine,
        events: Stream.fromQueue(inbox),
        report,
        turnChanged,
        cancel: (held) =>
          requests.withdrawAll.pipe(
            Effect.andThen(() => {
              if (codexTurn !== null) return interrupt(codexTurn)

              if (starting !== null) starting.stopAsked = true

              return Effect.void
            }),
            Effect.as({ steers: held.map(({ id }) => id), others: [] }),
          ),
        run: (codexCommand) =>
          Command.$match(codexCommand, {
            Withdraw: ({ requestIds }) =>
              Effect.forEach(requestIds, requests.withdraw, {
                concurrency: "unbounded",
                discard: true,
              }),
          }),
      })

      return {
        closed: turns.closed,
        stopped: turns.stopped,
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
            Effect.flatMap((input) =>
              server.request("turn/start", {
                threadId,
                input,
                clientUserMessageId: turnId,
                ...overrides,
              }),
            ),
            Effect.tapError((error) => Effect.logWarning("Codex refused a message", error)),
            Effect.option,
          )

          if (starting === start) starting = null

          if (Option.isNone(started))
            return yield* Queue.offer(
              inbox,
              Input.Refused({ turnId, reason: "Codex didn't accept the message. Send it again." }),
            ).pipe(Effect.asVoid)

          yield* keepThread

          const begun = started.value.turn.id

          if (begun === lastCompleted) return undefined

          codexTurn ??= begun

          if (start.stopAsked) yield* interrupt(begun)

          return undefined
        }),
        // WARNING: A Steer joins the Turn only once Codex takes it, because a Turn that ends shows every Steer it still holds.
        steer: Effect.fnUntraced(function* (sent: DeliveredMessage) {
          const steer = { ...sent, id: randomUUID() }
          const expectedTurnId = codexTurn
          const refused = new HostThreadError({ message: "Codex didn't take the message in." })

          if (expectedTurnId === null) return yield* starting === null ? notRunning : refused

          yield* userInput(server, folder, sent).pipe(
            Effect.flatMap((input) =>
              server.request("turn/steer", {
                threadId,
                expectedTurnId,
                input,
                clientUserMessageId: steer.id,
              }),
            ),
            Effect.tapError((error) => Effect.logWarning("Codex refused a Steer", error)),
            Effect.mapError(() => refused),
          )

          yield* turns.steer(steer)

          return undefined
        }),
        stopTurn: turns.stop,
        stopBackgroundTask: () =>
          Effect.fail(new HostThreadError({ message: "Codex has no background tasks to stop." })),
        answer: requests.answer,
        commands: listCommands(server, folder),
      } satisfies HarnessSession
    })

    return {
      models: Effect.gen(function* () {
        const { server } = yield* open(refuseAll)

        const { account, requiresOpenaiAuth } = yield* server
          .request("account/read", {})
          .pipe(failure("Codex didn't say whether it's signed in. Try again."))

        if (account === null && requiresOpenaiAuth)
          return yield* new HostThreadError({
            message: "Codex isn't signed in. Run codex login in a terminal.",
          })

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
        startSession(options, options.tools, options.instructions).pipe(withStartDeadline),

      startReview: () =>
        Effect.fail(
          new HostThreadError({
            message: "Codex can't run Agent reviews. Pick another Agent review engine in Settings.",
          }),
        ),
    } satisfies HarnessAdapter
  })
