import { Effect, Layer } from "effect"
import { Socket } from "effect/socket"

const safeToCloseWhileConnecting = Layer.effect(
  Socket.WebSocketConstructor,
  Effect.gen(function* () {
    const make = yield* Socket.WebSocketConstructor

    return (url, options) => {
      const socket = make(url, options)
      socket.addEventListener("error", () => {})

      return socket
    }
  }),
)

export const rpcSocket = (url: string, headers: Readonly<Record<string, string>>) =>
  Socket.layerWebSocket(url, { headers }).pipe(Layer.provide(safeToCloseWhileConnecting))
