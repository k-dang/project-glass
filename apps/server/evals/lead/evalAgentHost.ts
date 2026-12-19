import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { getSessionInfo, type Query, query, type SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import { defaultHarnessSettings } from "@glass/contracts"
import { Config, Effect, Scope } from "effect"
import { appendFileSync, readFileSync } from "node:fs"
import { join } from "node:path"
import type { HarnessAdapter, HarnessSession } from "../../src/agentHost/adapter"
import { claudeAdapter, type ClaudeQuery } from "../../src/agentHost/claudeAdapter"
import { HostThreadError, type TurnSettings } from "../../src/agentHost/protocol"
import { serveAgentHost } from "../../src/agentHost/serve"
import { threadInstructions } from "../../src/agentHost/threadInstructions"
import { takeGlassVariables } from "../../src/glassVariables"
import { scriptedAdapter } from "../../test/scriptedAdapter"
import { killGuard } from "./killGuard.ts"
import type { Play } from "./model.ts"
import { type Cast, filledIn, offeredModels, onceNamed, playedSession } from "./playedSession.ts"

// WARNING: The Lead's shell inherits this environment, which would tell it that a test runs it.
for (const name of Object.keys(process.env))
  if (
    /^(VITE|VITEST|TEST$|DEV$|PROD$|MODE$|SSR$|npm_|PNPM_|INIT_CWD|LEAD_EVAL|NODE_ENV|TINYPOOL)/i.test(
      name,
    )
  )
    delete process.env[name]

const continued = (summary: string, next: string) =>
  `This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.

<summary>
${summary}
</summary>

The conversation goes on from here. What follows is new and hasn't been dealt with yet.

${next}`

const tapped = (session: Query, record: (message: SDKMessage) => void): ClaudeQuery => ({
  initializationResult: () => session.initializationResult(),
  close: () => session.close(),
  setModel: (model) => session.setModel(model),
  setPermissionMode: (mode) => session.setPermissionMode(mode),
  applyFlagSettings: (settings) => session.applyFlagSettings(settings),
  interrupt: session.interrupt.bind(session),
  stopTask: (taskId) => session.stopTask(taskId),
  setMcpServers: (servers) => session.setMcpServers(servers),
  supportedCommands: () => session.supportedCommands(),
  async *[Symbol.asyncIterator]() {
    for await (const message of session) {
      record(message)
      yield message
    }
  },
})

const evalAdapter = (folder: string, claudeCommand: string): HarnessAdapter => {
  const play: Play = JSON.parse(readFileSync(join(folder, "play.json"), "utf8"))
  const secret = process.env["CLAUDE_CODE_OAUTH_TOKEN"]

  const write = (file: string, value: SDKMessage | string) => {
    const text = JSON.stringify(value)

    appendFileSync(
      join(folder, file),
      `${secret === undefined || secret === "" ? text : text.replaceAll(secret, "<login>")}\n`,
    )
  }

  const cast: Cast = {
    play,
    threads: new Map(),
    questions: new Map(),
    problem: (text) => write("problems.jsonl", text),
  }

  const claude = claudeAdapter(claudeCommand, {
    query: (input) =>
      tapped(
        query({
          ...input,
          options: { ...input.options, hooks: { PreToolUse: [{ hooks: [killGuard] }] } },
        }),
        (message) => {
          if (message.type !== "stream_event") write("sdk.jsonl", message)
        },
      ),
    getSessionInfo,
  })

  const startWorker: HarnessAdapter["start"] = (options) => {
    let name = "an unplanned Thread"
    let turns: Play["lead"] = []
    let taken = 0

    return playedSession(
      cast,
      () => name,
      Effect.fnUntraced(function* ({ message }) {
        const worker = play.workers.find(({ task }) => task === message)

        if (taken === 0 && worker !== undefined) {
          ;({ name, turns } = worker)
          yield* onceNamed(options.tools, options.thread, name)
        }

        return turns[taken++] ?? [{ keepWorking: true }]
      }),
      options,
    )
  }

  const startLead: HarnessAdapter["start"] = (options) =>
    Effect.gen(function* () {
      const scope = yield* Scope.Scope
      const scripted = play.live === "claude" ? play.lead : [...play.lead, ...play.live]
      let taken = 0
      let settings: TurnSettings | null = null
      let live: HarnessSession | null = null

      const played = yield* playedSession(
        cast,
        () => "The Lead",
        () => Effect.sync(() => scripted[taken++] ?? []),
        options,
      )

      const goLive = Effect.gen(function* () {
        const { instructions } = play

        const session = yield* claude
          .start({
            ...options,
            instructions:
              instructions === "" ? threadInstructions : `${threadInstructions}\n${instructions}`,
          })
          .pipe(Scope.provide(scope))

        if (settings !== null) yield* session.configure(settings)
        live = session

        return session
      })

      const current = Effect.sync((): HarnessSession => live ?? played)

      return {
        ...played,
        configure: (next) =>
          Effect.suspend(() => {
            settings = next

            return live === null ? Effect.void : live.configure(next)
          }),
        startTurn: Effect.fnUntraced(function* (turnId, message) {
          const index = taken
          const isLive = index >= play.lead.length

          if (isLive && play.live !== "claude") write("prompts.jsonl", message.prompt)

          if (!isLive || play.live !== "claude") return yield* played.startTurn(turnId, message)

          const first = live === null
          const session = live ?? (yield* goLive)

          const prompt =
            first && play.summary !== null
              ? continued(filledIn(cast, play.summary), message.prompt)
              : message.prompt

          write("prompts.jsonl", prompt)

          return yield* session.startTurn(turnId, { ...message, prompt })
        }),
        steer: (message) => Effect.flatMap(current, (session) => session.steer(message)),
        stopTurn: (turnId) => Effect.flatMap(current, (session) => session.stopTurn(turnId)),
        stopBackgroundTask: (taskId) =>
          Effect.flatMap(current, (session) => session.stopBackgroundTask(taskId)),
        answer: (requestId, answer) =>
          Effect.flatMap(current, (session) => session.answer(requestId, answer)),
      } satisfies HarnessSession
    })

  return {
    models: Effect.succeed(offeredModels),
    commands: () => Effect.succeed([]),
    start: (options) =>
      options.instructions === threadInstructions ? startWorker(options) : startLead(options),
    startReview: () =>
      Effect.fail(new HostThreadError({ message: "Agent reviews are off on this device." })),
  }
}

const unavailable = Effect.fail(new HostThreadError({ message: "It isn't installed." }))

const harnesses = Effect.all([
  Config.String("GLASS_EVAL_FOLDER"),
  Config.String("GLASS_EVAL_CLAUDE"),
]).pipe(
  Effect.map(([folder, claudeCommand]) => {
    const missing = { ...scriptedAdapter(folder), models: unavailable }

    return { "claude-code": evalAdapter(folder, claudeCommand), pi: missing, codex: missing }
  }),
)

serveAgentHost(Effect.succeed(defaultHarnessSettings), () => harnesses.pipe(Effect.orDie)).pipe(
  Effect.scoped,
  Effect.provide([NodeServices.layer, takeGlassVariables()]),
  NodeRuntime.runMain,
)
