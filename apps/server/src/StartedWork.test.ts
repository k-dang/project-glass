import { assert, it } from "@effect/vitest"
import { PullRequestRef, referenceText } from "@glass/contracts"
import { DateTime, Effect, Predicate, type Schema } from "effect"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import {
  calledBy,
  callsIn,
  callsSettled,
  createdIn,
  glassCall,
  globalTurns,
  lastSettled,
  sendGlobal,
  settled,
  startedWorkTold,
  thisDevice,
  threadsFixture,
} from "../test/threadsFixture"
import { watchUnseenTurns } from "../test/standings"
import { until } from "../test/until"
import { connectGlobalChat, connectMcp, decodeStructured } from "../test/mcpClient"
import { PI_CLIENT_NAME } from "./agentHost/piGlassTools"
import { GlobalChatCaller } from "./mcp/McpCredentials"
import { SETTLED_PAGE_SIZE, StartedList } from "./StartedWork"

const decodeListed = decodeStructured(StartedList)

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

it.live("leaves a Thread without a Subscription to one it starts or messages unless it asks", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    yield* f.client.LinkLocalCheckout({ path: f.clone.checkout })

    const starter = yield* f.start(glassCall("create_thread", thisDevice("hold:reply")))
    const created = createdIn(callsIn(yield* f.transcript(starter.id, settled(1)))[0])

    yield* f.send(
      starter.id,
      glassCall("send_thread_message", { threadId: created.id, message: "Again" }),
    )
    yield* f.transcript(starter.id, settled(2))

    assert.deepStrictEqual(
      yield* until(f.client.WatchSubscriptions({ subscriber: starter.id })),
      [],
    )
  }),
)

it.live("follows a Lead another Lead messaged only until it replies", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const messaged = yield* f.startLead("The greeting.")
    const lead = yield* f.startLead("The docs.")

    yield* f.send(
      lead.id,
      glassCall("send_thread_message", { threadId: messaged.id, message: "Where do you stand?" }),
    )

    const turns = yield* f.transcript(
      lead.id,
      (all) => startedWorkTold(all).length > 0 && settled(all.length)(all),
    )

    assert.deepStrictEqual(
      startedWorkTold(turns).map(({ event }) => event._tag),
      ["ThreadFinished"],
    )
    assert.deepStrictEqual(yield* until(f.client.WatchSubscriptions({ subscriber: lead.id })), [])
  }),
)

it.live("follows a Thread another asked to hear from only until it finishes", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const messaged = yield* f.start("Say hi")
    yield* f.transcript(messaged.id, settled(1))

    const thread = yield* f.start(
      glassCall("send_thread_message", {
        threadId: messaged.id,
        message: "Where do you stand?",
        tellMeWhenDone: true,
      }),
    )

    yield* f.transcript(messaged.id, settled(2))
    const [, update] = yield* f.transcript(thread.id, settled(2))

    yield* f.send(thread.id, glassCall("list_subscriptions", {}))
    const [, , listed] = yield* f.transcript(thread.id, callsSettled(2))

    assert.deepStrictEqual(
      startedWorkTold([update!]).map(({ event }) => event._tag),
      ["ThreadFinished"],
    )
    assert.deepStrictEqual(JSON.parse(calledBy(listed).text), { subscriptions: [] })
  }),
)

it.live(
  "doesn't tell the Global chat when a Thread it started finishes, and leaves it unseen",
  () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      yield* f.client.LinkLocalCheckout({ path: f.clone.checkout })

      yield* sendGlobal(f.client, glassCall("create_thread", thisDevice("hold:reply")))
      const created = createdIn((yield* globalTurns(f.client, settled(1)))[0])

      yield* f.release("reply")
      yield* until(watchUnseenTurns(f.client), (unseen) =>
        unseen.some(({ threadId }) => threadId === created.id),
      )

      yield* sendGlobal(f.client, "What now?")
      const turns = yield* globalTurns(f.client, lastSettled("What now?"))
      const { client, globalChat } = yield* f.restartBackend

      assert.lengthOf(turns, 2)
      assert.deepStrictEqual(
        yield* until(client.WatchSubscriptions({ subscriber: globalChat.id })),
        [],
      )
    }),
)

const at = (nth: number) => new Date(Date.UTC(2026, 0, 1) + nth * 60_000).toISOString()

const threadsDown = (from: number, to: number) =>
  Array.from({ length: from - to + 1 }, (_, index) => `thread-${from - index}`)

it.live(
  "lists settled work newest first, a page at a time, skipping none started at the same moment",
  () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const { id } = yield* f.start("Say hello")
      yield* f.transcript(id, settled(1))
      yield* f.quit

      const count = SETTLED_PAGE_SIZE * 2 + 2
      const lastOnFirstPage = count - SETTLED_PAGE_SIZE
      const review = new PullRequestRef({ owner: "glass-demo", repo: "greeter", number: 7 })

      const database = new DatabaseSync(join(f.home, ".project-glass", "glass.db"))
      const thread = database.prepare("SELECT * FROM thread WHERE id = ?").get(id)!
      const columns = Object.keys(thread)

      const insertThread = database.prepare(
        `INSERT INTO thread (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
      )

      const insertStarted = database.prepare(
        "INSERT INTO started_thread VALUES ('global-chat', ?, 'Do it', ?)",
      )

      for (let nth = 1; nth <= count; nth++) {
        const row: typeof thread = {
          ...thread,
          id: `thread-${nth}`,
          kept_going_at: null,
          settled_at: nth === 1 || nth === count ? null : at(nth),
        }

        insertThread.run(...columns.map((column) => row[column]!))
        insertStarted.run(`thread-${nth}`, at(nth))
      }

      database
        .prepare("INSERT INTO started_agent_review VALUES ('global-chat', ?, ?, ?, NULL, ?)")
        .run(review.owner, review.repo, review.number, at(lastOnFirstPage))
      database.close()

      const { call } = yield* connectGlobalChat(yield* f.restartBackend)

      const page = (args: Schema.JsonObject) =>
        call("list_started_work", args).pipe(
          Effect.map(decodeListed),
          Effect.map(({ items, moreSettled }) => ({
            ids: items.map((item) =>
              Predicate.isTagged(item, "Thread") ? item.thread.id : referenceText(item.pullRequest),
            ),
            before: items.length === 0 ? null : DateTime.formatIso(items.at(-1)!.startedAt),
            moreSettled,
          })),
        )

      assert.deepStrictEqual(yield* page({}), {
        ids: ["thread-1", `thread-${count}`],
        before: at(count),
        moreSettled: count - 1,
      })

      const first = yield* page({ settled: true })
      assert.sameMembers(first.ids, [
        ...threadsDown(count - 1, lastOnFirstPage),
        referenceText(review),
      ])
      assert.strictEqual(first.moreSettled, SETTLED_PAGE_SIZE)

      assert.deepStrictEqual(yield* page({ before: first.before }), {
        ids: threadsDown(lastOnFirstPage - 1, 2),
        before: at(2),
        moreSettled: 0,
      })
    }),
)
