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
