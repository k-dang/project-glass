// @vitest-environment happy-dom
import { cleanup, render, waitFor } from "@testing-library/react"
import { StrictMode, useRef } from "react"
import { afterEach, expect, it, vi } from "vite-plus/test"
import type { ThreadsListFolds } from "./threadsArea"
import { useShift } from "./useShift"

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const folded: ThreadsListFolds = {
  working: false,
  settled: false,
  leads: new Set(),
  groups: new Set(),
  settledGroups: new Set(),
}

function List(props: { keys: ReadonlyArray<string>; folds?: ThreadsListFolds }) {
  const nav = useRef<HTMLElement>(null)
  useShift(nav, props.folds ?? folded)

  return (
    <nav ref={nav}>
      {props.keys.map((key) => (
        <div key={key} data-shift-key={key} />
      ))}
    </nav>
  )
}

const watchShifts = () => {
  const measure = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      const top =
        this.dataset.shiftKey === undefined
          ? 0
          : [...this.parentElement!.children].indexOf(this) * 20

      return new DOMRect(0, top, 100, 20)
    })

  const shifts: Array<{ key: string | undefined; keyframes: unknown }> = []
  vi.spyOn(HTMLElement.prototype, "animate").mockImplementation(function (
    this: HTMLElement,
    keyframes,
  ) {
    shifts.push({ key: this.dataset.shiftKey, keyframes })

    return new Animation()
  })

  return { measure, shifts }
}

it("shifts rows on the first reorder after mounting in StrictMode", async () => {
  const { measure, shifts } = watchShifts()

  const view = render(
    <StrictMode>
      <List keys={["a", "b", "c"]} />
    </StrictMode>,
  )

  await waitFor(() => expect(measure).toHaveBeenCalled())

  view.rerender(
    <StrictMode>
      <List keys={["c", "a", "b"]} />
    </StrictMode>,
  )

  expect(shifts).toEqual([
    { key: "c", keyframes: [{ translate: "0 40px" }, { translate: "0 0" }] },
    { key: "a", keyframes: [{ translate: "0 -20px" }, { translate: "0 0" }] },
    { key: "b", keyframes: [{ translate: "0 -20px" }, { translate: "0 0" }] },
  ])
})

it("moves rows in place when a section folds, then shifts the next reorder from there", async () => {
  const { measure, shifts } = watchShifts()
  const view = render(<List keys={["a", "b"]} />)
  await waitFor(() => expect(measure).toHaveBeenCalled())

  measure.mockClear()
  const opened = { ...folded, working: true }
  view.rerender(<List keys={["a", "opened", "b"]} folds={opened} />)
  await waitFor(() => expect(measure).toHaveBeenCalled())
  expect(shifts).toEqual([])

  view.rerender(<List keys={["opened", "b"]} folds={opened} />)

  expect(shifts).toEqual([
    { key: "opened", keyframes: [{ translate: "0 20px" }, { translate: "0 0" }] },
    { key: "b", keyframes: [{ translate: "0 20px" }, { translate: "0 0" }] },
  ])
})
