import { Clock, Effect, Layer } from "effect"
import { type Rpc, RpcClient, type RpcGroup, RpcSerialization } from "effect/rpc"
import { Socket } from "effect/socket"

// WARNING: ws reports closing a socket that is still connecting as an "error" event, and Node throws one nobody listens for as an uncaught exception.
const quietWhenClosedEarly = Layer.effect(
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

const withRealTimeHeartbeat = Effect.provideService(Clock.Clock, Clock.Clock.defaultValue())

export const connectRpcClient = Effect.fnUntraced(function* <Rpcs extends Rpc.Any>(
  group: RpcGroup.RpcGroup<Rpcs>,
  url: string,
  headers: Readonly<Record<string, string>> = {},
) {
  const protocol = yield* Layer.build(
    RpcClient.layerProtocolSocket().pipe(
      Layer.provide(Socket.layerWebSocket(url, { headers })),
      Layer.provide(quietWhenClosedEarly),
      Layer.provide(RpcSerialization.layerJson),
    ),
  ).pipe(withRealTimeHeartbeat)

  return yield* RpcClient.make(group).pipe(Effect.provideContext(protocol))
})
