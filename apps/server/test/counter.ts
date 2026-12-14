import { type Cause, Effect, Queue, Stream } from "effect"
import { until } from "./until.ts"

export const counter = () => {
  let seen = 0
  const watchers = new Set<Queue.Queue<number, Cause.Done>>()

  const counts = Stream.callback<number>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        watchers.add(queue)
        Queue.offerUnsafe(queue, seen)
      }),
      () => Effect.sync(() => watchers.delete(queue)),
    ),
  )

  return {
    add: () => {
      seen++

      for (const watcher of watchers) Queue.offerUnsafe(watcher, seen)
    },
    reached: (count: number) => until(counts, (current) => current >= count, `a count of ${count}`),
  }
}
