import * as NodeSocket from "@effect/platform-node/NodeSocket"
import { assert, it } from "@effect/vitest"
import { RPC_PATH } from "@glass/contracts"
import { Effect, Predicate, Schema } from "effect"
import { Rpc, RpcGroup } from "effect/rpc"
import { spawn } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from "node:fs"
import { connect } from "node:net"
import { join } from "node:path"
import { HOST_TOKEN_HEADER, hostRecordPath, RecordedHost } from "./agentHost/hostAddress"
import { HOST_LOG_ARG, hostLog } from "./agentHost/hostLog"
import { AgentHostRpcs, hostPort } from "./agentHost/protocol"
import { isolatedHome } from "../test/harness"
import { eventually } from "../test/eventually"
import { until } from "../test/until"
import { bundledEntry } from "./processes"
import { connectRpcClient } from "./rpcSocket"

it.effect("follows a rotated log and recovers when the new file is temporarily unwritable", () =>
  Effect.gen(function* () {
    const folder = yield* isolatedHome
    const path = join(folder, "backend.log")
    const previous = join(folder, "backend.previous.log")
    const write = hostLog([HOST_LOG_ARG, path])

    assert.isDefined(write)
    write("before")
    renameSync(path, previous)
    mkdirSync(path)
    write("unwritable")
    rmdirSync(path)
    write("after")

    assert.strictEqual(readFileSync(previous, "utf8"), "before\n")
    assert.strictEqual(readFileSync(path, "utf8"), "after\n")
  }).pipe(Effect.scoped),
)

const TOKEN = "host-token"

const startPortedHost = (env: Record<string, string> = {}) =>
  Effect.gen(function* () {
    const host = yield* Effect.acquireRelease(
      Effect.sync(() =>
        spawn(process.execPath, [bundledEntry("agentHost", import.meta.url)], {
          env: {
            ...process.env,
            ELECTRON_RUN_AS_NODE: "1",
            GLASS_HOST_TOKEN: TOKEN,
            GLASS_HOST_PORT: "0",
            ...env,
          },
          stdio: ["ignore", "ignore", "inherit", "pipe"],
        }),
      ),
      (child) => Effect.sync(() => child.kill()),
    )

    return yield* Effect.promise(() => hostPort(host))
  })

it.live("takes its token only from a header, so it never sits in a URL", () =>
  Effect.gen(function* () {
    const port = yield* startPortedHost()

    const status = (path: string, headers: Record<string, string> = {}) =>
      Effect.promise(() =>
        fetch(`http://127.0.0.1:${port}${path}`, { headers }).then((response) => response.status),
      )

    assert.strictEqual(yield* status(`${RPC_PATH}?token=${TOKEN}`), 401)
    assert.strictEqual(yield* status(RPC_PATH, { [HOST_TOKEN_HEADER]: "wrong" }), 401)
    assert.notStrictEqual(yield* status(RPC_PATH, { [HOST_TOKEN_HEADER]: TOKEN }), 401)
  }).pipe(Effect.scoped),
)

it.live("lets a Glass build with only the original handshake identify and stop a host", () =>
  Effect.gen(function* () {
    const port = yield* startPortedHost()
    const address = `127.0.0.1:${port}`
    const headers = { "x-glass-host-token": TOKEN }
    const health = yield* Effect.promise(() => fetch(`http://${address}/healthz`))
    assert.equal(health.status, 200)

    const hello = Rpc.make("Hello", {
      success: Schema.Struct({ host: Schema.String, protocol: Schema.Int }),
    })

    const client = yield* connectRpcClient(RpcGroup.make(hello), `ws://${address}/rpc`, headers)
    const greeting = yield* client.Hello()
    assert.isNotEmpty(greeting.host)
    assert.isAbove(greeting.protocol, 0)

    const stop = yield* Effect.promise(() =>
      fetch(`http://${address}/shutdown`, { method: "POST", headers }),
    )

    assert.isTrue(stop.ok)
    assert.equal(stop.headers.get("connection"), "close")
  }).pipe(Effect.scoped, Effect.provide(NodeSocket.layerWebSocketConstructor)),
)

const refusesConnections = (port: number) =>
  Effect.callback<void, Error>((resume) => {
    const socket = connect(port, "127.0.0.1", () => {
      socket.destroy()
      resume(Effect.fail(new Error("The host still listens")))
    })

    socket.once("error", () => resume(Effect.void))
  })

const holdShutdownOpen = (port: number) =>
  Effect.acquireRelease(
    Effect.callback<ReturnType<typeof connect>>((resume) => {
      const socket = connect(port, "127.0.0.1", () => {
        socket.write("GET /healthz HTTP/1.1\r\n", () => resume(Effect.succeed(socket)))
      })

      socket.on("error", () => {})
    }),
    (socket) => Effect.sync(() => socket.destroy()),
  )

it.live("removes its record before it frees its port, so Glass never dials whoever takes it", () =>
  Effect.gen(function* () {
    const record = hostRecordPath(yield* isolatedHome)
    const port = yield* startPortedHost({ GLASS_HOST_RECORD: record })
    writeFileSync(
      record,
      Schema.encodeSync(RecordedHost)({ port, token: TOKEN, fingerprint: "build" }),
    )

    yield* holdShutdownOpen(port)
    yield* Effect.promise(() =>
      fetch(`http://127.0.0.1:${port}/shutdown`, {
        method: "POST",
        headers: { [HOST_TOKEN_HEADER]: TOKEN },
      }),
    )
    yield* eventually(refusesConnections(port))

    assert.isFalse(existsSync(record))
  }).pipe(Effect.scoped),
)

it.live("starts agents without the variables Glass gave it, or any it inherited", () =>
  Effect.gen(function* () {
    const folder = yield* isolatedHome
    const seen = join(folder, "names.json")
    const pi = join(folder, "pi.mjs")

    writeFileSync(
      pi,
      `import { writeFileSync } from "node:fs"\nwriteFileSync(${JSON.stringify(seen)}, JSON.stringify(Object.keys(process.env)))\n`,
    )

    const port = yield* startPortedHost({
      GLASS_HOST_RECORD: join(folder, "agent-host.json"),
      GLASS_PI_COMMAND: pi,
      GLASS_TOKEN: "launch-token",
    })

    const client = yield* connectRpcClient(AgentHostRpcs, `ws://127.0.0.1:${port}${RPC_PATH}`, {
      [HOST_TOKEN_HEADER]: TOKEN,
    })

    yield* client.ConfigureHarnesses({
      harnesses: {
        "claude-code": { enabled: false, command: "claude" },
        pi: { enabled: true, command: pi },
        codex: { enabled: false, command: "codex" },
      },
      probe: "all",
    })

    yield* until(
      client.WatchHarnesses(),
      (statuses) => !Predicate.isTagged(statuses.pi, "Checking"),
    )

    const names: ReadonlyArray<string> = JSON.parse(readFileSync(seen, "utf8"))
    assert.deepStrictEqual(
      [
        "GLASS_HOST_TOKEN",
        "GLASS_HOST_PORT",
        "GLASS_HOST_RECORD",
        "GLASS_PI_COMMAND",
        "GLASS_TOKEN",
      ].filter((name) => names.includes(name)),
      [],
    )
    assert.include(
      names.map((name) => name.toUpperCase()),
      "PATH",
    )
  }).pipe(Effect.scoped, Effect.provide(NodeSocket.layerWebSocketConstructor)),
)
