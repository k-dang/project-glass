import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer"
import * as NodeSocket from "@effect/platform-node/NodeSocket"
import { assert, it } from "@effect/vitest"
import { NO_HOST_CONNECTION_STATUS, SANDBOX_TUNNEL_PATH, SandboxPlace } from "@glass/contracts"
import { Context, Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { Socket } from "effect/socket"
import { createServer as createHttpServer } from "node:http"
import { createServer } from "node:net"
import { eventually } from "../test/eventually"
import { portOf } from "../test/ports"
import { threadServicesFixture } from "../test/threadServicesFixture"
import { Sandboxes } from "./Sandboxes"
import { SandboxTunnelRoutes } from "./sandboxTunnelHttp"
import { openTunnelEnd } from "./tunnel"

type Fixture = Effect.Success<typeof threadServicesFixture>

const sandbox = SandboxPlace.make({ providerId: "fake" })

const backendOf = (f: Fixture) =>
  Layer.build(
    HttpRouter.serve(SandboxTunnelRoutes, { disableLogger: true, disableListenLog: true }).pipe(
      Layer.provide(Layer.succeed(Sandboxes, f.sandboxesService)),
      Layer.provideMerge(NodeHttpServer.layer(createHttpServer, { port: 0, host: "127.0.0.1" })),
    ),
  ).pipe(
    Effect.map((services) =>
      HttpServer.formatAddress(Context.get(services, HttpServer.HttpServer).address),
    ),
  )

const echoingApp = Effect.acquireRelease(
  Effect.sync(() => createServer((socket) => socket.pipe(socket))),
  (server) => Effect.sync(() => server.close()),
).pipe(
  Effect.flatMap((server) =>
    Effect.callback<number>((resume) => {
      server.listen(0, "127.0.0.1", () => resume(Effect.succeed(portOf(server))))
    }),
  ),
)

const tunnelUrl = (backend: string, threadId: string, port: number) =>
  `${backend}${SANDBOX_TUNNEL_PATH}/${threadId}/${port}`

const openTunnel = (backend: string, threadId: string, port: number) =>
  Socket.makeWebSocket(tunnelUrl(backend, threadId, port).replace(/^http/, "ws")).pipe(
    Effect.flatMap(openTunnelEnd),
    Effect.provide(NodeSocket.layerWebSocketConstructor),
  )

const sandboxedThread = Effect.fnUntraced(function* (f: Fixture) {
  const thread = yield* f.create(null, "pi", sandbox)
  yield* f.started

  return thread
})

it.live("carries bytes from the backend's tunnel to a port in the Sandbox and back", () =>
  Effect.gen(function* () {
    const f = yield* threadServicesFixture
    const backend = yield* backendOf(f)
    const thread = yield* sandboxedThread(f)
    const port = yield* echoingApp

    const pane = yield* openTunnel(backend, thread.id, port)
    yield* pane.writer.write(new TextEncoder().encode("hello"))

    assert.equal(Buffer.concat(yield* pane.pull).toString(), "hello")
  }),
)

it.live("refuses a tunnel to the agent host's own port", () =>
  Effect.gen(function* () {
    const f = yield* threadServicesFixture
    const backend = yield* backendOf(f)
    const thread = yield* sandboxedThread(f)

    const refused = yield* openTunnel(backend, thread.id, f.sandboxes.hostPort(thread.id)).pipe(
      Effect.flip,
    )

    assert.equal(refused.reason._tag, "SocketOpenError")
  }),
)

it.live(
  "refuses a tunnel without asking the Sandbox provider when no agent host is connected",
  () =>
    Effect.gen(function* () {
      const f = yield* threadServicesFixture
      const backend = yield* backendOf(f)
      const thread = yield* sandboxedThread(f)
      const port = yield* echoingApp

      f.sandboxes.configure({ stall: "target" })
      yield* f.sandboxes.stopHost(thread.id)

      yield* eventually(
        Effect.promise(() => fetch(tunnelUrl(backend, thread.id, port))).pipe(
          Effect.map((response) => assert.equal(response.status, NO_HOST_CONNECTION_STATUS)),
        ),
      )
      f.sandboxes.configure({})
    }),
)
