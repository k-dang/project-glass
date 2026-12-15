import { act } from "@testing-library/react"
import { afterEach, expect, vi } from "vite-plus/test"
import { MERGED_SHOWN_FOR } from "../src/renderer/mergeSteps"
import { eventually } from "./eventually"

afterEach(() => {
  vi.restoreAllMocks()
})

export const holdMerged = () => {
  const ends: Array<() => void> = []
  const { setTimeout: realSetTimeout } = globalThis

  vi.spyOn(globalThis, "setTimeout").mockImplementation((run, delay, ...args) => {
    if (delay !== MERGED_SHOWN_FOR) return realSetTimeout(run, delay, ...args)

    ends.push(run)

    return realSetTimeout(() => {}, 0)
  })

  return {
    end: async () => {
      await eventually(() => expect(ends).toHaveLength(1))
      act(() => ends.forEach((run) => run()))
    },
  }
}
