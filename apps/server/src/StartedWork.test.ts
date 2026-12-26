import { assert, it } from "@effect/vitest"
import { Effect, Predicate, Schema } from "effect"
import {
  callsIn,
  callsSettled,
  createdIn,
  glassCall,
  globalTurns,
  sendGlobal,
  settled,
  thisDevice,
  threadsFixture,
} from "../test/threadsFixture"
import { connectMcp, decodeStructured } from "../test/mcpClient"
import { PI_CLIENT_NAME } from "./agentHost/piGlassTools"
import { GlobalChatCaller } from "./mcp/McpCredentials"
import { StartedItem } from "./StartedWork"

const decodeListed = decodeStructured(Schema.Struct({ items: Schema.Array(StartedItem) }))

it.live(
  "lists the Threads the Global chat created or messaged, with the message that asked, after a restart",
  () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const fromUi = yield* f.start("Say hello")
      const messaged = yield* f.start("Say hi")
      yield* f.transcript(fromUi.id, settled(1))
      yield* f.transcript(messaged.id, settled(1))

      const create = glassCall("create_thread", thisDevice("Investigate"))
      const message = glassCall("send_thread_message", { threadId: messaged.id, message: "Again" })

      yield* sendGlobal(f.client, create)
      const created = createdIn(callsIn(yield* globalTurns(f.client, callsSettled(1)))[0])
      yield* sendGlobal(f.client, message)
      yield* globalTurns(f.client, callsSettled(2))
      yield* f.transcript(created.id, settled(1))
      yield* f.transcript(messaged.id, settled(2))

      const { baseUrl, globalChat, mcpCredentials } = yield* f.restartBackend

      const caller = GlobalChatCaller.make({
        globalChatId: globalChat.id,
        sessionId: "global-session",
      })

      const { call } = yield* connectMcp(
        baseUrl,
        yield* mcpCredentials.issue(caller),
        PI_CLIENT_NAME,
      )

      const listed = yield* call("list_started_work")

      assert.deepStrictEqual(
        decodeListed(listed).items.map((item) => [
          Predicate.isTagged(item, "Thread") && item.thread.id,
          item.state,
          item.askedWith,
        ]),
        [
          [created.id, "finished", create],
          [messaged.id, "finished", message],
        ],
      )
    }),
)
