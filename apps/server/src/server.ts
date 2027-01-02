import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { GlassRpcs, RPC_PATH, TOKEN_PARAM } from "@glass/contracts"
import { Context, Effect, type FileSystem, Layer } from "effect"
import { McpServer } from "effect/ai"
import { HttpRouter, HttpServer, HttpServerResponse, UrlParams } from "effect/http"
import type { ChildProcessSpawner } from "effect/process"
import { RpcSerialization, RpcServer } from "effect/rpc"
import { createServer } from "node:http"
import type { Socket } from "node:net"
import { listening } from "./diagnosticLog"
import { CliAccess, OwnerAccess, publishCliEndpoint } from "./access"
import { ActivityLog } from "./ActivityLog"
import { EventLog } from "./EventLog"
import { AgentReviews } from "./AgentReviews"
import { Asks } from "./Asks"
import { CheckoutRuns } from "./CheckoutRuns"
import { Checkouts } from "./Checkouts"
import { CompleteToDosOnMerge } from "./CompleteToDosOnMerge"
import { ThreadPullRequests } from "./ThreadPullRequests"
import { SandboxTunnelRoutes } from "./sandboxTunnelHttp"
import { ThreadFileRoutes } from "./threadFilesHttp"
import { VisualizationRoutes } from "./visualizationsHttp"
import { Visualizations } from "./Visualizations"
import { Threads } from "./Threads"
import { ThreadTurns } from "./ThreadTurns"
import { FeedbackNotes } from "./FeedbackNotes"
import { SquadNotes } from "./SquadNotes"
import { DatabaseLive } from "./Database"
import { Changes } from "./Changes"
import { CheckIns } from "./CheckIns"
import { Git } from "./git"
import { GitHubAuth } from "./github/GitHubAuth"
import { ClockSource } from "./ClockSource"
import { GitHubSource } from "./GitHubSource"
import { GlassSource } from "./GlassSource"
import { HarnessUpgrades } from "./HarnessUpgrades"
import { Highlights } from "./Highlights"
import { GitHubClient } from "./github/GitHubClient"
import { GlassRpcHandlers } from "./handlers"
import { GlassDocs } from "./GlassDocs"
import { GlobalChat } from "./GlobalChat"
import { LocalAgentHost } from "./LocalAgentHost"
import { LocalCheckouts } from "./LocalCheckouts"
import { Plugins } from "./Plugins"
import { Sandboxes } from "./Sandboxes"
import { ServerConfig } from "./ServerConfig"
import { LocalPlacement } from "./LocalPlacement"
import { GlassToolRelay } from "./mcp/GlassToolRelay"
import { McpCredentials } from "./mcp/McpCredentials"
import { McpOAuth } from "./mcp/McpOAuth"
import { OAuthRoutes } from "./mcp/oauthHttp"
import { GlassMcpTools, McpRoutes } from "./mcp/server"
import { OutsideAgents } from "./OutsideAgents"
import { Inbox } from "./Inbox"
import { NeedsYou } from "./NeedsYou"
import { AgentInputs } from "./AgentInputs"
import { FollowedRepositories } from "./FollowedRepositories"
import { PullRequestLists } from "./PullRequestLists"
import { PullRequestMirror } from "./PullRequestMirror"
import { PullRequestStatuses } from "./pullRequestStatus"
import { PullRequestWorkspaces } from "./PullRequestWorkspaces"
import { SinceLastLook } from "./SinceLastLook"
import { ReviewQueue } from "./ReviewQueue"
import { SettingsStore } from "./SettingsStore"
import { SavedPlaces } from "./SavedPlaces"
import { ThreadStandings } from "./ThreadStandings"
import { LocalSkills } from "./LocalSkills"
import { RecordSeenMerges } from "./mergePullRequest"
import { StartedWork } from "./StartedWork"
import { Storage } from "./Storage"
import { ToDos } from "./ToDos"
import { TrackedRepositories } from "./TrackedRepositories"
import { AgentRunners } from "./agentRunners"
import { ThreadNames } from "./ThreadNames"
import { Tours } from "./Tours"
import { Transcripts } from "./Transcripts"
import { WorktreeSetup } from "./WorktreeSetup"
import { ScheduleList } from "./ScheduleList"
import { Subscriptions } from "./Subscriptions"
import { Updates } from "./Updates"

const OwnerRoutes = Layer.mergeAll(
  RpcServer.layerHttp({ group: GlassRpcs, path: RPC_PATH, protocol: "websocket" }),
  HttpRouter.add("GET", "/health", HttpServerResponse.empty()),
  ThreadFileRoutes,
  SandboxTunnelRoutes,
  VisualizationRoutes,
).pipe(Layer.provide(OwnerAccess.layer))

export const createDrainingServer = () => {
  const server = createServer()
  const connections = new Map<Socket, { replies: number }>()

  server.on("connection", (socket) => {
    connections.set(socket, { replies: 0 })
    socket.once("close", () => connections.delete(socket))
  })

  server.on("request", ({ socket }, response) => {
    const connection = connections.get(socket)

    if (connection === undefined) return
    connection.replies++
    response.once("close", () => {
      connection.replies--

      if (!server.listening && connection.replies === 0) socket.destroySoon()
    })
  })

  const stopListening = server.close.bind(server)

  server.close = (closed) => {
    stopListening(closed)

    for (const [socket, { replies }] of connections) if (replies === 0) socket.destroy()

    return server
  }

  return server
}

const NodeServerLive = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig

    return NodeHttpServer.layer(createDrainingServer, {
      port: config.port,
      host: "127.0.0.1",
    })
  }),
)

type AgentRunnersLayer = Layer.Layer<
  AgentRunners,
  never,
  SettingsStore | ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem
>

const followReattachedHost = Layer.effectDiscard(
  Effect.gen(function* () {
    yield* Threads
    yield* GlobalChat
    yield* (yield* LocalAgentHost).followReattached
  }),
)

const ThreadsLive = followReattachedHost.pipe(
  Layer.provideMerge(Threads.layer),
  Layer.provideMerge(GlobalChat.layer),
  Layer.provide(LocalPlacement.layer),
  Layer.provide(WorktreeSetup.layer),
  Layer.provideMerge(Sandboxes.layer),
  Layer.provide(ThreadTurns.layer),
  Layer.provide(FeedbackNotes.layer),
  Layer.provideMerge(Layer.merge(SquadNotes.layer, GlassDocs.layer)),
  Layer.provide(LocalAgentHost.layer),
  Layer.provideMerge(Subscriptions.layer),
  Layer.provideMerge(Transcripts.layer),
  Layer.provide(ToDos.layer),
  Layer.provideMerge(LocalCheckouts.layer),
)

type McpToolsLayer = Layer.Layer<never, never, Layer.Services<typeof GlassMcpTools>>

type CheckoutsLayer = Layer.Layer<Checkouts, never, Layer.Services<typeof Checkouts.layer>>

const services = (
  agentRunners: AgentRunnersLayer,
  mcpTools: McpToolsLayer,
  checkouts: CheckoutsLayer,
  git: typeof Git.layer,
  plugins: typeof Plugins.layer,
) =>
  Layer.mergeAll(
    GlassRpcHandlers,
    mcpTools.pipe(Layer.provide(McpServer.McpServer.layer)),
    GlassSource,
    ClockSource,
    CompleteToDosOnMerge,
    RecordSeenMerges,
    Updates,
  )
    .pipe(
      Layer.provide(
        Layer.merge(Inbox.layer, NeedsYou.layer).pipe(Layer.provideMerge(GitHubSource.layer)),
      ),
      Layer.provide(
        Layer.mergeAll(Highlights.layer, StartedWork.layer).pipe(
          Layer.provideMerge(ThreadStandings.layer),
          Layer.provideMerge(ThreadPullRequests.layer),
        ),
      ),
      Layer.provideMerge(Layer.merge(ScheduleList.layer, HarnessUpgrades.layer)),
      Layer.provide(PullRequestLists.layer),
      Layer.provide(TrackedRepositories.layer),
      Layer.provide(SinceLastLook.layer.pipe(Layer.provideMerge(PullRequestMirror.layer))),
      Layer.provide(ToDos.layer),
      Layer.provide(SavedPlaces.layer),
      Layer.provide(PullRequestWorkspaces.layer),
      Layer.provide(ReviewQueue.layer),
      Layer.provide(Tours.layer),
      Layer.provide(AgentReviews.layer),
      Layer.provide(Asks.layer),
      Layer.provideMerge(Visualizations.layer.pipe(Layer.provideMerge(ThreadsLive))),
      Layer.provideMerge(LocalSkills.layer),
      Layer.provide(plugins),
      Layer.provide(CheckoutRuns.layer),
      Layer.provide(checkouts),
      Layer.provideMerge(
        CheckIns.layer.pipe(Layer.provide(Changes.layer), Layer.provide(FeedbackNotes.layer)),
      ),
      Layer.provide(git),
    )
    .pipe(
      Layer.provide(PullRequestStatuses.layer),
      Layer.provide(ThreadNames.layer),
      Layer.provide(agentRunners),
      Layer.provide(Layer.mergeAll(ActivityLog.layer, EventLog.layer, Storage.layer)),
      Layer.provideMerge(OutsideAgents.layer),
      Layer.provideMerge(McpOAuth.layer),
      Layer.provideMerge(GlassToolRelay.layer),
      Layer.provide(DatabaseLive),
      Layer.provide(FollowedRepositories.layer),
      Layer.provide(SettingsStore.layer),
      Layer.provide(GitHubClient.layer),
      Layer.provide(GitHubAuth.layer),
      Layer.provideMerge(McpCredentials.layer),
      Layer.provideMerge(AgentInputs.layer),
    )

const listener = HttpRouter.serve(Layer.mergeAll(OwnerRoutes, McpRoutes, OAuthRoutes), {
  disableLogger: true,
  disableListenLog: true,
}).pipe(
  Layer.provideMerge(NodeServerLive),
  Layer.tap((context) =>
    Effect.gen(function* () {
      const { address } = Context.get(context, HttpServer.HttpServer)

      if ("port" in address) {
        yield* publishCliEndpoint(address.port)
        yield* listening(address.port)
      }

      const inputs = yield* AgentInputs
      const checkIns = yield* CheckIns

      yield* Effect.addFinalizer(() =>
        Effect.all([inputs.close, checkIns.close], { concurrency: "unbounded" }),
      )
    }),
  ),
)

export const serve = (
  agentRunners: AgentRunnersLayer,
  mcpTools: McpToolsLayer,
  checkouts: CheckoutsLayer,
  git: typeof Git.layer = Git.layer,
  plugins: typeof Plugins.layer = Plugins.layer,
) =>
  listener.pipe(
    Layer.provideMerge(services(agentRunners, mcpTools, checkouts, git, plugins)),
    Layer.provide(CliAccess.layer),
    Layer.provide(RpcSerialization.layerJson),
    Layer.provide(NodeServices.layer),
    Layer.provide(Layer.succeed(UrlParams.CurrentRedactedNames)([TOKEN_PARAM])),
  )

export const ServerLive = serve(AgentRunners.layer, GlassMcpTools, Checkouts.layer)
