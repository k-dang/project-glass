import {
  type AgentHarness,
  AgentModels,
  AgentStatusesChanged,
  expireRequest,
  PartAppended,
  PartSet,
  PermissionRequestPart,
  QuestionPart,
  type RequestPart,
  RequestNotWaiting,
  type MessageWithContext,
  SteerPart,
  SUGGEST_DRAFT_TOOL,
  TextPart,
  ToolCallPart,
  TurnDone,
  TurnEnded,
  TurnStarted,
  type TurnEnding,
  TurnFailed,
  TurnStopped,
  withContextOf,
} from "@glass/contracts"
import { DateTime, Deferred, Effect, Fiber, Predicate, Schema, Scope } from "effect"
import { randomUUID } from "node:crypto"
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import type {
  HarnessSession,
  PiHarnessAdapter,
  SessionCopy,
  SessionStart,
} from "../src/agentHost/adapter"
import type { DeliveredTurn } from "../src/agentHost/deliveredMessage"
import { PI_CLIENT_NAME } from "../src/agentHost/piGlassTools"
import {
  GlassToolsAccess,
  HostThreadError,
  notRunning,
  type ReviewBrief,
} from "../src/agentHost/protocol"
import type { WrittenSkills } from "../src/agentHost/sentSkills"
import { MCP_PATH } from "../src/mcp/mcpHttp"
import { filesIn } from "./filesIn"
import { connectMcp, initialize, mcpPost } from "./mcpClient"
import { asyncQuestion } from "../src/agentHost/codex/codexRequests"
import { settleWith } from "../src/agentHost/requests"
import { SUBMIT_REVIEW_TOOL, submitReview, suggestDraft } from "../src/agentHost/reviewTools"
import { whenExists } from "./whenExists"
import { promptText } from "../src/prompt"

interface Waiting {
  readonly part: RequestPart
  readonly index: number
  readonly answered: Deferred.Deferred<void>
}

const callGlass = (access: GlassToolsAccess, name: string, args: Schema.JsonObject) =>
  Effect.gen(function* () {
    const baseUrl = access.url.slice(0, -MCP_PATH.length)
    const opened = yield* mcpPost(baseUrl, initialize, { bearer: access.bearer })

    if (opened.status !== 200)
      return {
        output: JSON.stringify([{ type: "text", text: `Refused with ${opened.status}` }]),
        done: false,
      }

    const mcp = yield* connectMcp(baseUrl, access.bearer, PI_CLIENT_NAME)
    const result = yield* mcp.call(name, args)

    return { output: JSON.stringify(result.content), done: result.isError !== true }
  })

const AccessJson = Schema.fromJsonString(GlassToolsAccess)

const encodeAccess = Schema.encodeSync(AccessJson)

const decodeAccess = Schema.decodeSync(AccessJson)

const scriptedCall = /^call(?<ended>-ended)?:(?<name>\S+)(?: (?<args>.+))?$/m

const scriptedUpdateCall = /^on-update:(?<name>\S+)(?: (?<args>.+))?$/m

const scriptedUnprompted = /^then-unprompted:(?<name>\S+)(?: (?<args>.+))?$/m

const scriptedOwnHold = /^then-hold:(\S+)$/m

const scriptedOwnAfter = /^then-after:(\S+)$/m

const scriptedAppend = /^append:(?<gate>\S+) (?<text>.+)$/gm

const scriptedDuringUpdate = /^during-update:(.+)$/gm

const scriptedHold = /^hold:(\S+)/m

const scriptedFailure = /^fail:(.+)$/m

const decodeArgs = Schema.decodeSync(Schema.fromJsonString(Schema.JsonObject))

export const REVIEW_SCRIPT = "review.json"

const ReviewScript = Schema.Struct({
  hold: Schema.optional(Schema.String),
  submit: Schema.optional(Schema.Array(Schema.Unknown)),
  fail: Schema.optional(Schema.String),
})

export type ReviewScript = typeof ReviewScript.Type

const decodeReviewScript = Schema.decodeSync(Schema.fromJsonString(ReviewScript))

export const reviewStopped = (thread: string) => `review-stopped-${thread}`

export const reviewPrompt = (thread: string) => `review-prompt-${thread}`

const reviewScript = (gates: string): ReviewScript => {
  const path = join(gates, REVIEW_SCRIPT)

  return existsSync(path) ? decodeReviewScript(readFileSync(path, "utf8")) : {}
}

const skillCommands = (written: ReadonlyArray<WrittenSkills>) =>
  written.flatMap(({ plugin, skills }) =>
    skills.map((skill) => {
      const name = `${basename(plugin)}:${basename(skill)}`

      return { name, description: "", skill: name }
    }),
  )

export const handoffTo = (turnId: string) => `handoff-${turnId}`

export const REFUSED_MESSAGE = "refuse this"

const stubbornTask = "stubborn"

export const scriptedAdapter = (gates: string, harness: AgentHarness): PiHarnessAdapter => {
  const currentStart = join(gates, "global-start.json")
  const previousStart = join(gates, "previous-global-start.json")

  const earlierStart = Effect.suspend(() =>
    existsSync(previousStart)
      ? Effect.succeed(decodeAccess(readFileSync(previousStart, "utf8")))
      : Effect.die("The Global chat has no earlier start"),
  )

  const waitForGate = (gate: string) =>
    Effect.promise((signal) => whenExists(join(gates, gate), signal))

  const open = (
    { folder, thread, skills, report, turnChanged }: SessionStart,
    review: ReviewBrief | null,
    glass: GlassToolsAccess | null,
    copy?: SessionCopy,
  ) =>
    Effect.gen(function* () {
      const scope = yield* Scope.Scope
      const saved = join(gates, `session-${harness}-${thread}`)
      const copiedBeside = copy === undefined ? null : yield* copy.runningTurn

      if (copy !== undefined) yield* copy.leavesOut(copiedBeside?.id ?? null)

      let turn: {
        readonly id: string
        readonly fiber: Fiber.Fiber<void>
        steers: Array<MessageWithContext>
        index: number
        waiting: Waiting | null
      } | null = null

      const part = (turnId: string, set: typeof PartSet.Type.part) =>
        Effect.suspend(() => {
          const index = turn!.index++

          return report(PartSet.make({ turnId, index, part: set })).pipe(Effect.as(index))
        })

      const holdAt = (turnId: string, gate: string) =>
        part(turnId, TextPart.make({ text: "Holding." })).pipe(Effect.andThen(waitForGate(gate)))

      const waitFor = (turnId: string, request: RequestPart) =>
        Effect.gen(function* () {
          const answered = yield* Deferred.make<void>()
          const index = yield* part(turnId, request)
          turn!.waiting = { part: request, index, answered }
          yield* Deferred.await(answered)
        })

      const end = (
        turnId: string,
        ending: TurnEnding,
        steersNotTakenIn: ReadonlyArray<MessageWithContext> = [],
      ) =>
        Effect.gen(function* () {
          const waiting = turn?.waiting
          turn = null

          if (waiting != null)
            yield* report(
              PartSet.make({ turnId, index: waiting.index, part: expireRequest(waiting.part) }),
            )

          const ended = TurnEnded.make({ turnId, ended: { at: yield* DateTime.now, ending } })
          yield* report(steersNotTakenIn.length === 0 ? ended : { ...ended, steersNotTakenIn })
          yield* turnChanged(null)
        })

      const runReview = (turnId: string, prompt: string) =>
        Effect.gen(function* () {
          writeFileSync(join(gates, reviewPrompt(thread)), prompt)
          const { hold } = reviewScript(gates)

          yield* part(turnId, TextPart.make({ text: readdirSync(folder).toSorted().join(",") }))

          if (hold !== undefined) {
            yield* holdAt(turnId, hold)
          }

          const script = reviewScript(gates)

          for (const answer of script.submit ?? []) {
            const { accepted, text } = submitReview.reply(answer)

            yield* part(
              turnId,
              ToolCallPart.make({
                toolCallId: randomUUID(),
                name: SUBMIT_REVIEW_TOOL,
                inputSummary: "",
                input: JSON.stringify(answer),
                output: text,
                status: accepted ? "done" : "failed",
                parentToolCallId: null,
              }),
            )
          }

          yield* end(
            turnId,
            script.fail === undefined
              ? TurnDone.make({})
              : TurnFailed.make({ reason: script.fail }),
          )
        }).pipe(
          Effect.onInterrupt(() =>
            Effect.sync(() => writeFileSync(join(gates, reviewStopped(thread)), "")),
          ),
        )

      const begin = (turnId: string, work: Effect.Effect<void>) =>
        Effect.gen(function* () {
          yield* turnChanged(turnId)
          const fiber = yield* work.pipe(Effect.forkIn(scope))
          turn = { id: turnId, fiber, steers: [], index: 0, waiting: null }
        })

      const called = (turnId: string, access: GlassToolsAccess, name: string, args: string) =>
        Effect.gen(function* () {
          const { output, done } = yield* callGlass(access, name, decodeArgs(args))

          yield* part(
            turnId,
            ToolCallPart.make({
              toolCallId: randomUUID(),
              name,
              inputSummary: "",
              input: args,
              output,
              status: done ? "done" : "failed",
              parentToolCallId: null,
            }),
          )
        })

      const beginOwn = (work: (turnId: string) => Effect.Effect<void>) => {
        const id = randomUUID()

        return begin(
          id,
          Effect.gen(function* () {
            yield* report(
              TurnStarted.make({
                turnId: id,
                message: "",
                images: [],
                context: null,
                feedback: [],
                sentAt: yield* DateTime.now,
              }),
            )
            yield* work(id)
            yield* end(id, TurnDone.make({}))
          }),
        )
      }

      const run = (turnId: string, { message, prompt: sent, context }: DeliveredTurn) =>
        Effect.gen(function* () {
          const prompt = promptText(sent)
          const update = Predicate.isTagged(context, "Update")

          if (prompt.includes("<glass_handoff>"))
            writeFileSync(join(gates, handoffTo(turnId)), prompt)

          const scripted = update ? scriptedUpdateCall.exec(prompt) : scriptedCall.exec(message)

          const script = update
            ? Array.from(prompt.matchAll(scriptedDuringUpdate), ([, line]) => line).join("\n")
            : message

          if (scripted !== null && glass !== null) {
            const { ended, name, args = "{}" } = scripted.groups!

            const argsWithIds = Predicate.isTagged(context, "Update")
              ? args.replaceAll("$subscriptionId", context.subscriptions[0]?.subscriptionId ?? "")
              : args

            yield* called(
              turnId,
              ended === undefined ? glass : yield* earlierStart,
              name!,
              argsWithIds,
            )
          }

          const hold = scriptedHold.exec(script)?.[1]

          if (hold !== undefined) {
            yield* holdAt(turnId, hold)

            for (const steer of turn!.steers.splice(0)) {
              yield* part(turnId, SteerPart.make(withContextOf(steer)))
              yield* part(turnId, TextPart.make({ text: `Reply to: ${steer.message}` }))
            }
          }

          const appends = Array.from(message.matchAll(scriptedAppend), ({ groups }) => groups!)

          if (appends.length > 0) {
            const index = yield* part(turnId, TextPart.make({ text: "Hello" }))

            for (const { gate, text } of appends) {
              yield* waitForGate(gate!)
              yield* report(PartAppended.make({ turnId, index, text: ` ${text}` }))
            }
          }

          const suggestion = /^suggest (new|old):(\S+):(\d+) (.+)$/.exec(message)

          if (suggestion !== null && review !== null) {
            const [, side, path, line, body] = suggestion

            const draft = {
              path: path!,
              side: side === "old" ? ("old" as const) : ("new" as const),
              line: Number(line),
              body: body!,
            }

            const { accepted, text } = suggestDraft(review.diffLines).reply(draft)

            yield* part(
              turnId,
              ToolCallPart.make({
                toolCallId: randomUUID(),
                name: SUGGEST_DRAFT_TOOL,
                inputSummary: path!,
                input: JSON.stringify(draft),
                output: text,
                status: accepted ? "done" : "failed",
                parentToolCallId: null,
              }),
            )
          }

          if (message === "show the skills") {
            const [first] = skills
            const written = first === undefined ? [] : filesIn(dirname(first.plugin))

            yield* part(turnId, TextPart.make({ text: written.join(",") }))
          }

          if (message === "show the session") yield* part(turnId, TextPart.make({ text: thread }))

          if (message === "show the copy" && copy !== undefined) {
            yield* part(
              turnId,
              TextPart.make({
                text: `${copy.thread} ${copiedBeside === null ? "at rest" : "mid-Turn"}`,
              }),
            )
          }

          if (message === "show the review" && review !== null) {
            yield* part(turnId, TextPart.make({ text: review.instructions }))
            yield* part(turnId, TextPart.make({ text: readdirSync(folder).toSorted().join(",") }))
          }

          if (/ask permission/i.test(script)) {
            yield* waitFor(
              turnId,
              PermissionRequestPart.make({
                requestId: randomUUID(),
                toolName: "Bash",
                inputSummary: "touch notes.txt",
                input: JSON.stringify({ command: "touch notes.txt" }),
                status: "waiting",
                reason: null,
              }),
            )
          }

          if (/ask a question/i.test(script)) {
            yield* waitFor(
              turnId,
              QuestionPart.make({
                requestId: randomUUID(),
                questions: [
                  {
                    header: null,
                    question: "Which files should change?",
                    detail: null,
                    options: [{ label: "Only source files", description: null }],
                    multiSelect: false,
                    freeText: true,
                  },
                ],
                status: "waiting",
                answers: null,
              }),
            )
          }

          if (/ask and work on/i.test(script))
            yield* part(
              turnId,
              asyncQuestion(randomUUID(), [
                { title: "Which files should change?", options: ["Only source files"] },
              ]),
            )

          const background = /start a background (?<kind>task|subagent)/i.exec(script)

          if (background !== null)
            yield* report(
              AgentStatusesChanged.make({
                agentStatuses: [],
                backgroundTasks: [
                  {
                    taskId: /won't stop/i.test(script) ? stubbornTask : "background-1",
                    kind: background.groups!.kind === "subagent" ? "subagent" : "command",
                    description: "npm run watch",
                    toolCallId: null,
                    startedAt: yield* DateTime.now,
                  },
                ],
              }),
            )

          if (
            prompt.includes("<glass_feedback>") ||
            prompt.includes("<glass_mandate>") ||
            prompt.includes("<glass_notes>") ||
            prompt.includes("<glass_to_dos>") ||
            prompt.includes("<glass_setup>") ||
            prompt.includes("<glass_running_turn>") ||
            Predicate.isTagged(context, "Update")
          )
            yield* part(turnId, TextPart.make({ text: prompt }))

          yield* part(turnId, TextPart.make({ text: `Reply to: ${message}` }))

          const failure = scriptedFailure.exec(script)?.[1]

          yield* end(
            turnId,
            failure === undefined ? TurnDone.make({}) : TurnFailed.make({ reason: failure }),
          )

          const unprompted = scriptedUnprompted.exec(message)

          if (unprompted !== null && glass !== null) {
            const { name, args = "{}" } = unprompted.groups!

            yield* beginOwn((id) => called(id, glass, name!, args))
          }

          const ownHold = scriptedOwnHold.exec(message)?.[1]

          if (ownHold !== undefined) yield* beginOwn((id) => holdAt(id, ownHold))

          const ownAfter = scriptedOwnAfter.exec(message)?.[1]

          if (ownAfter !== undefined)
            yield* waitForGate(ownAfter).pipe(
              Effect.andThen(beginOwn(() => Effect.void)),
              Effect.forkIn(scope),
            )
        })

      return {
        fresh: copy === undefined && !existsSync(saved),
        configure: () => Effect.void,
        startTurn: (turnId, message) => {
          if (message.message === REFUSED_MESSAGE)
            return end(turnId, TurnFailed.make({ reason: "Refused" })).pipe(
              Effect.as("notTaken" as const),
            )

          writeFileSync(saved, "")

          return begin(
            turnId,
            review !== null && Predicate.isTagged(message.context, "AgentReview")
              ? runReview(turnId, promptText(message.prompt))
              : run(turnId, message),
          ).pipe(Effect.as("taken" as const))
        },
        steer: (message) =>
          turn === null ? notRunning : Effect.sync(() => void turn!.steers.push(message)),
        stopBackgroundTask: (taskId) =>
          taskId === stubbornTask
            ? Effect.fail(new HostThreadError({ message: "That task won't stop." }))
            : report(AgentStatusesChanged.make({ agentStatuses: [], backgroundTasks: [] })),
        stopTurn: (turnId) =>
          Effect.gen(function* () {
            if (turn === null || turn.id !== turnId) return false

            const { id, fiber, steers } = turn

            yield* Fiber.interrupt(fiber)
            yield* end(id, TurnStopped.make({}), steers)

            return true
          }),
        answer: (requestId, answer) =>
          Effect.gen(function* () {
            const waiting = turn?.waiting

            if (waiting == null || waiting.part.requestId !== requestId)
              return yield* new RequestNotWaiting()

            const settled = yield* settleWith(waiting.part, answer)
            turn!.waiting = null
            yield* report(PartSet.make({ turnId: turn!.id, index: waiting.index, part: settled }))
            yield* Deferred.succeed(waiting.answered, undefined)

            return undefined
          }),
        commands: Effect.succeed(skillCommands(skills)),
        closed: Effect.never,
        stopped: Effect.succeed(false),
        runningTurn: Effect.sync(() => (turn === null ? null : { id: turn.id, mark: null })),
      } satisfies HarnessSession
    })

  return {
    models: Effect.succeed(
      new AgentModels({
        defaultModel: null,
        models: [{ id: "scripted", name: "Scripted", efforts: [] }],
      }),
    ),
    commands: (_folder, skills) => Effect.succeed(skillCommands(skills)),
    start: (options) => open(options, null, options.tools, options.copy),
    startReview: (options) => open(options, options.review, null),
    startGlobalChat: (options) =>
      Effect.suspend(() => {
        if (existsSync(currentStart)) renameSync(currentStart, previousStart)
        writeFileSync(currentStart, encodeAccess(options.tools))

        return open(options, null, options.tools)
      }),
  }
}
