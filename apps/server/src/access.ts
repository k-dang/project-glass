import { CLI_FILE, CliEndpoint, RPC_PATH, TOKEN_PARAM } from "@glass/contracts"
import { Context, Effect, FileSystem, Layer, Redacted, Schema } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { writeDataFile } from "./dataFiles"
import { warn } from "./diagnosticLog"
import { mintBearer, timingSafeSameSecret } from "./mcp/McpCredentials"
import { ServerConfig } from "./ServerConfig"
import { WriteLock } from "./writeLock"

export const isToken = (token: Redacted.Redacted) => (candidate: string | null | undefined) =>
  timingSafeSameSecret(candidate ?? "", Redacted.value(token))

const carriesToken = (token: Redacted.Redacted) => {
  const matches = isToken(token)

  return (url: URL) => matches(url.searchParams.get(TOKEN_PARAM))
}

const endpointLock = WriteLock.single("CliAccess.endpoint")

export class CliAccess extends Context.Service<
  CliAccess,
  { readonly id: string; readonly token: Redacted.Redacted }
>()("@glass/server/CliAccess") {
  static readonly layer = Layer.sync(CliAccess, () => ({
    id: randomUUID(),
    token: Redacted.make(mintBearer()),
  }))
}

export const publishCliEndpoint = Effect.fnUntraced(function* (port: number) {
  const { dataDirectory } = yield* ServerConfig
  const fs = yield* FileSystem.FileSystem
  const { id, token } = yield* CliAccess
  const path = join(dataDirectory, CLI_FILE)

  const contents = Schema.encodeSync(CliEndpoint)({
    port,
    pid: process.pid,
    id,
    token: Redacted.value(token),
  })

  yield* Effect.acquireRelease(
    endpointLock.step({
      check: Effect.void,
      save: () => writeDataFile(fs, path, contents),
      apply: () => Effect.void,
    }),
    () =>
      endpointLock
        .step({
          check: fs.readFileString(path),
          save: (current) => (current === contents ? fs.remove(path) : Effect.void),
          apply: () => Effect.void,
        })
        .pipe(Effect.catch((cause) => warn("Couldn't remove the CLI endpoint", cause))),
  ).pipe(Effect.catch((cause) => warn("Couldn't publish the CLI endpoint", cause)))
})

export const OwnerAccess = HttpRouter.middleware(
  Effect.gen(function* () {
    const config = yield* ServerConfig
    const hasToken = carriesToken(config.token)
    const cli = yield* CliAccess

    return (httpEffect) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        const origin = request.headers["origin"]

        if (
          request.url === RPC_PATH &&
          origin === undefined &&
          timingSafeSameSecret(
            request.headers["authorization"] ?? "",
            `Bearer ${Redacted.value(cli.token)}`,
          )
        )
          return yield* httpEffect

        const url = new URL(request.url, "http://127.0.0.1")

        if (!hasToken(url)) {
          return HttpServerResponse.text("Unauthorized", { status: 401 })
        }

        if (origin === undefined || origin === config.rendererOrigin) {
          return yield* httpEffect
        }

        return HttpServerResponse.text("Forbidden origin", { status: 403 })
      })
  }),
)
