import {
  AgentModels,
  PartSet,
  QuestionPart,
  RequestNotWaiting,
  SteerPart,
  TextPart,
  ToolCallPart,
  TurnDone,
  TurnEnded,
  TurnFailed,
  TurnStopped,
  type TurnEnding,
  withContextOf,
} from "@glass/contracts"
import { DateTime, Deferred, Effect, Fiber, Predicate, Schema, Scope } from "effect"
import { randomUUID } from "node:crypto"
import type {
  HarnessSession,
  PiHarnessAdapter,
  SessionStart,
  StartedSession,
} from "../../server/src/agentHost/adapter"
import type { DeliveredTurn } from "../../server/src/agentHost/deliveredMessage"
import { leadInstructions } from "../../server/src/agentHost/leadInstructions"
import { LEAD_MODEL } from "./caseSteps"
import {
  type GlassToolsAccess,
  HostThreadError,
  notRunning,
} from "../../server/src/agentHost/protocol"
import { settleWith } from "../../server/src/agentHost/requests"
import { RELAY_CLIENT_NAME } from "../../server/src/mcp/toolAudience"
import { MCP_PATH } from "../../server/src/mcp/mcpHttp"
import { connectMcp, toolText } from "../../server/test/mcpClient"

const Step = Schema.Union([
  Schema.Struct({ say: Schema.String }),
  Schema.Struct({ call: Schema.String, args: Schema.JsonObject }),
  Schema.Struct({ hold: Schema.Literal(true) }),
  Schema.Struct({ ask: Schema.String, options: Schema.Array(Schema.String) }),
])

export type Step = typeof Step.Type

export const ScriptedTurn = Schema.Struct({
  thread: Schema.String,
  folder: Schema.String,
  lead: Schema.Boolean,
  message: Schema.String,
  rules: Schema.String,
  update: Schema.Boolean,
})

export type ScriptedTurn = typeof ScriptedTurn.Type

export const Reported = Schema.Struct({ problem: Schema.String })

export const Steered = Schema.Struct({ thread: Schema.String, message: Schema.String })

const decodeMade = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ thread: Schema.Struct({ id: Schema.String }) })),
)

const decodeSteps = Schema.decodeUnknownSync(Schema.Array(Step))

export const isLead = (instructions: string) => instructions.includes(leadInstructions)

const post = (url: string, body: Schema.Json) =>
  Effect.promise(async (signal) => {
    const response = await fetch(url, { method: "POST", body: JSON.stringify(body), signal })

    if (!response.ok) throw new Error(`The eval runner answered ${response.status}`)

    return response.json()
  })

const open = (
  runner: string,
  { folder, thread, report, turnChanged }: SessionStart,
  access: GlassToolsAccess,
  lead: boolean,
): StartedSession =>
  Effect.gen(function* () {
    const scope = yield* Scope.Scope
    let running: { readonly id: string; readonly fiber: Fiber.Fiber<void> } | null = null
    let parts = 0
    const madeIds: Array<string> = []

    let asked: {
      readonly part: typeof QuestionPart.Type
      readonly index: number
      readonly answered: Deferred.Deferred<void>
    } | null = null

    const end = (turnId: string, ending: TurnEnding) =>
      Effect.gen(function* () {
        running = null
        yield* report(TurnEnded.make({ turnId, ended: { at: yield* DateTime.now, ending } }))
        yield* turnChanged(null)
      })

    const perform = (turnId: string, { message, context }: DeliveredTurn) =>
      Effect.gen(function* () {
        const answered = yield* post(`${runner}/turn`, {
          thread,
          folder,
          lead,
          message,
          rules: Predicate.isTagged(context, "StartedByLead") ? context.rules : "",
          update: Predicate.isTagged(context, "Update"),
        } satisfies ScriptedTurn)

        parts = 0

        const part = (made: typeof PartSet.Type.part) =>
          report(PartSet.make({ turnId, index: parts++, part: made }))

        for (const step of decodeSteps(answered)) {
          if ("say" in step) yield* part(TextPart.make({ text: step.say }))
          else if ("hold" in step) yield* Effect.never
          else if ("ask" in step) {
            const question = QuestionPart.make({
              requestId: randomUUID(),
              questions: [
                {
                  header: null,
                  question: step.ask,
                  detail: null,
                  options: step.options.map((label) => ({ label, description: null })),
                  multiSelect: false,
                  freeText: true,
                },
              ],
              status: "waiting",
              answers: null,
            })

            asked = { part: question, index: parts, answered: yield* Deferred.make<void>() }
            yield* part(question)
            yield* Deferred.await(asked.answered)
          } else {
            const mcp = yield* connectMcp(
              access.url.slice(0, -MCP_PATH.length),
              access.bearer,
              RELAY_CLIENT_NAME,
            )

            const args: Schema.JsonObject = JSON.parse(
              JSON.stringify(step.args).replaceAll(
                /"made:(\d+)"/g,
                (_, nth: string) => `"${madeIds[Number(nth) - 1]}"`,
              ),
            )

            const result = yield* mcp.call(step.call, args)
            const output = toolText(result)

            if (!result.isError && (step.call === "create_thread" || step.call === "save_thread")) {
              const { id } = decodeMade(output).thread

              if (!madeIds.includes(id)) madeIds.push(id)
            }

            if (result.isError)
              yield* post(`${runner}/problem`, { problem: `${step.call}: ${output}` })

            yield* part(
              ToolCallPart.make({
                toolCallId: randomUUID(),
                name: step.call,
                inputSummary: "",
                input: JSON.stringify(args),
                output,
                status: result.isError ? "failed" : "done",
                parentToolCallId: null,
              }),
            )
          }
        }

        yield* end(turnId, TurnDone.make({}))
      }).pipe(
        Effect.catchDefect((defect) =>
          post(`${runner}/problem`, { problem: String(defect) }).pipe(
            Effect.andThen(end(turnId, TurnFailed.make({ reason: String(defect) }))),
          ),
        ),
      )

    return {
      configure: () => Effect.void,
      startTurn: (turnId, message) =>
        Effect.gen(function* () {
          yield* turnChanged(turnId)
          running = {
            id: turnId,
            fiber: yield* perform(turnId, message).pipe(Effect.forkIn(scope)),
          }

          return "taken" as const
        }),
      steer: (message) => {
        if (running === null) return notRunning

        const turnId = running.id

        return post(`${runner}/steer`, {
          thread,
          message: message.message,
        } satisfies typeof Steered.Type).pipe(
          Effect.andThen(
            report(
              PartSet.make({
                turnId,
                index: parts++,
                part: SteerPart.make(withContextOf(message)),
              }),
            ),
          ),
          Effect.asVoid,
        )
      },
      stopBackgroundTask: () => Effect.fail(new HostThreadError({ message: "No such task." })),
      stopTurn: (turnId) =>
        Effect.gen(function* () {
          if (running?.id !== turnId) return false

          yield* Fiber.interrupt(running.fiber)
          yield* end(turnId, TurnStopped.make({}))

          return true
        }),
      answer: (requestId, answer) =>
        Effect.gen(function* () {
          if (running === null || asked?.part.requestId !== requestId)
            return yield* new RequestNotWaiting()

          const { part, index, answered } = asked
          const settled = yield* settleWith(part, answer)
          asked = null
          yield* report(PartSet.make({ turnId: running.id, index, part: settled }))
          yield* Deferred.succeed(answered, undefined)

          return undefined
        }),
      commands: Effect.succeed([]),
      closed: Effect.never,
      stopped: Effect.succeed(false),
      runningTurn: Effect.sync(() => (running === null ? null : { id: running.id, mark: null })),
    } satisfies HarnessSession
  })

const models = {
  "claude-code": [
    [LEAD_MODEL, "Opus 5.6"],
    ["claude-sonnet-5-5", "Sonnet 5.5"],
  ],
  pi: [["scripted/pi", "pi default"]],
  codex: [["scripted-codex", "Codex default"]],
} as const

export const scriptedAgent = (runner: string, harness: keyof typeof models): PiHarnessAdapter => {
  const listed = models[harness].map(([id, name]) => ({
    id,
    name,
    efforts: ["low", "medium", "high"],
  }))

  const unsupported = Effect.fail(new HostThreadError({ message: "Not part of the eval." }))

  return {
    models: Effect.succeed(new AgentModels({ defaultModel: listed[0]!, models: listed })),
    commands: () => Effect.succeed([]),
    start: (options) => open(runner, options, options.tools, isLead(options.instructions)),
    startReview: () => unsupported,
    startGlobalChat: () => unsupported,
  }
}
