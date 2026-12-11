// @vitest-environment happy-dom
import { cleanup, render, waitFor } from "@testing-library/react"
import { StrictMode, useRef } from "react"
import { afterEach, expect, it, vi } from "vite-plus/test"
import { useShift } from "./useShift"

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function List(props: { keys: ReadonlyArray<string> }) {
  const nav = useRef<HTMLElement>(null)
  useShift(nav)

  return (
    <nav ref={nav}>
      {props.keys.map((key) => (
        <div key={key} data-shift-key={key} />
      ))}
    </nav>
  )
}

it("shifts rows on the first reorder after mounting in StrictMode", async () => {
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
