import { Thread, threadChanges, threadLists } from "@glass/contracts"
import { Effect, Stream } from "effect"
import { expect, it } from "vite-plus/test"
import { threadFields } from "../../test/thread"

const threadOf = (id: string, name: string) => new Thread({ ...threadFields, id, name })

it("sends only what changed and rebuilds each list, keeping unchanged Threads' objects", async () => {
  const first = [threadOf("b", "agent/b"), threadOf("a", "agent/a")]
  const same = [threadOf("b", "agent/b"), threadOf("a", "agent/a")]
  const started = [threadOf("c", "agent/c"), ...same]

  const renamed = [
    threadOf("c", "agent/c"),
    threadOf("b", "agent/renamed"),
    threadOf("a", "agent/a"),
  ]

  const archived = [renamed[0]!, renamed[1]!]

  const changes = await Effect.runPromise(
    Stream.make(first, same, started, renamed, archived).pipe(threadChanges, Stream.runCollect),
  )

  expect(changes.map((change) => [change.changed.map(({ id }) => id), change.removed])).toEqual([
    [["b", "a"], []],
    [["c"], []],
    [["b"], []],
    [[], ["a"]],
  ])

  const lists = await Effect.runPromise(
    Stream.fromIterable(changes).pipe(threadLists, Stream.runCollect),
  )

  expect(lists.map((list) => list.map(({ name }) => name))).toEqual([
    ["agent/b", "agent/a"],
    ["agent/c", "agent/b", "agent/a"],
    ["agent/c", "agent/renamed", "agent/a"],
    ["agent/c", "agent/renamed"],
  ])
  expect(lists[1]?.[1]).toBe(first[0])
  expect(lists[2]?.[2]).toBe(first[1])
})
