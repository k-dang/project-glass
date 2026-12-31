// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, expect, it } from "vite-plus/test"
import { Button } from "./button"
import { TooltipHint } from "./tooltip"

afterEach(cleanup)

const openHint = async () => {
  const user = userEvent.setup()
  render(
    <TooltipHint content="New Thread" side="bottom">
      <Button aria-label="New Thread">+</Button>
    </TooltipHint>,
  )
  const trigger = screen.getByRole("button", { name: "New Thread" })

  await user.hover(trigger)
  await screen.findByRole("tooltip")

  return { user, trigger }
}

it("dismisses the hint when the pointer leaves into a window drag region", async () => {
  const { trigger } = await openHint()

  fireEvent.pointerOut(trigger, { relatedTarget: null, pointerType: "mouse" })
  fireEvent.pointerLeave(trigger, { relatedTarget: null, pointerType: "mouse" })

  await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull())
})

it("dismisses the hint when the pointer leaves into a window drag region from the hint itself", async () => {
  await openHint()
  const hint = screen.getByRole("tooltip")

  fireEvent.pointerOut(hint, { relatedTarget: null, pointerType: "mouse" })
  fireEvent.pointerLeave(hint, { relatedTarget: null, pointerType: "mouse" })

  await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull())
})

it("dismisses the hint on a press without waiting for pointer exit", async () => {
  const { user, trigger } = await openHint()
  await user.click(trigger)
  await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull())
})
