import * as NodeSocket from "@effect/platform-node/NodeSocket"
import { Effect, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { flushCompileCache } from "node:module"
import { reportReady } from "./desktopMain"
import { EventLoopStalls } from "./eventLoopStalls"
import { takeGlassVariables } from "./glassVariables"
import { ServerLive } from "./server"
import { ServerConfig } from "./ServerConfig"
import { runMain, wideEventsToStdoutAndOtlp } from "./wideEvents"

Layer.launch(
  ServerLive.pipe(
    Layer.tap(() => Effect.sync(flushCompileCache).pipe(Effect.andThen(reportReady))),
    Layer.provide(EventLoopStalls),
    Layer.provide(ServerConfig.layer),
    Layer.provide(NodeSocket.layerWebSocketConstructor),
    Layer.provide(takeGlassVariables()),
  ),
).pipe(runMain(wideEventsToStdoutAndOtlp("backend").pipe(Layer.provide(FetchHttpClient.layer))))
