import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer"
import { assert, it } from "@effect/vitest"
import { Context, Effect, Exit, Fiber, Layer, Scope, Stream } from "effect"
import { McpSchema, McpServer } from "effect/ai"
import { HttpRouter } from "effect/http"
import { createServer } from "node:http"
import { connectMcp, listedTools } from "../../test/mcpClient"
import { RelayRoutes } from "./server"
import { HostGlassTools, lostConnection, notConnected } from "./HostGlassTools"
import { Journal } from "./Journal"

const descriptor = (name: string) =>
  new McpSchema.Tool({ name, inputSchema: { type: "object", properties: {} } })

const answered = new McpSchema.CallToolResult({ content: [{ type: "text", text: "answered" }] })

const relay = Effect.gen(function* () {
  const context = yield* Layer.build(
    HostGlassTools.layer.pipe(
      Layer.provideMerge(Journal.layer),
      Layer.provideMerge(McpServer.McpServer.layer),
    ),
  )

  const tools = Context.get(context, HostGlassTools)
  const { host } = Context.get(context, Journal)

  const watching = Effect.gen(function* () {
    const scope = yield* Scope.make()
    const pull = yield* Stream.toPull(tools.watch(host)).pipe(Scope.provide(scope))

    return {
      next: pull.pipe(Effect.map(([call]) => call)),
      end: Scope.close(scope, Exit.void),
    }
  })

  const calling = tools.call("thread", null, "list_queue", {}).pipe(Effect.forkChild)

  return { tools, host, watching, calling }
})

it.effect("answers a call no backend watches for as not connected", () =>
  Effect.gen(function* () {
    const { tools } = yield* relay

    assert.deepStrictEqual(yield* tools.call("thread", null, "list_queue", {}), notConnected)
  }),
)

it.effect("fails a call as lost once the watcher it was handed to ends", () =>
  Effect.gen(function* () {
    const f = yield* relay
    const watcher = yield* f.watching
    const call = yield* f.calling
    yield* watcher.next

    yield* watcher.end

    assert.deepStrictEqual(yield* Fiber.join(call), lostConnection)
  }),
)

it.effect("keeps a call pending with a newer watcher when the older watcher ends late", () =>
  Effect.gen(function* () {
    const f = yield* relay
    const older = yield* f.watching
    const newer = yield* f.watching
    const call = yield* f.calling
    const { callId } = yield* newer.next

    yield* older.end
    yield* f.tools.answer(f.host, callId, answered)

    assert.deepStrictEqual(yield* Fiber.join(call), answered)
  }),
)

it.effect("ignores an answer for an unknown call or for another host", () =>
  Effect.gen(function* () {
    const f = yield* relay
    const watcher = yield* f.watching
    const call = yield* f.calling
    const { callId } = yield* watcher.next

    yield* f.tools.answer(f.host, "unknown", answered)
    yield* f.tools.answer("another-host", callId, answered)
    yield* watcher.end

    assert.deepStrictEqual(yield* Fiber.join(call), lostConnection)
  }),
)

it.live(
  "withdraws tools from an existing agent session when Glass reconnects with a smaller offer",
  () =>
    Effect.gen(function* () {
      const context = yield* Layer.build(
        HttpRouter.serve(RelayRoutes, { disableLogger: true, disableListenLog: true }).pipe(
          Layer.provideMerge(HostGlassTools.layer),
          Layer.provideMerge(Journal.layer),
          Layer.provide(NodeHttpServer.layer(createServer, { port: 0, host: "127.0.0.1" })),
        ),
      )

      const tools = Context.get(context, HostGlassTools)
      const { host } = Context.get(context, Journal)

      const keep = descriptor("keep")
      yield* tools.offer(host, [
        keep,
        descriptor("removed"),
        descriptor("swarm_read"),
        descriptor("create_thread"),
        descriptor("schedule"),
        descriptor("subscribe"),
      ])
      const access = yield* tools.access("thread", Effect.succeed(null))
      const mcp = yield* connectMcp(new URL(access.url).origin, access.bearer)

      const names = () =>
        mcp
          .request("tools/list", {})
          .response.pipe(Effect.map((response) => listedTools(response).map(({ name }) => name)))

      assert.deepStrictEqual(yield* names(), [
        "keep",
        "removed",
        "create_thread",
        "schedule",
        "subscribe",
      ])
      const peer = yield* tools.access("peer", Effect.succeed("turn"), true)
      const other = yield* connectMcp(new URL(peer.url).origin, peer.bearer)
      const response = yield* other.request("tools/list", {}).response
      assert.deepStrictEqual(
        listedTools(response).map(({ name }) => name),
        ["keep", "removed", "swarm_read"],
      )
      yield* other.terminate()
      yield* tools.offer(host, [keep])
      assert.deepStrictEqual(yield* names(), ["keep"])
      const stale = yield* mcp.request("tools/call", { name: "removed", arguments: {} }).response
      assert.isDefined(stale.messages.find((message) => message.error !== undefined))
      yield* tools.offer(host, [])
      assert.deepStrictEqual(yield* names(), [])
      yield* tools.offer(host, [keep])
      assert.deepStrictEqual(yield* names(), ["keep"])
      assert.strictEqual(yield* mcp.terminate(), 204)
    }),
)
