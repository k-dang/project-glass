// @vitest-environment happy-dom
import { Effect, Stream } from "effect"
import { expect, it, vi } from "vite-plus/test"
import { eventually } from "../../test/eventually"
import { testRegistry } from "../../test/testBackend"
import { backendReachableAtom } from "./backend"
import { rememberedKey } from "./browserAddress"
import { lookedKey, minimisedKey } from "./leadRequests"
import { threadCleanupAtom } from "./threadCleanup"

it("replays cleanup after reconnect and confirms only a deleted partition", async ({
  onTestFinished,
}) => {
  const id = "removed"
  const key = rememberedKey(id)
  localStorage.setItem(key, "https://example.test/?private")
  localStorage.setItem(minimisedKey(id), "true")
  localStorage.setItem(lookedKey(id), "[]")

  const forgetSandboxBrowser = vi
    .fn<typeof window.glass.forgetSandboxBrowser>()
    .mockResolvedValueOnce("deferred")
    .mockResolvedValueOnce("deleted")

  vi.stubGlobal("glass", { forgetSandboxBrowser })
  onTestFinished(() => {
    vi.unstubAllGlobals()
    localStorage.removeItem(key)
    localStorage.removeItem(minimisedKey(id))
    localStorage.removeItem(lookedKey(id))
  })

  const confirmed: string[] = []

  const registry = testRegistry({
    handlers: {
      WatchThreadCleanup: () => Stream.make([id]),
      ConfirmThreadCleanup: ({ threadId }) =>
        Effect.sync(() => {
          confirmed.push(threadId)
        }),
    },
  })

  registry.mount(threadCleanupAtom)
  await eventually(() => expect(localStorage.getItem(key)).toBeNull())
  expect(localStorage.getItem(minimisedKey(id))).toBeNull()
  expect(localStorage.getItem(lookedKey(id))).toBeNull()
  expect(confirmed).toEqual([])
  registry.set(backendReachableAtom, false)
  registry.set(backendReachableAtom, true)
  await eventually(() => expect(confirmed).toEqual([id]))
  expect(forgetSandboxBrowser.mock.calls).toEqual([[id], [id]])
})
