import { expect, it } from "vite-plus/test"
import { splitBySize } from "../../../scripts/testSequencer.ts"

it("puts every test file in exactly one shard, whatever order it finds them in", () => {
  const files = [90, 10, 40, 40, 5, 30, 20].map((size, index) => ({
    path: `${index}.test.ts`,
    size,
  }))

  const shards = splitBySize(files, 3)

  expect(shards.flat().toSorted((a, b) => (a.path < b.path ? -1 : 1))).toEqual(files)
  expect(splitBySize(files.toReversed(), 3)).toEqual(shards)
})
