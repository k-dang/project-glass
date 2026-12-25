import { assert, it } from "@effect/vitest"
import { Named, namedByUser, Naming, NamingEvent, nextNaming, Renaming } from "./threadBranchNaming"

const placeholder = "agent/1a2b3c4d"

const naming = Naming.make({ placeholder, request: "Fix the greeting" })

const renaming = Renaming.make({ placeholder, branch: "fix/greeting" })

const named = Named.make({})

const suggested = NamingEvent.Suggested({ title: "Fix it", branch: "fix/greeting" })

it("keeps the branch it has when no name comes", () => {
  assert.deepStrictEqual(nextNaming(naming, NamingEvent.NotSuggested()), {
    naming: named,
    change: {},
  })
})

it("still names the branch, but not the Thread, once the user has named it", () => {
  const byUser = namedByUser(naming, "Mine")

  assert.deepStrictEqual(byUser.change, { name: "Mine" })
  assert.deepStrictEqual(nextNaming(byUser.naming, suggested), { naming: renaming, change: {} })
})

it("ignores an event that doesn't belong to the current step", () => {
  const checkedOut = NamingEvent.CheckedOut({ branch: "fix/greeting" })

  const unchanged = (state: typeof naming | typeof renaming | typeof named, event: NamingEvent) =>
    assert.deepStrictEqual(nextNaming(state, event), { naming: state, change: {} })

  unchanged(naming, checkedOut)
  unchanged(renaming, suggested)
  unchanged(renaming, NamingEvent.NotSuggested())

  for (const event of [suggested, NamingEvent.NotSuggested(), checkedOut]) unchanged(named, event)
})
