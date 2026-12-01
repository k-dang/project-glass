import { BrowserControl, BrowserPageRefused } from "@glass/contracts"
import { assert, it } from "@effect/vitest"
import { Effect, Fiber, Option, Stream } from "effect"
import { eventually } from "../test/eventually"
import { BrowserPages, nextPageConnection, PageConnectionEvent } from "./BrowserPages"

const current = <A>(stream: Stream.Stream<A>) =>
  Stream.runHead(stream).pipe(Effect.map(Option.getOrThrow))

const askedWindow = (pages: BrowserPages["Service"]) =>
  eventually(
    current(pages.requests).pipe(
      Effect.map((requests) => {
        assert.lengthOf(requests, 1)

        return requests[0]!
      }),
    ),
  )

const refuse = (pages: BrowserPages["Service"], id: string) =>
  pages.answer(id, BrowserPageRefused.make({ message: "No pane in this test." }))

it.effect(
  "refuses the agent's open and act while the user has taken over, keeps its reads, and shows each call running",
  () =>
    Effect.gen(function* () {
      const pages = yield* BrowserPages

      yield* pages.takeOver("thread")

      const opened = yield* Effect.flip(pages.open("thread", "http://localhost:3000/"))
      const acted = yield* Effect.flip(pages.act("thread", { action: "click", ref: "e2" }))

      assert.deepStrictEqual([opened._tag, acted._tag], ["BrowserTakenOver", "BrowserTakenOver"])
      assert.deepStrictEqual(yield* current(pages.requests), [])

      const reading = yield* Effect.forkChild(Effect.flip(pages.read("thread")))
      const read = yield* askedWindow(pages)

      assert.deepStrictEqual(yield* current(pages.control), [
        new BrowserControl({ threadId: "thread", agentUsing: true, userTookOver: true }),
      ])

      yield* refuse(pages, read.id)
      assert.strictEqual((yield* Fiber.join(reading)).message, "No pane in this test.")

      yield* pages.handBack("thread")
      assert.deepStrictEqual(yield* current(pages.control), [])

      const opening = yield* Effect.forkChild(Effect.flip(pages.open("thread", undefined)))
      const open = yield* askedWindow(pages)

      yield* refuse(pages, open.id)
      assert.strictEqual((yield* Fiber.join(opening)).message, "No pane in this test.")
      assert.deepStrictEqual(yield* current(pages.control), [])
    }).pipe(Effect.provide(BrowserPages.layer)),
)

it.effect("stops the agent's acting call that's still running when the user takes over", () =>
  Effect.gen(function* () {
    const pages = yield* BrowserPages

    const acting = yield* Effect.forkChild(
      Effect.flip(pages.act("thread", { action: "click", ref: "e2" })),
    )

    yield* askedWindow(pages)
    yield* pages.takeOver("thread")

    assert.strictEqual((yield* Fiber.join(acting))._tag, "BrowserTakenOver")
    assert.deepStrictEqual(yield* current(pages.control), [
      new BrowserControl({ threadId: "thread", agentUsing: false, userTookOver: true }),
    ])
  }).pipe(Effect.provide(BrowserPages.layer)),
)

it("keeps one connection to a Thread's Browser pane, and closes each one it lets go", () => {
  const { Asked, Opened, Failed, Dropped } = PageConnectionEvent
  const step = nextPageConnection<string, string>

  const opening = step(undefined, Asked({ endpoint: "pane-1", settled: "first" }))
  const waiting = step(opening.next, Asked({ endpoint: "pane-1", settled: "second" }))
  const opened = step(opening.next, Opened({ settled: "first", connection: "a" }))
  const replaced = step(opened.next, Asked({ endpoint: "pane-2", settled: "third" }))
  const late = step(replaced.next, Opened({ settled: "first", connection: "b" }))
  const failed = step(replaced.next, Failed({ settled: "third" }))
  const dropped = step(opened.next, Dropped({ connection: "a" }))
  const droppedOld = step(opened.next, Dropped({ connection: "b" }))

  assert.deepStrictEqual(opening, {
    next: { status: "opening", endpoint: "pane-1", settled: "first" },
    close: undefined,
  })
  assert.strictEqual(waiting.next, opening.next)
  assert.deepStrictEqual(opened.next, { status: "open", endpoint: "pane-1", connection: "a" })
  assert.deepStrictEqual(replaced, {
    next: { status: "opening", endpoint: "pane-2", settled: "third" },
    close: "a",
  })
  assert.deepStrictEqual(late, { next: replaced.next, close: "b" })
  assert.deepStrictEqual(failed, { next: undefined, close: undefined })
  assert.deepStrictEqual(dropped, { next: undefined, close: "a" })
  assert.deepStrictEqual(droppedOld, { next: opened.next, close: undefined })
})
