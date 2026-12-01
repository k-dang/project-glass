import { assert, it } from "@effect/vitest"
import { Effect } from "effect"
import { attachedOf, hostedOn, noHost, pendingFollow, stepLocalHost } from "./localHostState"

const old = { name: "old host" }

const fresh = { name: "fresh host" }

const follow = Effect.void

const reattached = stepLocalHost(noHost<object>(), {
  type: "reattached",
  attached: old,
  follow,
  carriedOn: new Set(["thread-1"]),
})

const followed = stepLocalHost(reattached, { type: "followed" })

it("holds a reattached host's journal until Glass follows it, once", () => {
  assert.strictEqual(pendingFollow(reattached), follow)
  assert.strictEqual(attachedOf(followed), old)
  assert.isNull(pendingFollow(followed))
  assert.strictEqual(stepLocalHost(followed, { type: "followed" }), followed)
})

it("reports the Threads a stopped host carried on and those placed on it since", () => {
  const placed = stepLocalHost(followed, { type: "hosted", threadId: "thread-2" })

  assert.deepStrictEqual(hostedOn(placed), ["thread-1", "thread-2"])
  assert.deepStrictEqual(hostedOn(stepLocalHost(placed, { type: "stopped", attached: old })), [])
})

it("leaves a removed Thread out of the Threads a stopped host reports", () => {
  const removed = stepLocalHost(followed, { type: "unhosted", threadId: "thread-1" })

  assert.deepStrictEqual(hostedOn(removed), [])
  assert.strictEqual(stepLocalHost(removed, { type: "unhosted", threadId: "thread-1" }), removed)
})

it("starts a launched host with no Threads, not those of the host before it", () => {
  const stopped = stepLocalHost(followed, { type: "stopped", attached: old })
  const launched = stepLocalHost(stopped, { type: "launched", attached: fresh })

  assert.strictEqual(attachedOf(launched), fresh)
  assert.deepStrictEqual(hostedOn(launched), [])
})

it("ignores a stop from a host Glass no longer follows", () => {
  const launched = stepLocalHost(noHost<object>(), { type: "launched", attached: fresh })

  assert.strictEqual(stepLocalHost(launched, { type: "stopped", attached: old }), launched)
})

it("keeps the followed host when another reattaches or launches", () => {
  const events = [
    { type: "reattached", attached: fresh, follow, carriedOn: new Set<string>() },
    { type: "launched", attached: fresh },
  ] as const

  for (const event of events) assert.strictEqual(stepLocalHost<object>(followed, event), followed)
})
