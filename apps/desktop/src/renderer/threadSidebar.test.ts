import { localPlace, Thread } from "@glass/contracts"
import { DateTime } from "effect"
import { expect, it } from "vite-plus/test"
import { sidebarGroups } from "./threadSidebar"

const group = { id: "g", name: "Greeting cleanup" }

const thread = (id: string, fields: Partial<typeof Thread.Type> = {}) =>
  new Thread({
    id,
    name: id,
    place: localPlace,
    checkout: null,
    branch: null,
    harness: "pi",
    model: null,
    effort: null,
    permissionMode: null,
    localSkills: false,
    createdAt: DateTime.makeUnsafe("2026-07-01T00:00:00Z"),
    sandbox: null,
    ...fields,
  })

const starter = thread("starter", { group })

const child = thread("child", { group, startedBy: starter.id })

const alone = thread("alone")

const ids = (rows: ReadonlyArray<{ id: string; members?: ReadonlyArray<Thread> }>) =>
  rows.map((row) => (row.members ? { [row.id]: row.members.map(({ id }) => id) } : row.id))

const place = (settled: ReadonlyArray<string>, working: ReadonlyArray<string> = []) => {
  const groups = sidebarGroups([child, alone, starter], new Set(working), new Set(settled))

  return { groups: ids(groups.groups), working: ids(groups.working), settled: ids(groups.settled) }
}

it("keeps a working Thread in its group, under the starter", () => {
  expect(place([], ["child", "alone"])).toEqual({
    groups: [{ g: ["starter", "child"] }],
    working: ["alone"],
    settled: [],
  })
})

it("moves a group into Settled only once all its Threads are settled", () => {
  expect(place(["starter", "alone"])).toEqual({
    groups: [{ g: ["child"] }],
    working: [],
    settled: ["alone", "starter"],
  })

  expect(place(["starter", "child", "alone"])).toEqual({
    groups: [],
    working: [],
    settled: [{ g: ["starter", "child"] }, "alone"],
  })
})
