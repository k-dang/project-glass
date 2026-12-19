import { Clock, Effect, Layer } from "effect"
import { type Rpc, RpcClient, type RpcGroup, RpcSerialization } from "effect/rpc"
import { rpcSocket } from "@glass/contracts/rpcSocket"

const withRealTimeHeartbeat = Effect.provideService(Clock.Clock, Clock.Clock.defaultValue())

export const connectRpcClient = Effect.fnUntraced(function* <Rpcs extends Rpc.Any>(
  group: RpcGroup.RpcGroup<Rpcs>,
  url: string,
  headers: Readonly<Record<string, string>> = {},
) {
  const protocol = yield* Layer.build(
    RpcClient.layerProtocolSocket().pipe(
      Layer.provide(rpcSocket(url, headers)),
      Layer.provide(RpcSerialization.layerJson),
    ),
  ).pipe(withRealTimeHeartbeat)

  return yield* RpcClient.make(group).pipe(Effect.provideContext(protocol))
})
