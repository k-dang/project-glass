import { Effect, type FileSystem, Predicate, Schema } from "effect"
import { Rpc } from "effect/rpc"
import { join } from "node:path"

export const HOST_TOKEN_HEADER = "x-glass-host-token"

export const HEALTH_PATH = "/healthz"

export const SHUTDOWN_PATH = "/shutdown"

export const Hello = Rpc.make("Hello", {
  success: Schema.Struct({ host: Schema.String, protocol: Schema.Int }),
})

export const TUNNEL_PATH = "/tunnel"

export const hostRecordPath = (dataDirectory: string) => join(dataDirectory, "agent-host.json")

export const RecordedHost = Schema.fromJsonString(
  Schema.Struct({ port: Schema.Int, token: Schema.String, fingerprint: Schema.String }),
)

export type RecordedHost = typeof RecordedHost.Type

export const readHostRecord = (fs: FileSystem.FileSystem, path: string) =>
  fs.readFileString(path).pipe(Effect.flatMap(Schema.decodeUnknownEffect(RecordedHost)))

export const recordNamesHost = (fs: FileSystem.FileSystem, path: string, token: string) =>
  readHostRecord(fs, path).pipe(
    Effect.map((recorded) => recorded.token === token),
    Effect.catchTag("PlatformError", (error) =>
      Effect.succeed(!Predicate.isTagged(error.reason, "NotFound")),
    ),
    Effect.orElseSucceed(() => true),
  )
