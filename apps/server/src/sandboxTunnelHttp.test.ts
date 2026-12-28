import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer"
import * as NodeSocket from "@effect/platform-node/NodeSocket"
import * as NodeWS from "@effect/platform-node/NodeWS"
import { assert, it } from "@effect/vitest"
import { NO_HOST_CONNECTION_STATUS, SANDBOX_TUNNEL_PATH, SandboxPlace } from "@glass/contracts"
import { Context, Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { Socket } from "effect/socket"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { createServer as createHttpServer } from "node:http"
import { createServer, type Socket as NetSocket } from "node:net"
import type { Duplex } from "node:stream"
import { eventually } from "../test/eventually"
import { listenLocally, portOf } from "../test/ports"
import { threadServicesFixture } from "../test/threadServicesFixture"
import { nativeSleep } from "../test/until"
import { Sandboxes } from "./Sandboxes"
import { SandboxTunnelRoutes } from "./sandboxTunnelHttp"
import { openTunnelEnd, webSocketTunnel } from "./tunnel"

type Fixture = Effect.Success<typeof threadServicesFixture>

const sandbox = SandboxPlace.make({ providerId: "fake" })

const backendOf = (f: Fixture) =>
  Layer.build(
    HttpRouter.serve(SandboxTunnelRoutes, { disableLogger: true, disableListenLog: true }).pipe(
      Layer.provide(Layer.succeed(Sandboxes, f.sandboxesService)),
      Layer.provideMerge(
        NodeHttpServer.layer(createHttpServer, {
          port: 0,
          host: "127.0.0.1",
          websocket: { perMessageDeflate: true },
        }),
      ),
    ),
  ).pipe(
    Effect.map((services) =>
      HttpServer.formatAddress(Context.get(services, HttpServer.HttpServer).address),
    ),
  )

const appThat = (onConnection: (socket: NetSocket) => void) =>
  Effect.acquireRelease(
    Effect.sync(() => createServer(onConnection)),
    (server) => Effect.sync(() => server.close()),
  ).pipe(
    Effect.flatMap((server) =>
      Effect.callback<number>((resume) => {
        server.listen(0, "127.0.0.1", () => resume(Effect.succeed(portOf(server))))
      }),
    ),
  )

const echoingApp = appThat((socket) => socket.pipe(socket))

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

const CHUNK = 64 * 1024

const CHUNKS = 2048

const FAR_ABOVE_SYSTEM_BUFFERS = (CHUNK * CHUNKS) / 2

const chunkAt = (index: number) => Buffer.alloc(CHUNK, index % 251)

const digestOfAll = () => {
  const hash = createHash("sha256")

  for (let index = 0; index < CHUNKS; index++) hash.update(chunkAt(index))

  return hash.digest("hex")
}

const sendAll = (to: Duplex) => {
  const progress = { sent: 0 }

  const sendFrom = (index: number) => {
    if (index === CHUNKS) {
      to.end()

      return
    }

    to.write(chunkAt(index), (error) => {
      if (error) return

      progress.sent += CHUNK
      sendFrom(index + 1)
    })
  }

  sendFrom(0)

  return progress
}

const receiveAll = (from: Duplex) =>
  Effect.callback<string>((resume) => {
    const hash = createHash("sha256")
    let received = 0

    from.on("data", (chunk: Buffer) => {
      hash.update(chunk)
      received += chunk.length

      if (received === CHUNK * CHUNKS) resume(Effect.succeed(hash.digest("hex")))
    })
  })

const sentOnceStill = Effect.fnUntraced(function* (progress: { readonly sent: number }) {
  let last = -1
  let still = 0

  while (still < 10) {
    yield* nativeSleep(20)
    still = progress.sent > 0 && progress.sent === last ? still + 1 : 0
    last = progress.sent
  }

  return last
})

const stalledTunnel = Effect.gen(function* () {
  const f = yield* threadServicesFixture
  const backend = yield* backendOf(f)
  const thread = yield* sandboxedThread(f)
  const accepted = Promise.withResolvers<NetSocket>()
  const port = yield* appThat(accepted.resolve)

  const pane = yield* Effect.acquireRelease(
    Effect.promise(async () => {
      const socket = new NodeWS.WebSocket(tunnelUrl(backend, thread.id, port))
      await once(socket, "open")

      return NodeWS.createWebSocketStream(socket)
    }),
    (stream) => Effect.sync(() => stream.destroy()),
  )

  const app = yield* Effect.acquireRelease(
    Effect.promise(() => accepted.promise),
    (socket) => Effect.sync(() => socket.destroy()),
  )

  return { pane, app }
})

for (const [sender, receiver] of [
  ["app", "pane"],
  ["pane", "app"],
] as const)
  it.live(`holds the ${sender} back while the ${receiver} isn't reading, and loses nothing`, () =>
    Effect.gen(function* () {
      const ends = yield* stalledTunnel

      assert.isBelow(yield* sentOnceStill(sendAll(ends[sender])), FAR_ABOVE_SYSTEM_BUFFERS)
      assert.equal(yield* receiveAll(ends[receiver]), digestOfAll())
    }),
  )

it.live("lets go of the app when the pane goes away while the tunnel is stalled", () =>
  Effect.gen(function* () {
    const { pane, app } = yield* stalledTunnel

    yield* sentOnceStill(sendAll(app))

    app.on("error", () => undefined)

    yield* Effect.callback<void>((resume) => {
      app.once("close", () => resume(Effect.void))
      pane.destroy()
    })
  }),
)

it.live("refuses compression from the server at the tunnel's far end", () =>
  Effect.gen(function* () {
    const server = createHttpServer()
    const webSockets = new NodeWS.WebSocketServer({ server, perMessageDeflate: true })
    const url = yield* listenLocally(server)
    const connected = Promise.withResolvers<NodeWS.WebSocket>()
    webSockets.once("connection", connected.resolve)

    yield* Effect.flatMap(webSocketTunnel(url.replace(/^http/, "ws"), {}), openTunnelEnd)

    assert.equal((yield* Effect.promise(() => connected.promise)).extensions, "")
  }),
)
