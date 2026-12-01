import { expect, it } from "vite-plus/test"
import { type Caret, PickerState, seen } from "./composerPicker"

const caret = (before: string): Caret => ({ before, at: before.length + 1 })

it("keeps the highlight until the caret moves", () => {
  const highlighted = PickerState.Open({ trigger: "/", caret: caret("/"), highlight: 2 })

  expect(seen(highlighted, caret("/"), "/")).toBe(highlighted)
  expect(seen(highlighted, caret("/g"), "/")).toMatchObject({ highlight: 0 })
})
