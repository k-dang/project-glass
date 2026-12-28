import { isLoopbackHost } from "@glass/contracts/desktop"
import { randomBytes, timingSafeEqual } from "node:crypto"
import { lookup } from "node:dns/promises"
import { createServer, type IncomingMessage, request } from "node:http"
import { type AddressInfo, BlockList, connect, isIP, type Socket } from "node:net"
import { networkInterfaces } from "node:os"
import { type Duplex, pipeline } from "node:stream"

const familyOf = (address: string) => (isIP(address) === 6 ? "ipv6" : "ipv4")

const NOT_PUBLIC = new BlockList()

for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["240.0.0.0", 4],
  ["::", 96],
  ["64:ff9b:1::", 48],
  ["100::", 64],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
] as const)
  NOT_PUBLIC.addSubnet(network, prefix, familyOf(network))

export const publicAddressCheck = () => {
  const thisDevice = new BlockList()

  for (const found of Object.values(networkInterfaces()).flat())
    if (found !== undefined) thisDevice.addAddress(found.address, familyOf(found.address))

  return (address: string) => {
    const family = familyOf(address)

    return (
      isIP(address) !== 0 &&
      !NOT_PUBLIC.check(address, family) &&
      !thisDevice.check(address, family)
    )
  }
}

type ReachableCheck = () => (address: string) => boolean

export type TunnelRefusal = "stopped" | "refused"

export type OpenTunnel = (threadId: string, port: number) => Promise<Duplex | TunnelRefusal>

interface SandboxReach {
  readonly reachable: ReachableCheck
  readonly openTunnel: OpenTunnel
}

const destinationOf = (address: string) => {
  const url = URL.parse(address)

  return url === null || url.protocol !== "http:" || url.hostname === ""
    ? null
    : {
        host: url.hostname,
        port: url.port === "" ? 80 : Number(url.port),
        path: `${url.pathname}${url.search}`,
      }
}

const addressesOf = async (host: string) =>
  isIP(host) === 0 ? (await lookup(host, { all: true })).map(({ address }) => address) : [host]

const fromThisDevice = (host: string, addresses: ReadonlyArray<string>, port: number) =>
  new Promise<Socket | TunnelRefusal>((resolve) => {
    const upstream = connect({
      host,
      port,
      autoSelectFamily: true,
      lookup: (_hostname, _options, callback) =>
        callback(
          null,
          addresses.map((address) => ({ address, family: isIP(address) })),
        ),
    })

    upstream.on("error", () => resolve("refused"))
    upstream.once("connect", () => resolve(upstream))
  })

const dial = async (
  threadId: string,
  destination: { readonly host: string; readonly port: number } | null,
  { reachable, openTunnel }: SandboxReach,
): Promise<Duplex | TunnelRefusal> => {
  if (destination === null) return "refused"

  if (isLoopbackHost(destination.host))
    return openTunnel(threadId, destination.port).catch((): TunnelRefusal => "refused")

  const host = destination.host.replace(/^\[(.*)\]$/, "$1")
  const addresses = await addressesOf(host).catch(() => [])
  const allowed = addresses.filter(reachable())

  return allowed.length === 0 ? "refused" : fromThisDevice(host, allowed, destination.port)
}

const USERNAME = "glass"

const CHALLENGE = { "proxy-authenticate": 'Basic realm="Glass"' }

const done = () => undefined

export const startSandboxProxy = async (threadId: string, reach: SandboxReach) => {
  const password = randomBytes(32).toString("base64url")

  const expected = Buffer.from(`Basic ${Buffer.from(`${USERNAME}:${password}`).toString("base64")}`)

  const allows = (incoming: IncomingMessage) => {
    const given = Buffer.from(incoming.headers["proxy-authorization"] ?? "")

    return given.length === expected.length && timingSafeEqual(given, expected)
  }

  const clients = new Set<Socket>()

  const server = createServer((incoming, outgoing) => {
    const client = incoming.socket

    if (!allows(incoming)) {
      outgoing.writeHead(407, CHALLENGE).end()

      return
    }

    const destination = destinationOf(incoming.url ?? "")

    void dial(threadId, destination, reach).then((opened) => {
      if (opened === "stopped" || opened === "refused" || destination === null) {
        client.destroy()

        return
      }

      if (client.destroyed || outgoing.destroyed) {
        opened.destroy()

        return
      }

      const {
        "proxy-authorization": _credentials,
        "proxy-connection": _kept,
        ...headers
      } = incoming.headers

      const fail = () => client.destroy()

      opened.on("error", fail)

      const upstream = request({
        method: incoming.method,
        path: destination.path,
        headers,
        createConnection: () => opened,
      })

      upstream.on("response", (response) => {
        const { connection: _closes, ...answered } = response.headers

        try {
          outgoing.writeHead(response.statusCode ?? 502, answered)
        } catch {
          // WARNING: Node reads some responses that writeHead refuses, such as one with status 099.
          fail()

          return
        }

        pipeline(response, outgoing, done)
      })
      upstream.on("upgrade", fail)
      upstream.on("error", fail)
      outgoing.once("close", () => opened.destroy())
      pipeline(incoming, upstream, done)
    })
  })

  server.on("connection", (client) => {
    clients.add(client)
    client.once("close", () => clients.delete(client))
  })

  server.on("connect", (incoming, client: Socket, head) => {
    client.on("error", () => client.destroy())

    if (!allows(incoming)) {
      client.end(
        `HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: ${CHALLENGE["proxy-authenticate"]}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`,
      )

      return
    }

    void dial(threadId, destinationOf(`http://${incoming.url}`), reach).then((opened) => {
      if (opened === "stopped" || opened === "refused") {
        client.end("HTTP/1.1 502 Bad Gateway\r\n\r\n")

        return
      }

      if (client.destroyed) {
        opened.destroy()

        return
      }

      client.write("HTTP/1.1 200 Connection Established\r\n\r\n")
      opened.write(head)
      pipeline(client, opened, client, done)
    })
  })

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", resolve)
  })

  // SAFETY: A server listening on a TCP host and port reports its AddressInfo.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Main can't load Schema before its window shows.
  const { port } = server.address() as AddressInfo

  return {
    port,
    username: USERNAME,
    password,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())

        for (const client of clients) client.destroy()
      }),
  }
}
