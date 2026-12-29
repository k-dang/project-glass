// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { createAgent } from "@ui-sdk/react/agent"
import { useState } from "react"
import { afterEach, expect, it, vi } from "vite-plus/test"
import { ChipSelect } from "./chips"

afterEach(cleanup)

const agent = createAgent()

function WhereItRuns() {
  const [value, setValue] = useState<"local" | "sandbox">("local")

  return (
    <ChipSelect
      label="Where the Thread runs"
      value={value}
      items={[
        { value: "local", label: "This computer" },
        { value: "sandbox", label: "Fake Sandboxes" },
      ]}
      onValueChange={setValue}
    />
  )
}

it("lets an agent read a ChipSelect and pick an option by its label", async () => {
  render(<WhereItRuns />)

  const entry = agent.snapshot().find((component) => component.label === "Where the Thread runs")
  expect(entry).toMatchObject({
    component: "select",
    value: "local",
    items: [
      { value: "local", label: "This computer" },
      { value: "sandbox", label: "Fake Sandboxes" },
    ],
  })

  const result = await agent.act({
    steps: [{ ref: "Where the Thread runs", action: "setValue", args: ["Fake Sandboxes"] }],
  })

  expect(result.error).toBeUndefined()
  await waitFor(() =>
    expect(screen.getByRole("combobox", { name: "Where the Thread runs" }).textContent).toBe(
      "Fake Sandboxes",
    ),
  )
})

it("offers the only action directly when there are no items", async () => {
  const user = userEvent.setup()
  const onSelect = vi.fn<() => void>()
  render(
    <ChipSelect
      label="Repository"
      value={null}
      items={[]}
      placeholder="No repository"
      onValueChange={() => {}}
      action={{ label: "Choose folder…", icon: null, onSelect, disabled: false }}
    />,
  )

  const choose = screen.getByRole("button", { name: "Choose folder…" })
  expect(agent.snapshot()).toContainEqual(
    expect.objectContaining({ component: "button", label: "Choose folder…" }),
  )
  choose.focus()
  await user.keyboard("{Enter}")

  await waitFor(() => expect(onSelect).toHaveBeenCalledOnce())
})

it("doesn't start the action when typing on the closed chip", async () => {
  const user = userEvent.setup()
  const onSelect = vi.fn<() => void>()
  render(
    <ChipSelect
      label="Repository"
      value={null}
      items={[{ value: "acme/app", label: "acme/app" }]}
      onValueChange={() => {}}
      action={{ label: "Choose folder…", icon: null, onSelect, disabled: false }}
    />,
  )

  screen.getByRole("combobox", { name: "Repository" }).focus()
  await user.keyboard("c")

  expect(onSelect).not.toHaveBeenCalled()
})
