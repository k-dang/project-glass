import { Thread, ThreadsListed, ThreadsRemoved, threadChanges, threadLists } from "@glass/contracts"
import { Effect, Predicate, Stream } from "effect"
import { expect, it, vi } from "vite-plus/test"
import { threadFields } from "../../test/thread"
import { testRegistry } from "../../test/testBackend"
import { toast } from "@/components/ui/toast"
import { removeSettledThreads } from "./threadsArea"

vi.mock("@/components/ui/toast", () => ({ toast: vi.fn<typeof toast>() }))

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

  expect(
    changes.map((change) =>
      Predicate.isTagged(change, "Listed")
        ? ["Listed", change.threads.map(({ id }) => id)]
        : ["Changed", change.changed.map(({ id }) => id), change.removed],
    ),
  ).toEqual([
    ["Listed", ["b", "a"]],
    ["Changed", ["c"], []],
    ["Changed", ["b"], []],
    ["Changed", [], ["a"]],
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

it("replaces the list with a whole list, so a Thread gone while it wasn't watched doesn't linger", async () => {
  const kept = threadOf("a", "agent/a")
  const gone = threadOf("b", "agent/b")

  const lists = await Effect.runPromise(
    Stream.make(
      ThreadsListed.make({ threads: [gone, kept] }),
      ThreadsListed.make({ threads: [threadOf("a", "agent/a")] }),
    ).pipe(threadLists, Stream.runCollect),
  )

  expect(lists[1]).toEqual([kept])
  expect(lists[1]?.[0]).toBe(kept)
})

it("reports failures alongside removed and skipped Settled Threads", async () => {
  const result = new ThreadsRemoved({ removed: ["a"], kept: [], skipped: ["b"], failed: ["c"] })

  const registry = testRegistry({
    handlers: { RemoveSettledThreads: () => Effect.succeed(result) },
  })

  await removeSettledThreads(
    registry,
    ["a", "b", "c"].map((id) => threadOf(id, id)),
    false,
  )

  expect(toast).toHaveBeenCalledWith({
    type: "error",
    title: "Settled Threads: 1 removed, 1 skipped, 1 failed",
  })
})
