import { Effect } from "effect"
import { type CodexAppServer, type CodexAppServerOptions, startCodexAppServer } from "./appServer"
import { defaultsOf } from "./codexSettings"
import type { Model, RequestResult } from "./protocol"

export const signedOut = "Codex isn't signed in. Run codex login in a terminal."

export const connectCodex = Effect.fnUntraced(function* ({
  experimental = false,
  ...options
}: CodexAppServerOptions & { readonly experimental?: boolean }) {
  const server = yield* startCodexAppServer(options)

  const { codexHome, userAgent } = yield* server.request("initialize", {
    clientInfo: { name: "glass", title: "Glass", version: "1" },
    capabilities: experimental ? { experimentalApi: true, requestAttestation: false } : null,
  })

  yield* server.notify("initialized")

  return { server, codexHome, userAgent }
})

export const isSignedOut = (server: CodexAppServer) =>
  server
    .request("account/read", {})
    .pipe(Effect.map(({ account, requiresOpenaiAuth }) => account === null && requiresOpenaiAuth))

export const listModels = Effect.fnUntraced(function* (server: CodexAppServer, cwd?: string) {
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

export const userMcpServers = (server: CodexAppServer) =>
  server
    .request("config/read", {})
    .pipe(Effect.map(({ config }) => Object.keys(config.mcp_servers ?? {})))
