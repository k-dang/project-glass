// @vitest-environment happy-dom
import { Effect, Exit } from "effect"
import { it, expect } from "vite-plus/test"
import { storeRegistry, park, next, type ParkedCall } from "../../test/calls"
import { eventually } from "../../test/eventually"
import { backendConnectedAtom } from "./backend"
import { outbox, pendingReply } from "./outbox"
import { openReplies, replies } from "./replyStore"

it("reopens an offline reply and repeats the same submission after losing the acknowledgement", async () => {
  const sends: Array<ParkedCall<"SendMessage">> = []
  const handlers = { SendMessage: park(sends) }
  const first = storeRegistry(handlers)
  first.set(backendConnectedAtom, false)

  const sent = {
    message: "Please check",
    images: [{ mediaType: "image/png", data: "AQID" }],
    feedback: ["note"],
  } as const

  await Effect.runPromise(first.get(outbox).submit("thread", sent))
  expect(sends).toHaveLength(0)
  first.dispose()

  const reopened = storeRegistry(handlers)
  reopened.get(outbox)
  const attempt = await next(sends)
  expect(attempt.payload).toMatchObject(sent)
  reopened.set(backendConnectedAtom, false)
  reopened.set(backendConnectedAtom, true)
  const replay = await next(sends)
  expect(replay.payload).toEqual(attempt.payload)
  replay.answer(Effect.void)
  await eventually(() => expect(reopened.get(pendingReply("thread"))).toBeNull())
  const db = openReplies()
  expect(await replies(db)).toEqual([])
  const connection = await db
  connection.close()
})

it("won't replace an outstanding reply when local storage refuses a second write", async () => {
  const registry = storeRegistry({})
  registry.set(backendConnectedAtom, false)
  const box = registry.get(outbox)
  const sent = { message: "One", images: [], feedback: [] }
  await Effect.runPromise(box.submit("thread", sent))
  const result = await Effect.runPromiseExit(box.submit("thread", { ...sent, message: "Two" }))
  expect(Exit.isFailure(result)).toBe(true)
  expect(registry.get(pendingReply("thread"))?.input.message).toBe("One")
})
