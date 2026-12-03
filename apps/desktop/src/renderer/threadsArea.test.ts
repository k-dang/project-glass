import { Thread } from "@glass/contracts"
import { Effect, Stream } from "effect"
import { expect, it } from "vite-plus/test"
import { threadFields } from "../../test/thread"
import { keepUnchangedThreads } from "./threadsArea"

const threadOf = (id: string, name: string) => new Thread({ ...threadFields, id, name })

it("keeps each unchanged Thread's object and skips values where nothing changed", async () => {
  const first = [threadOf("a", "agent/a"), threadOf("b", "agent/b")]
  const same = [threadOf("a", "agent/a"), threadOf("b", "agent/b")]
  const renamed = [threadOf("a", "agent/a"), threadOf("b", "agent/renamed")]

  const values = await Effect.runPromise(
    Stream.make(first, same, renamed).pipe(keepUnchangedThreads, Stream.runCollect),
  )

  expect(values).toHaveLength(2)
  expect(values[0]?.[0]).toBe(first[0])
  expect(values[0]?.[1]).toBe(first[1])
  expect(values[1]?.[0]).toBe(first[0])
  expect(values[1]?.[1]).toBe(renamed[1])
})
