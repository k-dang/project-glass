// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, expect, it } from "vite-plus/test"
import { Button } from "./button"
import { TooltipHint } from "./tooltip"

afterEach(cleanup)

it("hides a hint when the pointer leaves the page from its trigger, as into a window drag region", async () => {
  const user = userEvent.setup()
  render(
    <TooltipHint content="New Thread" side="bottom">
      <Button aria-label="New Thread">+</Button>
    </TooltipHint>,
  )
  const trigger = screen.getByRole("button", { name: "New Thread" })

  await user.hover(trigger)
  await screen.findByRole("tooltip")

  fireEvent.pointerOut(trigger, { relatedTarget: null, pointerType: "mouse" })
  fireEvent.pointerLeave(trigger, { relatedTarget: null, pointerType: "mouse" })

  await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull())
})
