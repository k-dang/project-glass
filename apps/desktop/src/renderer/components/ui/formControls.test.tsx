// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, expect, it, vi } from "vite-plus/test"
import { Checkbox } from "./checkbox"
import { RadioGroup, RadioGroupItem } from "./radio-group"
import { Switch } from "./switch"

afterEach(cleanup)

it("toggles a switch once on Enter unless its caller prevents it", async () => {
  const user = userEvent.setup()
  const change = vi.fn<(checked: boolean) => void>()
  const { rerender } = render(<Switch aria-label="Show memory" onCheckedChange={change} />)
  const control = screen.getByRole("switch", { name: "Show memory" })
  control.focus()
  await user.keyboard("{Enter}")
  expect(control.getAttribute("aria-checked")).toBe("true")
  expect(change).toHaveBeenCalledTimes(1)

  rerender(
    <Switch
      aria-label="Show memory"
      onCheckedChange={change}
      onKeyDown={(event) => event.preventDefault()}
    />,
  )
  await user.keyboard("{Enter}")
  expect(change).toHaveBeenCalledTimes(1)
})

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
