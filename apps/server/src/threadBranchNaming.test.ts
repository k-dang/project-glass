import { assert, it } from "@effect/vitest"
import { Option } from "effect"
import {
  Named,
  Naming,
  NamingBranch,
  NamingEvent,
  nextNaming,
  Renaming,
} from "./threadBranchNaming"

const placeholder = "agent/1a2b3c4d"

const naming = Naming.make({ placeholder, request: "Fix the greeting" })

const renaming = Renaming.make({ placeholder, branch: "fix/greeting" })

const named = Named.make({})

it("keeps the branch it has when no name comes", () => {
  assert.deepStrictEqual(
    nextNaming(naming, NamingEvent.NotSuggested()),
    Option.some({ naming: named, change: {} }),
  )
})

it("still names the branch, but not the Thread, once the user has named it", () => {
  const branchOnly = NamingBranch.make({ placeholder, request: "Fix the greeting" })

  assert.deepStrictEqual(
    nextNaming(naming, NamingEvent.UserNamed({ name: "Mine" })),
    Option.some({ naming: branchOnly, change: { name: "Mine" } }),
  )
  assert.deepStrictEqual(
    nextNaming(branchOnly, NamingEvent.Suggested({ title: "Theirs", branch: "fix/greeting" })),
    Option.some({ naming: renaming, change: {} }),
  )
})

it("renames a Thread without disturbing the branch step it is on", () => {
  for (const state of [renaming, named])
    assert.deepStrictEqual(
      nextNaming(state, NamingEvent.UserNamed({ name: "Mine" })),
      Option.some({ naming: state, change: { name: "Mine" } }),
    )
})

it("ignores an event that doesn't belong to the current step", () => {
  const checkedOut = NamingEvent.CheckedOut({ branch: "fix/greeting" })
  const suggested = NamingEvent.Suggested({ title: "Fix something else", branch: "fix/other" })

  assert.isTrue(Option.isNone(nextNaming(naming, checkedOut)))
  assert.isTrue(Option.isNone(nextNaming(renaming, suggested)))
  assert.isTrue(Option.isNone(nextNaming(renaming, NamingEvent.NotSuggested())))

  for (const event of [suggested, NamingEvent.NotSuggested(), checkedOut])
    assert.isTrue(Option.isNone(nextNaming(named, event)))
})
