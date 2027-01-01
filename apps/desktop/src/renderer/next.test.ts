import { expect, it } from "vite-plus/test"
import { followView, type NextItem } from "./next"

const checkIn: NextItem = {
  key: "check-in",
  title: "Retry",
  from: null,
  place: { in: "checkIn", id: "1" },
}

const question: NextItem = {
  key: "question",
  title: "Ship it?",
  from: null,
  place: { in: "inbox", id: "2" },
}

const both = [checkIn, question]

const onCheckIn = { path: "/inbox/check-ins/1", items: both, viewed: "check-in" }

const inInbox = { path: "/inbox", items: [question], viewed: "question" }

const cursor = { key: "check-in", order: ["check-in", "question"] }

it.each([
  ["before Glass returns to the Inbox", { ...onCheckIn, items: [question], viewed: null }],
  ["after Glass returns to the Inbox", { ...inInbox, items: both, viewed: "check-in" }],
])("keeps its place when an answered Check-in leaves %s", (_, between) => {
  const first = followView(onCheckIn, between, cursor)
  const second = followView(between, inInbox, first.cursor)

  expect(second.cursor).toEqual(cursor)
  expect([first.answered, second.answered].filter(Boolean)).toHaveLength(1)
})

it("follows you to the item you open yourself", () => {
  const moved = { path: "/inbox", items: both, viewed: "question" }

  expect(followView({ path: "/", items: both, viewed: null }, moved, cursor).cursor?.key).toBe(
    "question",
  )
})

it("starts from the item you're already on when it loads after the page", () => {
  const loading = { path: "/inbox", items: [], viewed: null }
  const loaded = { path: "/inbox", items: both, viewed: "check-in" }

  expect(followView(loading, loaded, null).cursor).toEqual(cursor)
})
