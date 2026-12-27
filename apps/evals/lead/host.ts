import {
  getSessionInfo,
  getSessionMessages,
  type Options,
  query,
  type SDKMessage,
  type SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk"
import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { defaultHarnessSettings } from "@glass/contracts"
import { Config, Effect, Redacted } from "effect"
import { appendFileSync } from "node:fs"
import type { HarnessAdapter } from "../../server/src/agentHost/adapter"
import { claudeAdapter, type ClaudeSdk } from "../../server/src/agentHost/claudeAdapter"
import { serveAgentHost } from "../../server/src/agentHost/serve"
import { isLead, scriptedAgent } from "./scriptedAgent"

const secrets = [process.env["CLAUDE_CODE_OAUTH_TOKEN"] ?? ""]

const redact = (text: string) =>
  secrets.reduce(
    (kept, secret) => (secret === "" ? kept : kept.replaceAll(secret, "[redacted]")),
    text,
  )

type Recorded =
  | SDKMessage
  | { readonly type: "options"; readonly systemPrompt: Options["systemPrompt"] }
  | { readonly type: "prompt"; readonly message: SDKUserMessage["message"] }

const recordingSdk = (file: string): ClaudeSdk => {
  const record = (entry: Recorded) => appendFileSync(file, `${redact(JSON.stringify(entry))}\n`)

  return {
    getSessionInfo,
    getSessionMessages,
    query: ({ prompt, options }) => {
      record({ type: "options", systemPrompt: options?.systemPrompt })

      const recorded = async function* () {
        // SAFETY: Glass always streams its prompts, and never sends one as a string.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- See SAFETY above.
        for await (const message of prompt as AsyncIterable<SDKUserMessage>) {
          record({ type: "prompt", message: message.message })
          yield message
        }
      }

      const session =
        options === undefined
          ? query({ prompt: recorded() })
          : query({ prompt: recorded(), options })

      return Object.assign(session, {
        [Symbol.asyncIterator]: async function* () {
          try {
            for (let next = await session.next(); !next.done; next = await session.next()) {
              if (next.value.type !== "stream_event") record(next.value)
              yield next.value
            }
          } finally {
            await session.return()
          }
        },
      })
    },
  }
}

const harnesses = Config.all({
  runner: Config.String("GLASS_EVAL_RUNNER"),
  claude: Config.String("GLASS_EVAL_CLAUDE"),
  trace: Config.String("GLASS_EVAL_TRACE"),
  realLead: Config.Boolean("GLASS_EVAL_REAL_LEAD"),
}).pipe(
  Effect.map(({ runner, claude, trace, realLead }) => {
    const scripted = scriptedAgent(runner, "claude-code")
    const real = claudeAdapter(claude, recordingSdk(trace))

    const leadOrScripted: HarnessAdapter = {
      ...scripted,
      start: (options) => {
        if (!realLead || !isLead(options.instructions)) return scripted.start(options)

        secrets.push(Redacted.value(options.tools.bearer))

        return real.start(options)
      },
    }

    return {
      "claude-code": leadOrScripted,
      pi: scriptedAgent(runner, "pi"),
      codex: scriptedAgent(runner, "codex"),
    }
  }),
)

serveAgentHost(Effect.succeed(defaultHarnessSettings), () => harnesses.pipe(Effect.orDie)).pipe(
  Effect.scoped,
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain,
)
