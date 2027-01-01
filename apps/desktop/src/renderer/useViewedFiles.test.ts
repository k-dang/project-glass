import { GitHubUnavailable } from "@glass/contracts"
import { Effect } from "effect"
import { describe, expect, it, vi } from "vite-plus/test"
import { eventually } from "../../test/eventually"
import { ViewedFilesStore } from "./useViewedFiles"
import { next, park, type ParkedCall, storeRegistry } from "../../test/calls"
import { revision } from "../../test/workspace"

const viewedStore = () => {
  const calls: Array<ParkedCall<"SetFileViewed">> = []

  const store = new ViewedFilesStore(
    { pullRequest: { id: "PR_1" }, revision, viewedPaths: ["already.ts"] },
    storeRegistry({ SetFileViewed: park(calls) }),
  )

  return { store, calls }
}

describe("ViewedFilesStore", () => {
  it("updates immediately during a save and coalesces rapid toggles into the latest choice", async () => {
    const { store, calls } = viewedStore()

    store.set("new.ts", true)
    const call = await next(calls)

    store.set("new.ts", false)
    store.set("new.ts", true)
    store.set("new.ts", false)

    expect(store.snapshot().viewed).toEqual(new Set(["already.ts"]))
    expect(calls).toHaveLength(0)
    expect(call.payload).toEqual({
      pullRequestId: "PR_1",
      revision,
      path: "new.ts",
      viewed: true,
    })
    call.answer(Effect.void)

    const latest = await next(calls)

    expect(latest.payload).toMatchObject({ path: "new.ts", viewed: false })
    latest.answer(Effect.void)

    await eventually(() => expect(store.snapshot().saving.size).toBe(0))
    expect(calls).toHaveLength(0)
  })

  it("restores the last confirmed choice if a queued write fails and retries the latest choice", async () => {
    const { store, calls } = viewedStore()

    store.set("new.ts", true)
    const earlier = await next(calls)

    store.set("new.ts", false)
    earlier.answer(Effect.void)
    const latest = await next(calls)

    latest.answer(Effect.fail(new GitHubUnavailable({ message: "Offline" })))
    await eventually(() => expect(store.snapshot().failures.has("new.ts")).toBe(true))
    expect(store.snapshot().viewed.has("new.ts")).toBe(true)

    store.retry("new.ts")
    const retry = await next(calls)

    expect(retry.payload.viewed).toBe(false)
    retry.answer(Effect.void)

    await eventually(() => expect(store.snapshot().saving.size).toBe(0))
    expect(store.snapshot().viewed.has("new.ts")).toBe(false)
    expect(store.snapshot().failures.size).toBe(0)
  })

  it("rolls back only the failed file and retries the intended value", async () => {
    const { store, calls } = viewedStore()

    store.set("already.ts", false)
    const failing = await next(calls)

    store.set("other.ts", true)
    const other = await next(calls)

    other.answer(Effect.void)
    failing.answer(Effect.fail(new GitHubUnavailable({ message: "Offline" })))

    await eventually(() => expect(store.snapshot().failures.has("already.ts")).toBe(true))
    expect(store.snapshot().viewed).toEqual(new Set(["already.ts", "other.ts"]))

    store.retry("already.ts")
    const retry = await next(calls)

    expect(retry.payload.viewed).toBe(false)
    retry.answer(Effect.void)

    await eventually(() => expect(store.snapshot().saving.size).toBe(0))
    expect(store.snapshot().failures.size).toBe(0)
    expect(store.snapshot().viewed).toEqual(new Set(["other.ts"]))
  })

  it("waits for in-flight writes before reload and blocks further toggles while locked", async () => {
    const { store, calls } = viewedStore()

    store.set("new.ts", true)
    const call = await next(calls)

    store.set("new.ts", false)
    const finished = vi.fn<() => void>()
    store.lock()
    const draining = store.drain().then(finished)

    store.set("ignored.ts", true)

    expect(store.snapshot().locked).toBe(true)
    expect(store.snapshot().viewed.has("ignored.ts")).toBe(false)

    call.answer(Effect.void)
    const latest = await next(calls)

    expect(finished).not.toHaveBeenCalled()
    expect(latest.payload.viewed).toBe(false)
    latest.answer(Effect.void)
    await draining
    store.unlock()

    expect(store.snapshot().viewed.has("new.ts")).toBe(false)
    expect(store.snapshot().locked).toBe(false)
  })
})
