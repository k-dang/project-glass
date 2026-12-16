import { Effect } from "effect"
import { type HttpServerRequest, HttpServerResponse } from "effect/http"
import { Socket } from "effect/socket"

const PORT = /^[1-9]\d{0,4}$/

export const tunnelPortOf = (text: string | undefined) => {
  const port = text !== undefined && PORT.test(text) ? Number(text) : null

  return port !== null && port <= 65_535 ? port : null
}

export const refuseTunnel = (status: number, message: string) =>
  HttpServerResponse.text(message, { status })

export const openTunnelEnd = (socket: Socket.Socket) =>
  Effect.all({ pull: Socket.readerBytes(socket), writer: socket.writer }, { concurrency: 1 })

export const carryTo = (request: HttpServerRequest.HttpServerRequest, far: Socket.Socket) =>
  Effect.gen(function* () {
    const there = yield* openTunnelEnd(far)
    const pane = yield* openTunnelEnd(yield* request.upgrade)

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
