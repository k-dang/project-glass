import { describe, expect, it } from "vite-plus/test"
import { layOut, pullRequestCacheScope } from "./changesView"
import { type DiffCachePool, retainDiffCache } from "./diffCache"
import { changedFile, pullRequestRef, revision } from "../../test/workspace"

type Stats = { readonly activeTasks: number; readonly queuedTasks: number }

const fakePool = () => {
  const diffCache = new Set<string>()
  const evicted: Array<string> = []
  const subscribers = new Set<(stats: Stats) => void>()
  let stats: Stats = { activeTasks: 0, queuedTasks: 0 }

  const pool: DiffCachePool = {
    inspectCaches: () => ({ diffCache }),
    evictDiffFromCache: (key) => {
      evicted.push(key)

      return diffCache.delete(key)
    },
    getStats: () => stats,
    subscribeToStatChanges: (callback) => {
      subscribers.add(callback)
      callback(stats)

      return () => {
        subscribers.delete(callback)
      }
    },
  }

  return {
    pool,
    diffCache,
    evicted,
    subscriberCount: () => subscribers.size,
    setStats: (next: Stats) => {
      stats = next

      for (const callback of subscribers) callback(stats)
    },
  }
}

const flushMicrotasks = () => Promise.resolve()

describe("retainDiffCache", () => {
  const scope = pullRequestCacheScope(pullRequestRef, revision)

  it("evicts base and hydrated cache keys when released, skipping uncached keys", async () => {
    const { pool, diffCache, evicted } = fakePool()
    const { files } = layOut([changedFile("a.ts"), changedFile("b.ts")], scope)
    const keyA = files[0]!.fileDiff.cacheKey!
    const keyB = files[1]!.fileDiff.cacheKey!

    diffCache.add(keyA)
    diffCache.add(`${keyA}:hydrated`)
    diffCache.add("unrelated")

    const release = retainDiffCache(pool, files)
    release()
    release()

    await flushMicrotasks()

    expect([...diffCache]).toEqual(["unrelated"])
    expect(evicted).toEqual([keyA, `${keyA}:hydrated`])
    expect(evicted).not.toContain(keyB)
  })

  it("keeps keys cached while another view retains them and cancels eviction on immediate re-retain", async () => {
    const { pool, diffCache, evicted } = fakePool()
    const { files } = layOut([changedFile("a.ts")], scope)
    const key = files[0]!.fileDiff.cacheKey!

    diffCache.add(key)

    const releaseFirst = retainDiffCache(pool, files)
    const releaseSecond = retainDiffCache(pool, files)

    releaseFirst()
    await flushMicrotasks()

    expect(diffCache.has(key)).toBe(true)
    expect(evicted).toEqual([])

    releaseSecond()
    const releaseRemount = retainDiffCache(pool, files)
    await flushMicrotasks()

    expect(diffCache.has(key)).toBe(true)
    expect(evicted).toEqual([])

    releaseRemount()
    await flushMicrotasks()

    expect(diffCache.has(key)).toBe(false)
    expect(evicted).toEqual([key])
  })

  it("evicts entries inserted by in-flight prime tasks after release and unsubscribes once idle", async () => {
    const { pool, diffCache, evicted, subscriberCount, setStats } = fakePool()
    const { files } = layOut([changedFile("a.ts")], scope)
    const key = files[0]!.fileDiff.cacheKey!

    setStats({ activeTasks: 1, queuedTasks: 0 })

    const release = retainDiffCache(pool, files)
    release()
    await flushMicrotasks()

    expect(subscriberCount()).toBe(1)
    expect(evicted).toEqual([])

    diffCache.add(key)
    setStats({ activeTasks: 0, queuedTasks: 0 })

    expect(diffCache.has(key)).toBe(false)
    expect(evicted).toEqual([key])
    expect(subscriberCount()).toBe(0)
  })

  it("unsubscribes cleanly when the pool turns idle synchronously during subscribe", async () => {
    const { diffCache, subscriberCount, ...rest } = fakePool()
    let reads = 0

    const pool: DiffCachePool = {
      ...rest.pool,
      getStats: () =>
        ++reads === 1 ? { activeTasks: 1, queuedTasks: 0 } : { activeTasks: 0, queuedTasks: 0 },
      subscribeToStatChanges: (callback) => {
        rest.setStats({ activeTasks: 0, queuedTasks: 0 })

        return rest.pool.subscribeToStatChanges(callback)
      },
    }

    const { files } = layOut([changedFile("a.ts")], scope)
    diffCache.add(files[0]!.fileDiff.cacheKey!)

    const release = retainDiffCache(pool, files)
    release()
    await flushMicrotasks()

    expect(diffCache.size).toBe(0)
    expect(subscriberCount()).toBe(0)
  })
})
