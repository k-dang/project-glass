import { assert, it } from "@effect/vitest"
import { listValues, type Thread, threadLists } from "@glass/contracts"
import { Effect, Predicate, Stream } from "effect"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import {
  type Fixture,
  holding,
  lastText,
  settled,
  threadsFixture,
  threadsWithGit,
} from "../test/threadsFixture"
import { REFUSED_MESSAGE } from "../test/scriptedAdapter"
import { until } from "../test/until"

const threadsWhen = (f: Fixture, arrived: (threads: ReadonlyArray<Thread>) => boolean) =>
  until(f.client.WatchThreads().pipe(threadLists), arrived)

const standingWhen = (f: Fixture, threadId: string, tag: string) =>
  until(
    f.client.WatchThreadStandings().pipe(
      listValues,
      Stream.map((all) => all.find((listed) => listed.threadId === threadId)?.standing._tag),
    ),
    (standing) => standing === tag,
  )

const textOf = (part: ReturnType<typeof lastText>) =>
  Predicate.isTagged(part, "Text") ? part.text : ""

it.live(
  "opens a side chat in its Thread's folder that starts from a copy of the Thread's session, even mid-Turn",
  () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const thread = yield* f.start("hold:first")

      const tooEarly = yield* f.client.OpenSideChat({ threadId: thread.id }).pipe(Effect.flip)
      assert.include(tooEarly.message, "finished Turns")

      yield* f.release("first")
      yield* f.transcript(thread.id, settled(1))

      const side = yield* f.client.OpenSideChat({ threadId: thread.id })
      assert.deepInclude(side, {
        sideChat: { of: thread.id, used: false },
        harness: thread.harness,
        model: thread.model,
        effort: thread.effort,
        permissionMode: thread.permissionMode,
        checkout: thread.checkout,
        branch: null,
      })
      assert.equal((yield* f.client.OpenSideChat({ threadId: thread.id })).id, side.id)

      const nested = yield* f.client.OpenSideChat({ threadId: side.id }).pipe(Effect.flip)
      assert.include(nested.message, "can't have a side chat")

      yield* f.send(thread.id, "hold:second")
      yield* f.transcript(thread.id, (turns) => turns.length === 2 && holding(turns))
      yield* f.send(side.id, "show the copy")

      const [turn] = yield* f.transcript(side.id, settled(1))
      assert.include(JSON.stringify(turn?.parts), `${thread.id} mid-Turn`)
      assert.equal(textOf(lastText(turn)), "Reply to: show the copy")

      yield* f.release("second")
      yield* f.transcript(thread.id, settled(2))
    }),
)

it.live("tells a side chat, once, what the Thread's running Turn has done so far", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const thread = yield* f.start()
    yield* f.transcript(thread.id, settled(1))
    yield* f.send(thread.id, "call:list_threads {}\nhold:second")
    yield* f.transcript(
      thread.id,
      (turns) => holding(turns) && JSON.stringify(turns.at(-1)?.parts).includes("list_threads"),
    )

    const side = yield* f.client.OpenSideChat({ threadId: thread.id })
    yield* f.send(side.id, "What is it doing?")
    const [first] = yield* f.transcript(side.id, settled(1))
    const told = JSON.stringify(first?.parts)
    assert.include(told, "<glass_running_turn>")
    assert.include(told, "It was asked: call:list_threads")
    assert.match(told, /- Tool \S*list_threads done/)

    yield* f.send(side.id, "And now?")
    const [, second] = yield* f.transcript(side.id, settled(2))
    assert.notInclude(JSON.stringify(second?.parts), "<glass_running_turn>")

    yield* f.release("second")
    yield* f.transcript(thread.id, settled(2))
  }),
)

it.live("tells a side chat which Turn its copy left out once its agent takes a message", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const thread = yield* f.start()
    yield* f.transcript(thread.id, settled(1))
    yield* f.send(thread.id, "hold:second")
    yield* f.transcript(thread.id, holding)

    const side = yield* f.client.OpenSideChat({ threadId: thread.id })
    yield* f.send(side.id, REFUSED_MESSAGE)
    const [refused] = yield* f.transcript(side.id, settled(1))
    assert.equal(refused?.ended?.ending._tag, "Failed")

    yield* f.release("second")
    yield* f.transcript(thread.id, settled(2))
    yield* f.send(thread.id, "And a third")
    yield* f.transcript(thread.id, settled(3))

    yield* f.send(side.id, "What was it doing?")
    const [, taken] = yield* f.transcript(side.id, settled(2))
    assert.include(JSON.stringify(taken?.parts), "It was asked: hold:second")

    yield* f.send(side.id, "And now?")
    const [, , last] = yield* f.transcript(side.id, settled(3))
    assert.notInclude(JSON.stringify(last?.parts), "<glass_running_turn>")
  }),
)

it.live("closing a side chat deletes it only while it has no messages", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const thread = yield* f.start()
    yield* f.transcript(thread.id, settled(1))

    const unused = yield* f.client.OpenSideChat({ threadId: thread.id })
    yield* f.client.CloseSideChat({ threadId: unused.id })
    yield* threadsWhen(f, (threads) => threads.every(({ id }) => id !== unused.id))

    const used = yield* f.client.OpenSideChat({ threadId: thread.id })
    yield* f.send(used.id, "Why greet?")
    yield* f.transcript(used.id, settled(1))
    yield* f.client.CloseSideChat({ threadId: used.id })

    const listed = yield* threadsWhen(f, (threads) =>
      threads.some(({ sideChat }) => sideChat?.used === true),
    )

    assert.sameMembers(
      listed.map(({ id }) => id),
      [thread.id, used.id],
    )
    assert.notEqual((yield* f.client.OpenSideChat({ threadId: thread.id })).id, used.id)

    const restarted = yield* f.restart
    const [turn] = yield* f.transcript(used.id, settled(1), restarted)
    assert.equal(turn?.message, "Why greet?")
    yield* until(restarted.WatchThreads().pipe(threadLists), (threads) =>
      threads.some(({ id, sideChat }) => id === used.id && sideChat?.used === true),
    )
  }),
)

it.live(
  "removing a side chat leaves the Thread's worktree, and removing the Thread takes both",
  () =>
    Effect.gen(function* () {
      const f = yield* threadsWithGit
      const thread = yield* f.start()
      yield* f.transcript(thread.id, settled(1))
      const worktree = f.worktree(thread.id)

      const unused = yield* f.client.OpenSideChat({ threadId: thread.id })
      yield* f.client.CloseSideChat({ threadId: unused.id })
      assert.isTrue(existsSync(worktree))

      const used = yield* f.client.OpenSideChat({ threadId: thread.id })
      yield* f.send(used.id, "hold:side")
      yield* f.transcript(used.id, holding)
      yield* f.client.RemoveThread({ threadId: used.id })
      assert.isTrue(existsSync(worktree))

      const kept = yield* f.client.OpenSideChat({ threadId: thread.id })
      yield* f.send(kept.id, "hold:side")
      yield* f.transcript(kept.id, holding)
      yield* f.client.RemoveThread({ threadId: thread.id })
      assert.isFalse(existsSync(worktree))
      assert.deepStrictEqual(yield* threadsWhen(f, (threads) => threads.length === 0), [])
    }),
)

it.live("a Thread keeps its worktree for as long as its side chat can't be removed", () =>
  Effect.gen(function* () {
    const f = yield* threadsWithGit
    const thread = yield* f.start()
    yield* f.transcript(thread.id, settled(1))
    const worktree = f.worktree(thread.id)
    yield* f.client.OpenSideChat({ threadId: thread.id })

    const change = (statement: string) =>
      Effect.sync(() => {
        const database = new DatabaseSync(join(f.home, ".project-glass", "glass.db"))
        database.exec(statement)
        database.close()
      })

    yield* change(`CREATE TRIGGER keep_side_chats BEFORE DELETE ON thread
      WHEN OLD.side_chat_of IS NOT NULL BEGIN SELECT RAISE(ABORT, 'kept'); END`)

    yield* Effect.flip(f.client.RemoveThread({ threadId: thread.id }))
    yield* Effect.flip(f.client.RemoveThread({ threadId: thread.id }))
    assert.isTrue(existsSync(worktree))

    yield* change("DROP TRIGGER keep_side_chats")
    yield* f.client.RemoveThread({ threadId: thread.id })
    assert.isFalse(existsSync(worktree))
    assert.deepStrictEqual(yield* threadsWhen(f, (threads) => threads.length === 0), [])
  }),
)

it.live("a Thread waits while its side chat does, and settling it stops the side chat", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const thread = yield* f.start()
    yield* f.transcript(thread.id, settled(1))
    const side = yield* f.client.OpenSideChat({ threadId: thread.id })
    yield* f.send(side.id, "Ask a question")
    yield* standingWhen(f, thread.id, "Waiting")

    yield* f.client.SettleThread({ threadId: thread.id })
    yield* standingWhen(f, thread.id, "Settled")
    const [turn] = yield* f.transcript(side.id, settled(1))
    assert.equal(turn?.ended?.ending._tag, "Stopped")
    yield* standingWhen(f, side.id, "Idle")
  }),
)

it.live("refuses side chats beside a Thread in a Sandbox", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const thread = yield* f.startSandbox()
    const refused = yield* f.client.OpenSideChat({ threadId: thread.id }).pipe(Effect.flip)
    assert.include(refused.message, "Sandbox")
  }),
)

it.live("an unused side chat opens again with its Thread's current settings", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const { id: threadId } = yield* f.start()
    yield* f.transcript(threadId, settled(1))

    const opened = yield* f.client.OpenSideChat({ threadId })
    const permissionMode = opened.permissionMode === "default" ? "acceptEdits" : "default"
    yield* f.client.ChangePermissionMode({ threadId, permissionMode })
    const again = yield* f.client.OpenSideChat({ threadId })

    assert.equal(again.id, opened.id)
    assert.equal(again.permissionMode, permissionMode)
  }),
)

it.live("a side chat whose first message was a Steer counts as used", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const { id: threadId } = yield* f.start()
    yield* f.transcript(threadId, settled(1))

    const steered = yield* f.client.OpenSideChat({ threadId })
    yield* f.client.Steer({ threadId: steered.id, message: "Why greet?", images: [] })

    yield* threadsWhen(f, (threads) => threads.some(({ sideChat }) => sideChat?.used === true))
    assert.notEqual((yield* f.client.OpenSideChat({ threadId })).id, steered.id)
  }),
)
