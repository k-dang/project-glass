import { assert, it } from "@effect/vitest"
import { Option, Result } from "effect"
import { Removal, RemovalEvent, removalAfter } from "./threadRemoval"

const failed = Removal.Failed({ reason: "Couldn't remove the worktree." })

const removing = Option.some(Removal.Removing())

it("starts removing a Thread not being removed, and again one whose removal failed", () => {
  assert.deepStrictEqual(
    removalAfter(Option.none(), RemovalEvent.Remove()),
    Result.succeed(removing),
  )
  assert.deepStrictEqual(
    removalAfter(Option.some(failed), RemovalEvent.Remove()),
    Result.succeed(removing),
  )
})

it("refuses to remove a Thread already being removed", () => {
  assert.isTrue(Result.isFailure(removalAfter(removing, RemovalEvent.Remove())))
})

it("ends only a running removal, gone once finished or failed with its reason", () => {
  assert.deepStrictEqual(
    removalAfter(removing, RemovalEvent.Finish()),
    Result.succeed(Option.none()),
  )
  assert.deepStrictEqual(
    removalAfter(removing, RemovalEvent.Fail({ reason: failed.reason })),
    Result.succeed(Option.some(failed)),
  )
  assert.isTrue(Result.isFailure(removalAfter(Option.none(), RemovalEvent.Finish())))
  assert.isTrue(
    Result.isFailure(removalAfter(Option.some(failed), RemovalEvent.Fail({ reason: "Again" }))),
  )
})
