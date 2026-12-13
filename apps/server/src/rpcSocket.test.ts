import * as NodeSocket from "@effect/platform-node/NodeSocket"
import { it } from "@effect/vitest"
import { Deferred, Effect } from "effect"
import { createServer } from "node:net"
import { AgentHostRpcs } from "./agentHost/protocol"
import { portOf } from "../test/ports"
import { connectRpcClient } from "./rpcSocket"

it.live("closes a client whose socket never finished connecting without an uncaught error", () =>
  Effect.gen(function* () {
    const connected = yield* Deferred.make<void>()
    const hungUp = yield* Deferred.make<void>()

    const silent = yield* Effect.acquireRelease(
      Effect.callback<ReturnType<typeof createServer>>((resume) => {
        const server = createServer((socket) => {
          Deferred.doneUnsafe(connected, Effect.void)
          socket.on("error", () => {})
          socket.on("close", () => Deferred.doneUnsafe(hungUp, Effect.void))
        })

        server.listen(0, "127.0.0.1", () => resume(Effect.succeed(server)))
      }),
      (server) => Effect.sync(() => server.close()),
    )

    yield* Effect.scoped(
      connectRpcClient(AgentHostRpcs, `ws://127.0.0.1:${portOf(silent)}/rpc`).pipe(
        Effect.andThen(Deferred.await(connected)),
      ),
    )

    yield* Deferred.await(hungUp)
  }).pipe(Effect.scoped, Effect.provide(NodeSocket.layerWebSocketConstructor)),
)
