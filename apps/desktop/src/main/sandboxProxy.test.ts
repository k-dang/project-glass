import { once } from "node:events"
import { Schema } from "effect"
import { createServer as createHttpServer, request } from "node:http"
import { connect, createServer, isIP, type Server, type Socket } from "node:net"
import { Duplex, PassThrough, Transform } from "node:stream"
import { afterEach, describe, expect, it, vi } from "vite-plus/test"
import { type OpenTunnel, publicAddressCheck, startSandboxProxy } from "./sandboxProxy"

const PUBLIC_NAME = "app.example"

// oxlint-disable-next-line vitest/no-restricted-vi-methods -- The proxy looks names up itself, and a test must not use real DNS.
vi.mock("node:dns/promises", () => ({
  lookup: async (host: string) => (host === PUBLIC_NAME ? [{ address: "127.0.0.1" }] : []),
}))

const upperCased = () =>
  new Transform({
    transform: (chunk: Buffer, _encoding, done) => done(null, chunk.toString().toUpperCase()),
  })

describe("publicAddressCheck", () => {
  it.each(["93.184.215.14", "8.8.8.8", "2606:4700::1111", "::ffff:8.8.8.8"])(
    "lets %s through",
    (address) => expect(publicAddressCheck()(address)).toBe(true),
  )

  it.each([
    "127.0.0.1",
    "127.12.0.1",
    "0.0.0.0",
    "10.1.2.3",
    "172.31.255.255",
    "192.168.1.1",
    "100.100.100.100",
    "169.254.169.254",
    "::",
    "::1",
    "::ffff:127.0.0.1",
    "::ffff:0:0",
    "0:0:0:0:0:ffff:c0a8:101",
    "::7f00:1",
    "fd7a:115c:a1e0::1",
    "fe80::1",
    "localhost",
  ])("refuses %s", (address) => expect(publicAddressCheck()(address)).toBe(false))
})

const opened: Array<{ close: () => Promise<void> }> = []

afterEach(async () => {
  await Promise.all(opened.splice(0).map(({ close }) => close()))
})

const decodeAddress = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Number }))

const listening = async (onConnection: (socket: Socket) => void) => {
  const connections: Array<Socket> = []

  const server: Server = createServer((socket) => {
    connections.push(socket)
    onConnection(socket)
  })

  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  opened.push({
    close: () => {
      for (const socket of connections) socket.destroy()

      return new Promise<void>((resolve) => server.close(() => resolve()))
    },
  })

  return { port: decodeAddress(server.address()).port }
}

const echoServer = () => listening((socket) => void socket.pipe(socket))

const refusing: OpenTunnel = async () => "refused"

type Proxy = Awaited<ReturnType<typeof startSandboxProxy>>

const proxy = async (
  reachable: Parameters<typeof startSandboxProxy>[1]["reachable"],
  openTunnel = refusing,
  threadId = "thread-a",
) => {
  const started = await startSandboxProxy(threadId, { reachable, openTunnel })

  opened.push(started)

  return started
}

const loginOf = ({ username, password }: Proxy) =>
  `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`

const take = async (socket: Socket, size: number) => {
  for (;;) {
    const chunk: Buffer | null = socket.read(size)

    if (chunk !== null) return chunk

    await once(socket, "readable")
  }
}

const statusOf = async (socket: Socket) => {
  let answer = ""

  while (!answer.endsWith("\r\n\r\n")) answer += (await take(socket, 1)).toString()

  return Number(answer.split(" ")[1])
}

const proxyConnect = async (via: Proxy, host: string, port: number, login = loginOf(via)) => {
  const socket = connect({ host: "127.0.0.1", port: via.port })

  opened.push({ close: async () => void socket.destroy() })
  await once(socket, "connect")

  const target = `${isIP(host) === 6 ? `[${host}]` : host}:${port}`

  socket.write(
    `CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\nProxy-Authorization: ${login}\r\n\r\n`,
  )

  return { status: await statusOf(socket), socket }
}

const proxyRequest = (via: Proxy, path = "/") =>
  request({
    host: "127.0.0.1",
    port: via.port,
    path: `http://localhost:5173${path}`,
    headers: { host: "localhost:5173", "proxy-authorization": loginOf(via) },
    agent: false,
  }).end()

describe("startSandboxProxy", () => {
  it("connects a client to the address it checked for a name that isn't loopback", async () => {
    const echo = await echoServer()
    const via = await proxy(() => (address) => address === "127.0.0.1")

    const { status, socket } = await proxyConnect(via, PUBLIC_NAME, echo.port)
    socket.write("hello")

    expect({ status, echoed: (await take(socket, 5)).toString() }).toEqual({
      status: 200,
      echoed: "hello",
    })
  })

  it("refuses a name that resolves to this device", async () => {
    const echo = await echoServer()
    const via = await proxy(publicAddressCheck)

    expect((await proxyConnect(via, PUBLIC_NAME, echo.port)).status).toBe(502)
  })

  it.each(["localhost", "app.localhost", "127.0.0.1", "::1", "0.0.0.0", "::"])(
    "hands %s to the tunnel of its listener's Thread, never to this device",
    async (host) => {
      const echo = await echoServer()
      const asked: Array<readonly [string, number]> = []

      const openTunnel: OpenTunnel = async (threadId, port) => {
        asked.push([threadId, port])

        const sandbox = new PassThrough()
        opened.push({ close: async () => void sandbox.destroy() })

        return Duplex.from({ writable: sandbox, readable: sandbox.pipe(upperCased()) })
      }

      const first = await proxy(() => () => true, openTunnel, "thread-a")
      const second = await proxy(() => () => true, openTunnel, "thread-b")

      const { status, socket } = await proxyConnect(first, host, echo.port)
      await proxyConnect(second, host, 5173)
      socket.write("hello")

      expect({ status, answered: (await take(socket, 5)).toString(), asked }).toEqual({
        status: 200,
        answered: "HELLO",
        asked: [
          ["thread-a", echo.port],
          ["thread-b", 5173],
        ],
      })
    },
  )

  it("turns away a client that doesn't have its listener's password", async () => {
    const asked: Array<number> = []

    const openTunnel: OpenTunnel = async (_threadId, port) => {
      asked.push(port)

      return "refused"
    }

    const via = await proxy(publicAddressCheck, openTunnel)
    const other = await proxy(publicAddressCheck, openTunnel, "thread-b")

    expect({
      status: (await proxyConnect(via, "localhost", 5173, loginOf(other))).status,
      asked,
    }).toEqual({ status: 407, asked: [] })
  })

  it("sends a plain HTTP request to the Sandbox without the listener's password", async () => {
    const app = createHttpServer((incoming, outgoing) =>
      outgoing.end(JSON.stringify([incoming.url, incoming.headers["proxy-authorization"] ?? null])),
    )

    app.listen(0, "127.0.0.1")
    await once(app, "listening")
    opened.push({
      close: async () => {
        app.closeAllConnections()
        app.close()
      },
    })

    const via = await proxy(publicAddressCheck, async () =>
      connect({ host: "127.0.0.1", port: decodeAddress(app.address()).port }),
    )

    const [answer] = await once(proxyRequest(via, "/hello?name=glass"), "response")
    let body = ""

    for await (const chunk of answer) body += chunk

    expect(JSON.parse(body)).toEqual(["/hello?name=glass", null])
  })

  it.each([
    ["a status code under 100", "HTTP/1.1 099 Odd\r\nContent-Length: 0\r\n\r\n"],
    ["a bad status code and half a body", "HTTP/1.1 099 Odd\r\nContent-Length: 9\r\n\r\nhalf"],
    [
      "a Trailer header without a chunked body",
      "HTTP/1.1 200 OK\r\nContent-Length: 0\r\nTrailer: X\r\n\r\n",
    ],
    [
      "a protocol switch nobody asked for",
      "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: odd\r\n\r\n",
    ],
  ])("fails only the request that is answered with %s", async (_what, malformed) => {
    const answers = [malformed, "HTTP/1.1 204 No Content\r\n\r\n"]

    const app = await listening((socket) => {
      socket.once("data", () => socket.write(answers.shift() ?? ""))
    })

    const via = await proxy(publicAddressCheck, async () =>
      connect({ host: "127.0.0.1", port: app.port }),
    )

    const ask = async () => {
      const [answer] = await once(proxyRequest(via), "response")

      return answer.statusCode
    }

    await expect(ask()).rejects.toThrow("socket hang up")
    expect(await ask()).toBe(204)
  })

  it("survives a tunnel that breaks after a protocol switch nobody asked for", async () => {
    const broken = Promise.withResolvers<void>()

    const tunnel = new Duplex({
      read: () => undefined,
      write: (_chunk, _encoding, done) => {
        tunnel.push(
          "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: odd\r\n\r\n",
        )
        done()
      },
      destroy: (_error, done) => done(new Error("The tunnel broke")),
    })

    tunnel.once("close", broken.resolve)

    const via = await proxy(publicAddressCheck, async () => tunnel)

    await expect(once(proxyRequest(via), "response")).rejects.toThrow("socket hang up")
    await broken.promise
  })

  it.each(["stopped", "refused"] as const)(
    "fails a loopback connection whose tunnel is %s",
    async (refusal) => {
      const via = await proxy(publicAddressCheck, async () => refusal)

      expect((await proxyConnect(via, "localhost", 5173)).status).toBe(502)
    },
  )
})

it("discards a tunnel that finishes opening after the proxy closes", async () => {
  const opening = Promise.withResolvers<void>()
  const tunnel = Promise.withResolvers<Duplex>()

  const via = await proxy(publicAddressCheck, async () => {
    opening.resolve()

    return tunnel.promise
  })

  const client = connect({ host: "127.0.0.1", port: via.port })
  await once(client, "connect")
  client.write(
    `GET http://localhost:5173/ HTTP/1.1\r\nHost: localhost:5173\r\nProxy-Authorization: ${loginOf(via)}\r\n\r\n`,
  )
  await opening.promise
  await via.close()

  const late = new PassThrough()
  const used = Promise.withResolvers<string>()
  late.once("data", () => used.resolve("sent a request"))
  late.once("close", () => used.resolve("closed"))
  tunnel.resolve(late)

  try {
    expect(await used.promise).toBe("closed")
  } finally {
    late.destroy()
    client.destroy()
  }
})
