import { assert, it } from "@effect/vitest"
import { Option } from "effect"
import { Named, Naming, NamingEvent, nextNaming, Renaming } from "./threadBranchNaming"

const placeholder = "agent/1a2b3c4d"

const naming = Naming.make({ placeholder, request: "Fix the greeting" })

const renaming = Renaming.make({ placeholder, branch: "fix/greeting" })

const named = Named.make({})

it("takes a suggested name as the Thread's, leaving its branch for the host to rename", () => {
  assert.deepStrictEqual(
    nextNaming(naming, NamingEvent.Suggested({ branch: "fix/greeting" })),
    Option.some({ naming: renaming, change: { name: "fix/greeting" } }),
  )
})

it("keeps the branch it has when no name comes", () => {
  assert.deepStrictEqual(
    nextNaming(naming, NamingEvent.NotSuggested()),
    Option.some({ naming: named, change: {} }),
  )
})

it("ends with whatever branch the host has checked out after renaming", () => {
  for (const branch of ["fix/greeting", "feature/agent-chose", placeholder, null])
    assert.deepStrictEqual(
      nextNaming(renaming, NamingEvent.CheckedOut({ branch })),
      Option.some({ naming: named, change: { branch } }),
    )
})

it("ignores an event that doesn't belong to the current step", () => {
  const checkedOut = NamingEvent.CheckedOut({ branch: "fix/greeting" })
  const suggested = NamingEvent.Suggested({ branch: "fix/other" })

  assert.isTrue(Option.isNone(nextNaming(naming, checkedOut)))
  assert.isTrue(Option.isNone(nextNaming(renaming, suggested)))
  assert.isTrue(Option.isNone(nextNaming(renaming, NamingEvent.NotSuggested())))

  for (const event of [suggested, NamingEvent.NotSuggested(), checkedOut])
    assert.isTrue(Option.isNone(nextNaming(named, event)))
})
