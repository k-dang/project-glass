import { assert, it } from "@effect/vitest"
import { Effect } from "effect"
import { EventEmitter } from "node:events"
import { demoControls } from "./demoControls"
import { isolatedHome } from "./harness"

// Flaky: timed out after 30s in a full server run on a busy machine, then passed alone.
it.live.skip("releases pending replies even when the next hold starts immediately", () =>
  Effect.gen(function* () {
    const home = yield* isolatedHome
    const { held } = demoControls(home)
    const { waitForReplies } = demoControls(home)

    held.set(true)
    const response = new EventEmitter()
    const first = waitForReplies(response)
    assert.isDefined(first)
    held.set(false)
    held.set(true)

    yield* Effect.promise(() => first)
    assert.strictEqual(response.listenerCount("close"), 0)
    const next = waitForReplies(response)
    assert.isDefined(next)
    held.set(false)
    yield* Effect.promise(() => next)
    assert.isUndefined(waitForReplies(response))
  }).pipe(Effect.scoped),
)

it.live("drops a disconnected response without releasing the hold", () =>
  Effect.gen(function* () {
    const home = yield* isolatedHome
    const { held, waitForReplies } = demoControls(home)
    const response = new EventEmitter()

    held.set(true)
    const pending = waitForReplies(response)
    assert.isDefined(pending)
    response.emit("close")
    yield* Effect.promise(() => pending)
    assert.isTrue(held.active())
  }).pipe(Effect.scoped),
)
