import { Effect, Schema } from "effect"
import type { Server as HttpServer } from "node:http"
import { createServer, type Server } from "node:net"

const Address = Schema.Struct({ port: Schema.Int })

const decodeAddress = Schema.decodeUnknownSync(Address)

export const portOf = (server: Server) => decodeAddress(server.address()).port

export const listenLocally = (server: HttpServer, port = 0) =>
  Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<void>((resolve, reject) => {
          server.once("error", reject)
          server.listen(port, "127.0.0.1", resolve)
        }),
    ),
    () =>
      Effect.promise(
        () =>
          new Promise<void>((resolve, reject) => {
            server.closeAllConnections()
            server.close((error) => (error ? reject(error) : resolve()))
          }),
      ),
  ).pipe(Effect.map(() => `http://127.0.0.1:${portOf(server)}`))

export const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const port = portOf(server)
      server.close(() => resolve(port))
    })
  })
