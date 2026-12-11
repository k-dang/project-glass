// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, expect, it, vi } from "vite-plus/test"
import { Checkbox } from "./checkbox"
import { RadioGroup, RadioGroupItem } from "./radio-group"

afterEach(cleanup)

it("doesn't submit its form on Enter from a radio or a checkbox", async () => {
  const submit = vi.fn<(event: React.FormEvent) => void>((event) => event.preventDefault())
  render(
    <form onSubmit={submit}>
      <RadioGroup aria-label="Decision" defaultValue="comment">
        <RadioGroupItem value="comment" aria-label="Comment" />
      </RadioGroup>
      <Checkbox aria-label="Resolve" />
    </form>,
  )

  await userEvent.type(screen.getByRole("radio", { name: "Comment" }), "{Enter}")
  await userEvent.type(screen.getByRole("checkbox", { name: "Resolve" }), "{Enter}")

  expect(submit).not.toHaveBeenCalled()
})
