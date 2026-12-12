// @vitest-environment happy-dom
import { RegistryContext } from "@effect/atom-react"
import { render, screen } from "@testing-library/react"
import { createAgent } from "@ui-sdk/react/agent"
import { expect, it } from "vite-plus/test"
import { ConnectionMenu } from "./ConnectionMenu"
import { ShortcutsDialog } from "./ShortcutsDialog"
import { testRegistry } from "../../test/testBackend"

it("lets an agent find the connection menu and open Keyboard shortcuts from it by name", async () => {
  render(
    <RegistryContext.Provider value={testRegistry()}>
      <ConnectionMenu />
      <ShortcutsDialog />
    </RegistryContext.Provider>,
  )
  const trigger = await screen.findByRole("button", { name: /^@.* · via / })
  const label = trigger.getAttribute("aria-label")!
  const agent = createAgent()

  expect(agent.snapshot().find((component) => component.label === label)).toMatchObject({
    component: "menu",
    open: false,
  })

  const result = await agent.act({
    steps: [{ ref: label, action: "press", args: ["Keyboard shortcuts"] }],
  })

  expect(result.error).toBeUndefined()
  expect(await screen.findByRole("dialog", { name: "Keyboard shortcuts" })).toBeTruthy()
  expect(screen.queryByRole("menu")).toBeNull()
})
