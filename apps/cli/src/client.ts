import * as NodeSocket from "@effect/platform-node/NodeSocket"
import { CLI_FILE, CliEndpoint, GlassRpcs, RPC_PATH } from "@glass/contracts"
import { rpcSocket } from "@glass/contracts/rpcSocket"
import { Data, Effect, FileSystem, Layer, Option, Schedule, Schema, Stream } from "effect"
import { RpcClient, RpcSerialization } from "effect/rpc"
import { homedir } from "node:os"
import { join } from "node:path"

export class CliProblem extends Data.TaggedError("CliProblem")<{ readonly message: string }> {}

const notRunning = new CliProblem({ message: "Glass isn't running. Open Glass and try again." })

export const connect = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = join(process.env["GLASS_HOME"] || homedir(), ".project-glass", CLI_FILE)

  const { port, token, pid, id } = yield* fs.readFileString(path).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(CliEndpoint)),
    Effect.mapError(() => notRunning),
  )

  yield* Effect.try({ try: () => process.kill(pid, 0), catch: () => notRunning })

  const protocol = RpcClient.layerProtocolSocket({ retryPolicy: Schedule.recurs(0) }).pipe(
    Layer.provide(
      rpcSocket(`ws://127.0.0.1:${port}${RPC_PATH}`, {
        authorization: `Bearer ${token}`,
      }),
    ),
    Layer.provide(NodeSocket.layerWebSocketConstructor),
    Layer.provide(RpcSerialization.layerJson),
  )

  const client = yield* RpcClient.make(GlassRpcs).pipe(
    Effect.provideContext(yield* Layer.build(protocol)),
  )

  const actual = yield* client.GetBackendId().pipe(
    Effect.timeout("5 seconds"),
    Effect.mapError(() => notRunning),
  )

  if (actual !== id) return yield* notRunning

  return client
})

export type Client = Effect.Success<typeof connect>

export const first = <A, E, R>(stream: Stream.Stream<A, E, R>) =>
  Stream.runHead(stream).pipe(
    Effect.flatMap(
      Option.match({
        onSome: Effect.succeed,
        onNone: () => Effect.fail(new CliProblem({ message: "Glass stopped sending updates." })),
      }),
    ),
  )
