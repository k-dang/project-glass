import { expect, it } from "vite-plus/test"
import { ChangedFile, TextPatch } from "@glass/contracts"
import { layOut } from "./changesView"
import { withoutChanges } from "./sinceLook"
import { lookedWhen } from "./sinceLooked"

const undone = (after: string, hunks: string) => {
  const file = new ChangedFile({
    path: "a.ts",
    previousPath: null,
    changeType: "modified",
    additions: 1,
    deletions: 1,
    patch: TextPatch.make({ hunks }),
  })

  const diff = layOut([file]).diffOf("a.ts")

  return diff === null ? null : withoutChanges(after, diff)
}

it.each([
  {
    name: "a changed line between unchanged ones",
    before: "1\n2\n3\n4\n5\n",
    after: "1\n2\nthree\n4\n5\n",
    hunks: "@@ -2,3 +2,3 @@\n 2\n-3\n+three\n 4",
  },
  {
    name: "lines only removed and lines only added",
    before: "1\n2\n3\n4\n5\n",
    after: "1\n3\n4\nnew\n5\n",
    hunks: "@@ -2 +1,0 @@\n-2\n@@ -4,0 +4 @@\n+new",
  },
  {
    name: "a last line without a newline",
    before: "1\n2",
    after: "1\ntwo",
    hunks:
      "@@ -1,2 +1,2 @@\n 1\n-2\n\\ No newline at end of file\n+two\n\\ No newline at end of file",
  },
])("rebuilds the older file from $name", ({ before, after, hunks }) => {
  expect(undone(after, hunks)).toBe(before)
})

it("names the day you looked, and the date once a weekday would be ambiguous", () => {
  const now = new Date(2026, 9, 15, 12)
  const at = (day: number) => lookedWhen(new Date(2026, 9, day, 9), now)

  expect(at(15)).toMatch(/^today at /)
  expect(at(14)).toMatch(/^yesterday at /)
  expect(at(9)).toMatch(/^\p{L}+ at /u)
  expect(at(8)).toMatch(/^on .*2026/)
})
