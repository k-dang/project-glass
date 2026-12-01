import { assert, it } from "@effect/vitest"
import { Option } from "effect"
import { Removal, RemovalEvent, removalAfter } from "./threadRemoval"

const failed = Removal.Failed({ reason: "Couldn't remove the worktree." })

it("starts removing an active Thread, and again one whose removal failed", () => {
  assert.deepStrictEqual(
    removalAfter(Removal.Active(), RemovalEvent.Remove()),
    Option.some(Removal.Removing()),
  )
  assert.deepStrictEqual(
    removalAfter(failed, RemovalEvent.Remove()),
    Option.some(Removal.Removing()),
  )
})

it("refuses to remove a Thread already being removed or removed", () => {
  assert.isTrue(Option.isNone(removalAfter(Removal.Removing(), RemovalEvent.Remove())))
  assert.isTrue(Option.isNone(removalAfter(Removal.Removed(), RemovalEvent.Remove())))
})

it("ends a removal only while it runs, as removed or failed with its reason", () => {
  assert.deepStrictEqual(
    removalAfter(Removal.Removing(), RemovalEvent.Finish()),
    Option.some(Removal.Removed()),
  )
  assert.deepStrictEqual(
    removalAfter(Removal.Removing(), RemovalEvent.Fail({ reason: failed.reason })),
    Option.some(failed),
  )
  assert.isTrue(Option.isNone(removalAfter(Removal.Active(), RemovalEvent.Finish())))
  assert.isTrue(Option.isNone(removalAfter(failed, RemovalEvent.Fail({ reason: "Again" }))))
})
