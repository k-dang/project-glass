import {
  AgentModels,
  IssueNeedsYou,
  IssueStanding,
  localPlace,
  PartSet,
  QuestionPart,
  RequestNotWaiting,
  type RequestPart,
  SteerPart,
  TextPart,
  ToolCallPart,
  TurnDone,
  TurnEnded,
  type TurnEnding,
  TurnFailed,
  type TurnPart,
  TurnStopped,
  withContextOf,
} from "@glass/contracts"
import { DateTime, Deferred, Effect, Fiber, Match, Predicate, Schema, Scope } from "effect"
import { randomUUID } from "node:crypto"
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import type { HarnessSession, SessionStart } from "../../src/agentHost/adapter"
import type { DeliveredTurn } from "../../src/agentHost/deliveredMessage"
import { type GlassToolsAccess, HostThreadError, notRunning } from "../../src/agentHost/protocol"
import { settleWith } from "../../src/agentHost/requests"
import { MCP_PATH } from "../../src/mcp/mcpHttp"
import { eventually } from "../../test/eventually"
import { connectMcp, toolText } from "../../test/mcpClient"
import type { Play, Step } from "./model.ts"
import { git } from "./git.ts"

export const offeredModels = new AgentModels({
  defaultModel: {
    id: "claude-opus-5-5",
    name: "Opus 5.5",
    efforts: ["low", "medium", "high", "xhigh", "max"],
  },
  models: [
    { id: "claude-sonnet-5-5", name: "Sonnet 5.5", efforts: ["low", "medium", "high"] },
    { id: "claude-haiku-5-5", name: "Haiku 5.5", efforts: [] },
  ],
})

export interface Cast {
  readonly play: Play
  readonly threads: Map<string, string>
  readonly questions: Map<string, string>
  readonly problem: (text: string) => void
}

const Created = Schema.fromJsonString(
  Schema.Struct({ thread: Schema.Struct({ id: Schema.String }) }),
)

const placeholder = /\{(thread|question|base|head|pushed):([^}]+)\}/g

export const filledIn = ({ play, threads, questions }: Cast, text: string) =>
  text.replace(placeholder, (whole, kind: string, name: string) => {
    const revision = play.revisions[name]

    const found = {
      thread: threads.get(name),
      question: questions.get(name),
      base: revision?.base,
      head: revision?.head,
      pushed: play.commits[name]?.shas.at(-1),
    }[kind]

    if (found === undefined) throw new Error(`Nothing fills in ${whole}`)

    return found
  })

const pullRequestUnread = /isn't the Thread's PR of any Thread|Glass hasn't read/

const encodeStanding = Schema.encodeSync(Schema.toCodecJson(IssueStanding))

const standing = (number: number, where: Schema.Json) => ({
  glass: "say_where_issue_stands",
  input: { number, standing: where },
})

const workerNamed = ({ play }: Cast, name: string) => {
  const worker = play.workers.find((known) => known.name === name)

  if (worker === undefined) throw new Error(`No worker is named ${name}`)

  return worker
}

const asGlassCall = (cast: Cast, step: Step) =>
  Match.value(step).pipe(
    Match.when({ glass: Match.string }, (call) => call),
    Match.when({ file: Match.string }, ({ file, description }) => ({
      glass: "file_issue",
      input: { title: file, description },
    })),
    Match.when({ start: Match.string }, ({ start }) => ({
      glass: "create_thread",
      input: {
        repository: { owner: "octo-org", repo: "greeter" },
        baseBranch: "main",
        place: localPlace,
        harness: "claude-code",
        model: null,
        effort: null,
        message: workerNamed(cast, start).task,
        issue: workerNamed(cast, start).issue,
      },
    })),
    Match.when({ send: Match.string }, ({ send, message }) => ({
      glass: "send_thread_message",
      input: { threadId: `{thread:${send}}`, message },
    })),
    Match.when({ stand: Match.number }, ({ stand, standing: where }) =>
      standing(stand, encodeStanding(where)),
    ),
    Match.when({ askMerge: Match.number }, ({ askMerge, issue, pushed }) =>
      standing(issue, {
        ...IssueNeedsYou.make({ what: `merge #${askMerge}` }),
        merge: {
          pullRequest: { owner: "octo-org", repo: "greeter", number: askMerge },
          revision: {
            base: `{base:${askMerge}}`,
            head: `{${pushed ? "pushed" : "head"}:${askMerge}}`,
          },
        },
      }),
    ),
    Match.when({ report: Match.defined }, ({ report }) => ({
      glass: "write_report",
      input: { ...report },
    })),
    Match.when({ doc: Match.string }, ({ doc, text }) => ({
      glass: "save_glass_doc",
      input: { name: doc, text },
    })),
    Match.orElse(() => null),
  )

const Listed = Schema.fromJsonString(
  Schema.Struct({
    threads: Schema.Array(
      Schema.Struct({
        thread: Schema.Struct({
          id: Schema.String,
          name: Schema.String,
          branch: Schema.NullOr(Schema.String),
        }),
      }),
    ),
  }),
)

const decodeListed = Schema.decodeUnknownSync(Listed)

const JsonObject = Schema.fromJsonString(Schema.JsonObject)

const decodeObject = Schema.decodeUnknownSync(JsonObject)

const summaryOf = ({ command, file_path: path }: Schema.JsonObject) =>
  [command, path].find(Predicate.isString) ?? ""

const connected = ({ url, bearer }: GlassToolsAccess) =>
  connectMcp(url.slice(0, -MCP_PATH.length), bearer)

export const onceNamed = (tools: GlassToolsAccess, threadId: string, name: string) =>
  Effect.gen(function* () {
    const mcp = yield* connected(tools)

    yield* eventually(
      Effect.gen(function* () {
        const { threads } = decodeListed(toolText(yield* mcp.call("list_threads", {})))

        const own = threads.find(({ thread }) => thread.id === threadId)?.thread

        if (own?.name !== name || own.branch?.startsWith("agent/") !== false)
          return yield* Effect.fail(`Glass didn't name the Thread ${name}`)

        return undefined
      }),
    )
  }).pipe(Effect.orDie)

export const playedSession = (
  cast: Cast,
  named: () => string,
  stepsOf: (message: DeliveredTurn) => Effect.Effect<ReadonlyArray<Step>>,
  { folder, report, turnChanged, tools }: SessionStart & { readonly tools: GlassToolsAccess },
) =>
  Effect.gen(function* () {
    const scope = yield* Scope.Scope

    let turn: { readonly id: string; readonly fiber: Fiber.Fiber<void>; index: number } | null =
      null

    let waiting: {
      readonly part: RequestPart
      readonly index: number
      readonly answered: Deferred.Deferred<void>
    } | null = null

    const show = (turnId: string, part: TurnPart) =>
      Effect.suspend(() => {
        const index = turn === null ? 0 : turn.index++

        return report(PartSet.make({ turnId, index, part })).pipe(Effect.as(index))
      })

    const showCall = (
      turnId: string,
      tool: string,
      input: Schema.JsonObject,
      output: string,
      status: "done" | "failed" = "done",
    ) =>
      show(
        turnId,
        ToolCallPart.make({
          toolCallId: randomUUID(),
          name: tool,
          inputSummary: summaryOf(input),
          input: JSON.stringify(input),
          output,
          status,
          parentToolCallId: null,
        }),
      )

    const end = (turnId: string, ending: TurnEnding) =>
      Effect.gen(function* () {
        turn = null
        waiting = null
        yield* report(TurnEnded.make({ turnId, ended: { at: yield* DateTime.now, ending } }))
        yield* turnChanged(null)
      })

    const callGlass = (turnId: string, tool: string, input: Schema.JsonObject) =>
      Effect.gen(function* () {
        const filled = decodeObject(filledIn(cast, JSON.stringify(input)))
        const mcp = yield* connected(tools)

        const result = yield* eventually(
          mcp.call(tool, filled).pipe(
            Effect.filterOrFail(
              (called) => !pullRequestUnread.test(toolText(called)),
              (called) => new Error(`${tool} was refused: ${toolText(called)}`),
            ),
          ),
        )

        const text = toolText(result)
        const refused = result.isError === true
        yield* showCall(turnId, tool, filled, text, refused ? "failed" : "done")

        if (refused) cast.problem(`${named()}: ${tool} was refused: ${text}`)

        return text
      })

    const perform = (turnId: string, step: Step) =>
      Effect.gen(function* () {
        const call = asGlassCall(cast, step)

        if (call !== null) {
          const text = yield* callGlass(turnId, call.glass, call.input)

          if ("start" in step)
            cast.threads.set(step.start, Schema.decodeUnknownSync(Created)(text).thread.id)

          return undefined
        }

        if ("say" in step) yield* show(turnId, TextPart.make({ text: step.say }))

        if ("tool" in step) yield* showCall(turnId, step.tool, step.input, step.output)

        if ("edit" in step) {
          for (const [path, text] of Object.entries(step.edit)) {
            const file = join(folder, path)
            mkdirSync(dirname(file), { recursive: true })
            writeFileSync(file, text)
            yield* showCall(turnId, "Write", { file_path: path }, "The file was updated.")
          }
        }

        if ("pullRequest" in step) {
          const commits = cast.play.commits[step.pullRequest]
          const sha = commits?.shas[step.commits - 1]

          if (commits === undefined || sha === undefined)
            throw new Error(`#${step.pullRequest} has no commit ${step.commits}`)

          git(folder, "fetch", "--quiet", "origin")
          git(folder, "switch", "--quiet", "--force-create", commits.branch, sha)
          git(folder, "branch", "--quiet", `--set-upstream-to=origin/${commits.branch}`)
          yield* showCall(
            turnId,
            "Bash",
            { command: `git push --set-upstream origin ${commits.branch}` },
            `branch '${commits.branch}' set up to track 'origin/${commits.branch}'.`,
          )
        }

        if ("ask" in step) {
          const requestId = randomUUID()
          const answered = yield* Deferred.make<void>()

          const part = QuestionPart.make({
            requestId,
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

          cast.questions.set(named(), requestId)
          waiting = { part, index: yield* show(turnId, part), answered }
          yield* Deferred.await(answered)
        }

        if ("keepWorking" in step) yield* Effect.never

        return "fail" in step ? TurnFailed.make({ reason: step.fail }) : undefined
      })

    const run = (turnId: string, steps: ReadonlyArray<Step>) =>
      Effect.gen(function* () {
        for (const step of steps) {
          const ending = yield* perform(turnId, step)

          if (ending !== undefined) return yield* end(turnId, ending)
        }

        return yield* end(turnId, TurnDone.make({}))
      }).pipe(
        Effect.tapCause((cause) => Effect.sync(() => cast.problem(`${named()}: ${String(cause)}`))),
        Effect.catchCause(() => end(turnId, TurnFailed.make({ reason: "The play broke." }))),
      )

    return {
      configure: () => Effect.void,
      startTurn: (turnId, message) =>
        Effect.gen(function* () {
          yield* turnChanged(turnId)
          const started = yield* Deferred.make<void>()

          const fiber = yield* Deferred.await(started).pipe(
            Effect.andThen(Effect.suspend(() => stepsOf(message))),
            Effect.flatMap((steps) => run(turnId, steps)),
            Effect.forkIn(scope),
          )

          turn = { id: turnId, fiber, index: 0 }
          yield* Deferred.succeed(started, undefined)
        }),
      steer: (message) =>
        turn === null
          ? notRunning
          : show(turn.id, SteerPart.make(withContextOf(message))).pipe(Effect.asVoid),
      stopTurn: (turnId) =>
        Effect.gen(function* () {
          if (turn === null || turn.id !== turnId) return false

          yield* Fiber.interrupt(turn.fiber)
          yield* end(turnId, TurnStopped.make({}))

          return true
        }),
      stopBackgroundTask: () =>
        Effect.fail(new HostThreadError({ message: "That task isn't running." })),
      answer: (requestId, answer) =>
        Effect.gen(function* () {
          if (turn === null || waiting === null || waiting.part.requestId !== requestId)
            return yield* new RequestNotWaiting()

          const { part, index, answered } = waiting
          const settled = yield* settleWith(part, answer)
          waiting = null
          yield* report(PartSet.make({ turnId: turn.id, index, part: settled }))
          yield* Deferred.succeed(answered, undefined)

          return undefined
        }),
      commands: Effect.succeed([]),
      closed: Effect.never,
      stopped: Effect.succeed(false),
    } satisfies HarnessSession
  })
