import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer"
import { assert, it } from "@effect/vitest"
import { Context, Effect, Exit, Fiber, Layer, Scope, Stream } from "effect"
import { McpSchema, McpServer } from "effect/ai"
import { HttpRouter } from "effect/http"
import { createServer } from "node:http"
import { connectMcp, namesOffered } from "../../test/mcpClient"
import { RelayRoutes } from "./server"
import { HostGlassTools, lostConnection, notConnected } from "./HostGlassTools"
import { Journal } from "./Journal"
import { OfferedTool } from "./protocol"

const offered = (name: string, leadsOnly = false) =>
  new OfferedTool({ name, inputSchema: { type: "object", properties: {} }, leadsOnly })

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

  const calling = tools.call("thread", null, "list_review_queue", {}).pipe(Effect.forkChild)

  return { tools, host, watching, calling }
})

it.effect("answers a call no backend watches for as not connected", () =>
  Effect.gen(function* () {
    const { tools } = yield* relay

    assert.deepStrictEqual(yield* tools.call("thread", null, "list_review_queue", {}), notConnected)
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

const serving = Effect.gen(function* () {
  const context = yield* Layer.build(
    HttpRouter.serve(RelayRoutes, { disableLogger: true, disableListenLog: true }).pipe(
      Layer.provideMerge(HostGlassTools.layer),
      Layer.provideMerge(Journal.layer),
      Layer.provide(NodeHttpServer.layer(createServer, { port: 0, host: "127.0.0.1" })),
    ),
  )

  const tools = Context.get(context, HostGlassTools)
  const { host } = Context.get(context, Journal)

  const connect = Effect.fnUntraced(function* (threadId: string, lead: boolean) {
    const access = yield* tools.access({ threadId, lead, runningTurn: Effect.succeed(null) })
    const mcp = yield* connectMcp(new URL(access.url).origin, access.bearer)

    const refusedAsUnknown = (name: string) =>
      mcp
        .request("tools/call", { name, arguments: {} })
        .response.pipe(
          Effect.map(({ messages }) => messages.some((message) => message.error !== undefined)),
        )

    return { ...mcp, names: namesOffered(mcp), refusedAsUnknown }
  })

  return {
    connect,
    offer: (...offer: ReadonlyArray<OfferedTool>) => tools.offer(host, offer),
  }
})

it.live(
  "withdraws tools from an existing agent session when Glass reconnects with a smaller offer",
  () =>
    Effect.gen(function* () {
      const { connect, offer } = yield* serving
      yield* offer(offered("keep"), offered("removed"))
      const thread = yield* connect("thread", false)

      assert.deepStrictEqual(yield* thread.names, ["keep", "removed"])
      yield* offer(offered("keep"))
      assert.deepStrictEqual(yield* thread.names, ["keep"])
      assert.isTrue(yield* thread.refusedAsUnknown("removed"))
      yield* offer()
      assert.deepStrictEqual(yield* thread.names, [])
      yield* offer(offered("keep"))
      assert.deepStrictEqual(yield* thread.names, ["keep"])
      assert.strictEqual(yield* thread.terminate(), 204)
    }),
)

it.live("lists and runs a tool only for Leads for a Lead, and not for another Thread", () =>
  Effect.gen(function* () {
    const { connect, offer } = yield* serving
    yield* offer(offered("for_all"), offered("for_leads", true))
    const lead = yield* connect("lead", true)
    const ordinary = yield* connect("ordinary", false)

    assert.deepStrictEqual(yield* lead.names, ["for_all", "for_leads"])
    assert.deepStrictEqual(yield* ordinary.names, ["for_all"])
    assert.deepStrictEqual(yield* lead.call("for_leads"), notConnected)
    assert.isTrue(yield* ordinary.refusedAsUnknown("for_leads"))
  }),
)
