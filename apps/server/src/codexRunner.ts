import { type EngineSettings, harnessDefinitions } from "@glass/contracts"
import { Deferred, Effect, type FileSystem, Predicate, Schema } from "effect"
import type { ChildProcessSpawner } from "effect/process"
import { type AgentFailure, agentFailure, runnerFailureReason } from "./agentFailure"
import { answerToolCalls, type CodexAppServerOptions, refuseAll } from "./agentHost/codex/appServer"
import {
  connectCodex,
  isSignedOut,
  listModels,
  signedOut,
  userMcpServers,
} from "./agentHost/codex/codexConnection"
import { modelOverrides } from "./agentHost/codex/codexSettings"
import {
  dynamicTool,
  type Notification,
  type ThreadItem,
  type Turn,
} from "./agentHost/codex/protocol"
import { codexTaskLimits } from "./agentTools"
import {
  type PlacedTask,
  type Invoke,
  schemaText,
  startFailure,
  unusableFailure,
  withSchema,
} from "./agentTask"
import { checkoutTools } from "./checkoutTools"
import { warn } from "./diagnosticLog"

// WARNING: Lower this only after checking that the older Codex honors empty environments, or it may keep its shell.
const OLDEST_CONFINED_CODEX = "0.177.3"

const versionIn = (userAgent: string) => /\d+\.\d+\.\d+/.exec(userAgent)?.[0] ?? "0.0.0"

export const canConfine = (userAgent: string) =>
  versionIn(userAgent).localeCompare(OLDEST_CONFINED_CODEX, "en", { numeric: true }) >= 0

const escapes = new Set<ThreadItem["type"]>([
  "commandExecution",
  "fileChange",
  "mcpToolCall",
  "webSearch",
])

const { name } = harnessDefinitions.codex

const connect = Effect.fnUntraced(function* (options: CodexAppServerOptions) {
  const connected = yield* connectCodex({ ...options, experimental: true }).pipe(
    Effect.tapError((cause) => warn(`${name} could not start`, cause)),
    Effect.mapError((cause) => startFailure(name, Predicate.isTagged(cause, "CodexNotInstalled"))),
  )

  if (!canConfine(connected.userAgent))
    return yield* agentFailure(
      "not-ready",
      `${name} ${versionIn(connected.userAgent)} can't be kept to reading the PR's files. Update it to ${OLDEST_CONFINED_CODEX} or later, then try again.`,
    )

  return connected.server
})

export const codexRunner = Effect.fnUntraced(function* (engine: EngineSettings, command: string) {
  const server = yield* connect({ command, answer: refuseAll, deliver: () => Effect.void })

  const unready = <A, E>(asked: Effect.Effect<A, E>) =>
    asked.pipe(
      Effect.tapError((cause) => warn(`${name} didn't answer a readiness check`, cause)),
      Effect.mapError(() =>
        agentFailure("not-ready", `${name} didn't answer. Check its installation.`),
      ),
    )

  if (yield* unready(isSignedOut(server))) return yield* agentFailure("authentication", signedOut)

  const chosen = modelOverrides(engine, yield* unready(listModels(server)))

  if (chosen === "model" || chosen === "effort")
    return yield* agentFailure(
      "not-ready",
      chosen === "model"
        ? `${name} has no model ${engine.model}. Change it in Settings.`
        : `${name} can't run this model at ${engine.effort} effort. Change it in Settings.`,
    )

  const services = yield* Effect.context<
    FileSystem.FileSystem | ChildProcessSpawner.ChildProcessSpawner
  >()

  const run = Effect.fn("runCodex")(function* <A>(task: PlacedTask<A>) {
    const unusable = unusableFailure(name, task.subject, engine)
    const tools = task.tools === "none" ? [] : yield* checkoutTools(task.checkout)
    const ended = yield* Deferred.make<string, AgentFailure>()
    let answer: string | null = null

    const failed = Effect.fnUntraced(function* (said: string) {
      yield* warn(`${name} failed`, said)

      return yield* agentFailure(
        runnerFailureReason(said),
        `${name} could not write the ${task.subject}. Check that it is up to date, signed in, and can use this model, then try again.`,
        engine,
      )
    })

    const escaped = Effect.fnUntraced(function* (item: ThreadItem) {
      yield* warn(`${name} used a tool Glass had turned off`, item)

      return yield* agentFailure(
        "failed",
        `${name} used a tool Glass had turned off, so Glass stopped it.`,
        engine,
      )
    })

    const outcomeOf = ({ status, error }: Turn) => {
      if (status !== "completed") return failed(error?.message ?? `The turn ended as ${status}.`)

      return answer === null ? unusable("it ended without a message") : Effect.succeed(answer)
    }

    const deliver = (notification: Notification) => {
      switch (notification.method) {
        case "item/started":
        case "item/completed": {
          const { item } = notification.params

          if (escapes.has(item.type)) return Deferred.complete(ended, escaped(item))

          if (notification.method === "item/completed" && item.type === "agentMessage")
            answer = item.text

          return Effect.void
        }

        case "turn/completed":
          return Deferred.complete(ended, outcomeOf(notification.params.turn))
        default:
          return Effect.void
      }
    }

    const running = yield* connect({
      command,
      answer: { ...refuseAll, "item/tool/call": answerToolCalls(tools) },
      deliver,
    })

    const text = yield* Effect.gen(function* () {
      const { thread } = yield* running.request("thread/start", {
        // WARNING: Never start Codex in the checkout, whose .codex folder and AGENTS.md are the PR author's.
        cwd: task.workingDirectory,
        ephemeral: true,
        ...codexTaskLimits(yield* userMcpServers(running)),
        developerInstructions: task.instructions,
        dynamicTools: tools.map(dynamicTool),
      })

      yield* running.request("turn/start", {
        threadId: thread.id,
        input: [
          { type: "text", text: withSchema(task.prompt, schemaText(task)), text_elements: [] },
        ],
        ...chosen,
      })

      return yield* Deferred.await(ended).pipe(Effect.raceFirst(running.terminated))
    }).pipe(
      Effect.catchTags({
        CodexRequestFailed: ({ message }) => failed(message),
        CodexStopped: ({ message }) => failed(message),
      }),
    )

    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(task.answer))(text).pipe(
      Effect.catchTag("SchemaError", (cause) =>
        unusable("the answer didn't match the schema", cause),
      ),
    )
  }, Effect.scoped)

  const invoke: Invoke = (task) => run(task).pipe(Effect.provideContext(services))

  return invoke
})
