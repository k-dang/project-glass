import * as NodeHttpServerRequest from "@effect/platform-node/NodeHttpServerRequest"
import * as NodeWS from "@effect/platform-node/NodeWS"
import { Effect } from "effect"
import { type HttpServerRequest, HttpServerResponse } from "effect/http"
import { Socket } from "effect/socket"
import type { Socket as NetSocket } from "node:net"

const PORT = /^[1-9]\d{0,4}$/

export const tunnelPortOf = (text: string | undefined) => {
  const port = text !== undefined && PORT.test(text) ? Number(text) : null

  return port !== null && port <= 65_535 ? port : null
}

export const refuseTunnel = (status: number, message: string) =>
  HttpServerResponse.text(message, { status })

export const openTunnelEnd = (socket: Socket.Socket) =>
  Effect.all({ pull: Socket.readerBytes(socket), writer: socket.writer }, { concurrency: 1 })

const connectionClosed = new Socket.SocketError({
  reason: new Socket.SocketWriteError({ cause: new Error("The connection closed") }),
})

const drained = (connection: NetSocket) =>
  Effect.callback<void, Socket.SocketError>((resume) => {
    const stopWaiting = () => connection.off("drain", settle).off("close", settle)

    const settle = () => {
      if (connection.writableNeedDrain) return

      stopWaiting()
      resume(connection.destroyed ? Effect.fail(connectionClosed) : Effect.void)
    }

    connection.on("drain", settle).on("close", settle)
    settle()

    return Effect.sync(stopWaiting)
  })

// WARNING: Effect's WebSocket writes don't wait for their bytes to leave, so wait on the connection under them. Keep compression off, or `ws` queues where this can't see.
const awaitingDrain = (socket: Socket.Socket, connection: () => NetSocket | undefined) => {
  const settled = Effect.suspend(() => {
    const open = connection()

    return open === undefined ? Effect.fail(connectionClosed) : drained(open)
  })

  return Socket.make({
    reader: socket.reader,
    writer: Effect.map(socket.writer, ({ write, writeAll }) => ({
      write: (chunk) => Effect.andThen(write(chunk), settled),
      writeAll: (chunks) => Effect.andThen(writeAll(chunks), settled),
    })),
  })
}

// WARNING: Reads on Node's global WebSocket can't be paused, so a tunnel needs `ws`.
export const webSocketTunnel = (url: string, headers: Readonly<Record<string, string>>) =>
  Effect.suspend(() => {
    let connection: NetSocket | undefined

    return Socket.makeWebSocket(url).pipe(
      Effect.provideService(Socket.WebSocketConstructor, (address) => {
        const socket = new NodeWS.WebSocket(address, { headers, perMessageDeflate: false })

        socket.once("upgrade", (response) => {
          connection = response.socket
        })

        return socket
      }),
      Effect.map((socket) => awaitingDrain(socket, () => connection)),
    )
  })

export const carryTo = (request: HttpServerRequest.HttpServerRequest, far: Socket.Socket) =>
  Effect.gen(function* () {
    const there = yield* openTunnelEnd(far)
    const { socket } = NodeHttpServerRequest.toIncomingMessage(request)
    const pane = yield* openTunnelEnd(awaitingDrain(yield* request.upgrade, () => socket))

    yield* Effect.raceFirst(
      pane.pull.pipe(Effect.flatMap(there.writer.writeAll), Effect.forever),
      there.pull.pipe(Effect.flatMap(pane.writer.writeAll), Effect.forever),
    ).pipe(Effect.ignore)

    return HttpServerResponse.empty()
  }).pipe(
    Effect.catchTag("SocketError", () =>
      Effect.succeed(refuseTunnel(502, "Nothing answered on that port.")),
    ),
    Effect.scoped,
  )
