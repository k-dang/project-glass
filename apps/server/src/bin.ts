import * as NodeSocket from "@effect/platform-node/NodeSocket"
import { Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { EventLoopStalls } from "./eventLoopStalls"
import { takeGlassVariables } from "./glassVariables"
import { ServerLive } from "./server"
import { ServerConfig } from "./ServerConfig"
import { runMain, wideEventsToStdoutAndOtlp } from "./wideEvents"

Layer.launch(
  ServerLive.pipe(
    Layer.provide(EventLoopStalls),
    Layer.provide(ServerConfig.layer),
    Layer.provide(NodeSocket.layerWebSocketConstructor),
    Layer.provide(takeGlassVariables()),
  ),
).pipe(runMain(wideEventsToStdoutAndOtlp("backend").pipe(Layer.provide(FetchHttpClient.layer))))
