import { GlobalChat } from "../src/GlobalChat"
import * as NodeSocket from "@effect/platform-node/NodeSocket"
import {
  ActivityPullRequest,
  GlassRpcs,
  PullRequestOpened,
  type PullRequestRef,
  RPC_PATH,
  TOKEN_PARAM,
} from "@glass/contracts"
import { Context, Effect, Exit, Layer, Option, Scope } from "effect"
import { HttpServer } from "effect/http"
import { Socket } from "effect/socket"
import { mkdtemp, realpath } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, vi } from "vite-plus/test"
import { useMigratedDatabase } from "./useMigratedDatabase"
import { connectRpcClient } from "../src/rpcSocket"
import { GlassToolRelay } from "../src/mcp/GlassToolRelay"
import { McpCredentials } from "../src/mcp/McpCredentials"
import { OutsideAgents } from "../src/OutsideAgents"
import { startFakeGitHub } from "./fakeGitHub"
import { removeGlassHome } from "./glassHome"
import { testConfig } from "./testConfig"
import { testServer, type TestServerOptions } from "./testServer"
import { VIEWER } from "./fakePullRequest"
import { until } from "./until.ts"

export const LAUNCH_TOKEN = "test-launch-token"

export const RENDERER_ORIGIN = "glass://app"

export const stubHome = (home: string) => {
  vi.stubEnv("HOME", home)
  vi.stubEnv("USERPROFILE", home)
  vi.stubEnv("PI_CODING_AGENT_DIR", join(home, ".pi", "agent"))
}

export const isolatedHome = Effect.acquireRelease(
  Effect.promise(() => mkdtemp(join(tmpdir(), "glass-test-")).then((made) => realpath(made))),
  (directory) => Effect.promise(() => removeGlassHome(directory)),
)

afterEach(() => vi.unstubAllEnvs())

export const startBackend = Effect.fnUntraced(function* (
  env: Record<string, string>,
  homeDirectory?: string,
  overrides?: TestServerOptions,
) {
  const webSocketConstructor = yield* Effect.serviceOption(Socket.WebSocketConstructor).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () =>
          Socket.WebSocketConstructor.pipe(Effect.provide(NodeSocket.layerWebSocketConstructor)),
        onSome: Effect.succeed,
      }),
    ),
  )

  const home = homeDirectory ?? (yield* isolatedHome)
  stubHome(home)
  yield* Effect.sync(() => useMigratedDatabase(join(home, ".project-glass")))

  const github =
    "GLASS_GITHUB_API_URL" in env
      ? {}
      : { GH_TOKEN: VIEWER.token, GLASS_GITHUB_API_URL: (yield* startFakeGitHub()).url }

  const services = yield* Layer.build(
    testServer(overrides).pipe(
      Layer.provide(
        testConfig({
          GLASS_TOKEN: LAUNCH_TOKEN,
          GLASS_RENDERER_ORIGIN: RENDERER_ORIGIN,
          GLASS_HOME: home,
          GLASS_GIT_REMOTE: join(home, "no-git-remote"),
          ...github,
          ...env,
        }),
      ),
    ),
  ).pipe(Effect.provideService(Socket.WebSocketConstructor, webSocketConstructor))

  const baseUrl = HttpServer.formatAddress(Context.get(services, HttpServer.HttpServer).address)

  const rpcUrl = `${baseUrl.replace(/^http/, "ws")}${RPC_PATH}?${TOKEN_PARAM}=${LAUNCH_TOKEN}`

  const client = yield* connectRpcClient(GlassRpcs, rpcUrl).pipe(
    Effect.provideService(Socket.WebSocketConstructor, webSocketConstructor),
  )

  return {
    baseUrl,
    client,
    mcpCredentials: Context.get(services, McpCredentials),
    glassToolRelay: Context.get(services, GlassToolRelay),
    globalChat: Context.get(services, GlobalChat),
    outsideAgents: Context.get(services, OutsideAgents),
  }
})

export type Backend = Effect.Success<ReturnType<typeof startBackend>>

export const restartableBackend = Effect.fnUntraced(function* (
  env: Record<string, string>,
  home: string,
  overrides?: TestServerOptions,
) {
  const services = yield* Effect.context()
  let running: Scope.Closeable | null = null

  yield* Effect.addFinalizer((exit) =>
    running === null ? Effect.void : Scope.close(running, exit),
  )

  const quit = Effect.suspend(() => {
    const stopping = running
    running = null

    return stopping === null ? Effect.void : Scope.close(stopping, Exit.void)
  })

  const restart = Effect.gen(function* () {
    yield* quit
    const scope = yield* Scope.make()
    running = scope

    return yield* startBackend(env, home, overrides).pipe(
      Scope.provide(scope),
      Effect.provideContext(services),
    )
  })

  return { ...(yield* restart), quit, restart }
})

export const startSignedInBackend = Effect.gen(function* () {
  const github = yield* startFakeGitHub()

  const { client } = yield* startBackend({
    GH_TOKEN: VIEWER.token,
    GLASS_GITHUB_API_URL: github.url,
  })

  return { github, client }
})

type Client = Backend["client"]

export const savedQueue = (client: Client) => until(client.WatchQueue())

export const openPullRequest = Effect.fnUntraced(function* (client: Client, ref: PullRequestRef) {
  const workspace = yield* client.LoadPullRequest({ pullRequest: ref })
  const { pullRequest, revision } = workspace

  yield* client.RecordActivity(
    PullRequestOpened.make({
      pullRequest: new ActivityPullRequest({
        ref: pullRequest.ref,
        title: pullRequest.title,
        revision,
      }),
    }),
  )

  return workspace
})
