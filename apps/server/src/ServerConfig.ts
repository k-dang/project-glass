import { Config, Context, Effect, Layer, Redacted } from "effect"
import { homedir } from "node:os"
import { join } from "node:path"
import { hideFromLog } from "./logSecrets"
import { bundledEntry } from "./processes"

export const Deadlines = Context.Reference<{
  readonly tourMs: number
  readonly agentReviewMs: number
  readonly askMs: number
  readonly checkoutMs: number
  readonly threadNameMs: number
}>("@glass/server/Deadlines", {
  defaultValue: () => ({
    tourMs: 900_000,
    agentReviewMs: 900_000,
    askMs: 300_000,
    checkoutMs: 300_000,
    threadNameMs: 60_000,
  }),
})

export class ServerConfig extends Context.Service<
  ServerConfig,
  {
    readonly port: number
    readonly token: Redacted.Redacted
    readonly rendererOrigin: string | undefined
    readonly githubApiUrl: string
    readonly agentHostBundle: string
    readonly gitRemote: string
    readonly dataDirectory: string
    readonly homeDirectory: string
    readonly logFile: string
  }
>()("@glass/server/ServerConfig") {
  static readonly layer = Layer.effect(
    ServerConfig,
    Effect.gen(function* () {
      const port = yield* Config.Int("GLASS_PORT")
      const token = yield* Config.Redacted("GLASS_TOKEN")
      hideFromLog(Redacted.value(token))

      const gitRemote = yield* Config.String("GLASS_GIT_REMOTE").pipe(
        Config.withDefault("https://github.com"),
      )

      const rendererOrigin = yield* Config.String("GLASS_RENDERER_ORIGIN").pipe(
        Config.withDefault(undefined),
      )

      const githubApiUrl = yield* Config.String("GLASS_GITHUB_API_URL").pipe(
        Config.withDefault("https://api.github.com"),
      )

      const homeDirectory =
        (yield* Config.String("GLASS_HOME").pipe(Config.withDefault(""))) || homedir()

      const dataDirectory = join(homeDirectory, ".project-glass")

      const agentHostBundle = yield* Config.String("GLASS_AGENT_HOST_BUNDLE").pipe(
        Config.withDefault(bundledEntry("agentHost", import.meta.url)),
      )

      return ServerConfig.of({
        port,
        token,
        rendererOrigin,
        githubApiUrl,
        agentHostBundle,
        gitRemote,
        dataDirectory,
        homeDirectory,
        logFile: join(dataDirectory, "backend.log"),
      })
    }),
  )
}

export const globalChatSessionDirectory = ServerConfig.pipe(
  Effect.map(({ dataDirectory }) => join(dataDirectory, "global-conversation")),
)
