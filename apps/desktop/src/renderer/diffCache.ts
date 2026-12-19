import { useWorkerPool } from "@pierre/diffs/react"
import { useEffect } from "react"
import type { ParsedFile } from "./changesView"

export interface DiffCachePool {
  readonly inspectCaches: () => { readonly diffCache: { readonly has: (key: string) => boolean } }
  readonly evictDiffFromCache: (cacheKey: string) => boolean
  readonly getStats: () => { readonly activeTasks: number; readonly queuedTasks: number }
  readonly subscribeToStatChanges: (
    callback: (stats: { readonly activeTasks: number; readonly queuedTasks: number }) => void,
  ) => () => void
}

interface PoolTracker {
  readonly retained: Map<string, number>
  readonly pendingEviction: Set<string>
  scheduled: boolean
  unsubscribe: (() => void) | null
}

const trackers = new WeakMap<DiffCachePool, PoolTracker>()

const trackerFor = (pool: DiffCachePool): PoolTracker => {
  const existing = trackers.get(pool)

  if (existing !== undefined) return existing

  const created: PoolTracker = {
    retained: new Map(),
    pendingEviction: new Set(),
    scheduled: false,
    unsubscribe: null,
  }

  trackers.set(pool, created)

  return created
}

const stopWatching = (tracker: PoolTracker) => {
  const unsubscribe = tracker.unsubscribe

  if (unsubscribe === null) return

  tracker.unsubscribe = null
  unsubscribe()
}

const evictPending = (pool: DiffCachePool, tracker: PoolTracker) => {
  if (tracker.pendingEviction.size === 0) return

  const { diffCache } = pool.inspectCaches()

  for (const key of tracker.pendingEviction) {
    if (diffCache.has(key)) pool.evictDiffFromCache(key)
  }
}

const flushEvictions = (pool: DiffCachePool, tracker: PoolTracker) => {
  tracker.scheduled = false
  evictPending(pool, tracker)

  const { activeTasks, queuedTasks } = pool.getStats()

  if (tracker.pendingEviction.size === 0 || (activeTasks === 0 && queuedTasks === 0)) {
    tracker.pendingEviction.clear()
    stopWatching(tracker)

    return
  }

  if (tracker.unsubscribe !== null) return

  let rawUnsubscribe: (() => void) | null = null
  let stopped = false

  const stop = () => {
    stopped = true

    if (tracker.unsubscribe === stop) tracker.unsubscribe = null

    rawUnsubscribe?.()
    rawUnsubscribe = null
  }

  tracker.unsubscribe = stop
  rawUnsubscribe = pool.subscribeToStatChanges((stats) => {
    evictPending(pool, tracker)

    if (
      tracker.pendingEviction.size === 0 ||
      (stats.activeTasks === 0 && stats.queuedTasks === 0)
    ) {
      tracker.pendingEviction.clear()
      stop()
    }
  })

  if (stopped) {
    rawUnsubscribe()
    rawUnsubscribe = null
  }
}

const cacheKeysOf = (files: ReadonlyArray<ParsedFile>): Array<string> => {
  const keys: Array<string> = []

  for (const { fileDiff } of files) {
    if (fileDiff.cacheKey === undefined) continue

    keys.push(fileDiff.cacheKey, `${fileDiff.cacheKey}:hydrated`)
  }

  return keys
}

export const retainDiffCache = (pool: DiffCachePool, files: ReadonlyArray<ParsedFile>) => {
  const keys = cacheKeysOf(files)

  if (keys.length === 0) return () => {}

  const tracker = trackerFor(pool)

  for (const key of keys) {
    tracker.retained.set(key, (tracker.retained.get(key) ?? 0) + 1)
    tracker.pendingEviction.delete(key)
  }

  if (tracker.pendingEviction.size === 0) stopWatching(tracker)

  let released = false

  return () => {
    if (released) return

    released = true

    for (const key of keys) {
      const remaining = (tracker.retained.get(key) ?? 0) - 1

      if (remaining > 0) tracker.retained.set(key, remaining)
      else {
        tracker.retained.delete(key)
        tracker.pendingEviction.add(key)
      }
    }

    if (tracker.pendingEviction.size > 0 && !tracker.scheduled) {
      tracker.scheduled = true
      queueMicrotask(() => flushEvictions(pool, tracker))
    }
  }
}

export function useRetainDiffCache(files: ReadonlyArray<ParsedFile>) {
  const pool = useWorkerPool()

  useEffect(() => (pool === undefined ? undefined : retainDiffCache(pool, files)), [pool, files])
}
