import { GitHubUnavailable, Revision } from "@glass/contracts"
import { Effect } from "effect"
import { describe, expect, it, vi } from "vite-plus/test"
import { eventually } from "../../test/eventually"
import { ViewedFilesStore } from "./useViewedFiles"
import {
  callBackend,
  FakeGitHub,
  fakePullRequest,
  type HeldCall,
  hold,
  next,
  testRegistry,
} from "../../test/testBackend"
import { pullRequestRef } from "../../test/workspace"
import { base } from "../../test/pullRequests"

const revision = new Revision({ base: "b0", head: "h1" })

const viewedStore = async () => {
  const calls: Array<HeldCall<"SetFileViewed">> = []

  const registry = testRegistry({
    seed: Effect.map(FakeGitHub, (github) =>
      github.seedPullRequest({
        number: pullRequestRef.number,
        base: base(revision.base),
        head: base(revision.head),
        changedFiles: ["already.ts", "new.ts", "other.ts", "ignored.ts"].map((path) => ({
          path,
          status: "modified",
          viewerViewedState: path === "already.ts" ? "VIEWED" : "UNVIEWED",
        })),
      }),
    ),
    handlers: { SetFileViewed: hold(calls) },
  })

  const pullRequest = await callBackend(registry, () => fakePullRequest())

  const store = new ViewedFilesStore(
    { pullRequest: { id: pullRequest.id }, revision, viewedPaths: ["already.ts"] },
    registry,
  )

  return { store, calls, pullRequest }
}

describe("ViewedFilesStore", () => {
  it("updates immediately during a save and coalesces rapid toggles into the latest choice", async () => {
    const { store, calls, pullRequest } = await viewedStore()

    store.set("new.ts", true)
    const call = await next(calls)

    store.set("new.ts", false)
    store.set("new.ts", true)
    store.set("new.ts", false)

    expect(store.snapshot().viewed).toEqual(new Set(["already.ts"]))
    expect(calls).toHaveLength(0)
    expect(call.payload).toEqual({
      pullRequestId: pullRequest.id,
      revision,
      path: "new.ts",
      viewed: true,
    })
    call.proceed()

    const latest = await next(calls)

    expect(latest.payload).toMatchObject({ path: "new.ts", viewed: false })
    latest.proceed()

    await eventually(() => expect(store.snapshot().saving.size).toBe(0))
    expect(calls).toHaveLength(0)
    expect(pullRequest.viewedPaths).toEqual(new Set(["already.ts"]))
  })

  it("restores the last confirmed choice if a queued write fails and retries the latest choice", async () => {
    const { store, calls, pullRequest } = await viewedStore()

    store.set("new.ts", true)
    const earlier = await next(calls)

    store.set("new.ts", false)
    earlier.proceed()
    const latest = await next(calls)

    latest.answer(Effect.fail(new GitHubUnavailable({ message: "Offline" })))
    await eventually(() => expect(store.snapshot().failures.has("new.ts")).toBe(true))
    expect(store.snapshot().viewed.has("new.ts")).toBe(true)

    store.retry("new.ts")
    const retry = await next(calls)

    expect(retry.payload.viewed).toBe(false)
    retry.proceed()

    await eventually(() => expect(store.snapshot().saving.size).toBe(0))
    expect(store.snapshot().viewed.has("new.ts")).toBe(false)
    expect(store.snapshot().failures.size).toBe(0)
    expect(pullRequest.viewedPaths.has("new.ts")).toBe(false)
  })

  it("rolls back only the failed file and retries the intended value", async () => {
    const { store, calls, pullRequest } = await viewedStore()

    store.set("already.ts", false)
    const failing = await next(calls)

    store.set("other.ts", true)
    const other = await next(calls)

    other.proceed()
    failing.answer(Effect.fail(new GitHubUnavailable({ message: "Offline" })))

    await eventually(() => expect(store.snapshot().failures.has("already.ts")).toBe(true))
    expect(store.snapshot().viewed).toEqual(new Set(["already.ts", "other.ts"]))

    store.retry("already.ts")
    const retry = await next(calls)

    expect(retry.payload.viewed).toBe(false)
    retry.proceed()

    await eventually(() => expect(store.snapshot().saving.size).toBe(0))
    expect(store.snapshot().failures.size).toBe(0)
    expect(store.snapshot().viewed).toEqual(new Set(["other.ts"]))
    expect(pullRequest.viewedPaths).toEqual(new Set(["other.ts"]))
  })

  it("waits for in-flight writes before reload and blocks further toggles while locked", async () => {
    const { store, calls, pullRequest } = await viewedStore()

    store.set("new.ts", true)
    const call = await next(calls)

    store.set("new.ts", false)
    const finished = vi.fn<() => void>()
    const locking = store.lock().then(finished)

    store.set("ignored.ts", true)

    expect(store.snapshot().locked).toBe(true)
    expect(store.snapshot().viewed.has("ignored.ts")).toBe(false)

    call.proceed()
    const latest = await next(calls)

    expect(finished).not.toHaveBeenCalled()
    expect(latest.payload.viewed).toBe(false)
    latest.proceed()
    await locking
    store.unlock()

    expect(store.snapshot().viewed.has("new.ts")).toBe(false)
    expect(store.snapshot().locked).toBe(false)
    expect(pullRequest.viewedPaths).toEqual(new Set(["already.ts"]))
  })
})
