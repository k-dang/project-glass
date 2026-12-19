import { describe, expect, it } from "vite-plus/test"
import { layOut } from "./changesView"
import { emptyNearbyHighlights, primeNearbyHighlights } from "./nearbyHighlights"
import { changedFile } from "../../test/workspace"

const files = layOut([changedFile("a.ts"), changedFile("b.ts"), changedFile("c.ts")]).files

const viewer = {
  getContainerElement: () => ({ clientHeight: 400 }),
  getTopForItem: (id: string) => ({ "a.ts": 0, "b.ts": 120, "c.ts": 800 })[id],
  getItem: () => ({ collapsed: false }),
}

const context = (path: string, index: number, primed: Array<string>) => ({
  type: "diff" as const,
  index,
  top: viewer.getTopForItem(path) ?? 0,
  height: 100,
  item: { id: path, collapsed: false, fileDiff: files[index]!.fileDiff },
  instance: {
    primeHighlightCache: (fileDiff: (typeof files)[number]["fileDiff"]) => {
      primed.push(fileDiff.cacheKey ?? fileDiff.name)

      return Promise.resolve()
    },
  },
})

describe("primeNearbyHighlights", () => {
  it("primes each nearby file once and skips later update walks", () => {
    const primed: Array<string> = []
    const state = emptyNearbyHighlights()
    const first = context("a.ts", 0, primed)

    primeNearbyHighlights("mount", first, files, viewer, state)
    primeNearbyHighlights("update", first, files, viewer, state)
    primeNearbyHighlights("mount", context("b.ts", 1, primed), files, viewer, state)

    expect(primed).toEqual([files[1]!.fileDiff.cacheKey])
  })

  it("does not prime on unmount and walks again after a collapse", () => {
    const primed: Array<string> = []
    const state = emptyNearbyHighlights()
    const first = context("a.ts", 0, primed)

    primeNearbyHighlights("unmount", first, files, viewer, state)
    expect(primed).toEqual([])

    primeNearbyHighlights("mount", first, files, viewer, state)
    primeNearbyHighlights(
      "update",
      { ...first, item: { ...first.item, collapsed: true } },
      files,
      viewer,
      state,
    )
    primeNearbyHighlights("update", first, files, viewer, state)

    expect(primed).toEqual([files[1]!.fileDiff.cacheKey])
  })

  it("skips placeholders and collapsed neighbors", () => {
    const primed: Array<string> = []
    const state = emptyNearbyHighlights()

    const mixed = layOut([changedFile("a.ts"), changedFile("b.ts"), changedFile("c.ts")]).files.map(
      (entry, index) => (index === 1 ? { ...entry, placeholder: "Binary file not shown" } : entry),
    )

    primeNearbyHighlights(
      "mount",
      context("a.ts", 0, primed),
      mixed,
      {
        ...viewer,
        getItem: (id) => ({ collapsed: id === "c.ts" }),
        getTopForItem: (id) => ({ "a.ts": 0, "b.ts": 120, "c.ts": 160 })[id],
      },
      state,
    )

    expect(primed).toEqual([])
  })
})
