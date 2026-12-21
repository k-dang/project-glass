import { once } from "node:events"
import { connect } from "node:net"
import { text } from "node:stream/consumers"
import { assert, it } from "vite-plus/test"
import { portOf } from "../test/ports"
import { createDrainingServer } from "./server"

it.each(["first", "second"])(
  "drains both pipelined replies when the %s handler finishes first during shutdown",
  async (endsFirst) => {
    const server = createDrainingServer()
    server.keepAliveTimeout = 0
    server.once("request", (_, first) => {
      server.once("request", (_next, second) => {
        server.close()

        if (endsFirst === "first") first.once("close", () => second.end("second body"))
        else second.end("x".repeat(1024 * 1024) + "second body")
        first.end("first body")
      })
    })
    await once(server.listen(0, "127.0.0.1"), "listening")
    const client = connect(portOf(server), "127.0.0.1")

    try {
      const request = "GET / HTTP/1.1\r\nHost: localhost\r\n\r\n"
      client.write(request + request)
      const replies = await text(client)
      assert.include(replies, "first body")
      assert.include(replies, "second body")
    } finally {
      client.destroy()

      if (server.listening) server.close()
    }
  },
)

it.each([
  ["has sent no request", ""],
  [
    "holds a WebSocket and never answers its close",
    "GET / HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n",
  ],
])("shuts down without waiting for a client that %s", async (_, request) => {
  const server = createDrainingServer()
  const upgraded = once(server, "upgrade")
  const connected = once(server, "connection")
  await once(server.listen(0, "127.0.0.1"), "listening")
  const client = connect({ port: portOf(server), host: "127.0.0.1", allowHalfOpen: true })

  try {
    client.write(request)
    await (request === "" ? connected : upgraded)
    const problem = await new Promise<Error | undefined>((resolve) => server.close(resolve))
    assert.isUndefined(problem)
  } finally {
    client.destroy()
  }
})
