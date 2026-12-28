import { Effect, Layer } from "effect"
import { type Rpc, RpcClient, type RpcGroup, RpcSerialization } from "effect/rpc"
import { Socket } from "effect/socket"
import { rpcSocket } from "@glass/contracts/rpcSocket"
import { inRealTime } from "./realTime"

const checkedSocket = (
  url: string,
  headers: Readonly<Record<string, string>>,
  beforeEachConnection: Effect.Effect<void, Socket.SocketError>,
) =>
  Layer.effect(
    Socket.Socket,
    Effect.map(Socket.Socket, ({ reader, writer }) =>
      Socket.make({ reader: Effect.andThen(beforeEachConnection, reader), writer }),
    ),
  ).pipe(Layer.provide(rpcSocket(url, headers)))

export const connectRpcClient = Effect.fnUntraced(function* <Rpcs extends Rpc.Any>(
  group: RpcGroup.RpcGroup<Rpcs>,
  url: string,
  headers: Readonly<Record<string, string>> = {},
  beforeEachConnection: Effect.Effect<void, Socket.SocketError> = Effect.void,
) {
  const protocol = yield* Layer.build(
    RpcClient.layerProtocolSocket().pipe(
      Layer.provide(checkedSocket(url, headers, beforeEachConnection)),
      Layer.provide(RpcSerialization.layerJson),
    ),
  ).pipe(inRealTime)

  return yield* RpcClient.make(group).pipe(Effect.provideContext(protocol))
})
