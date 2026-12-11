// @vitest-environment happy-dom
import { cleanup, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vite-plus/test"
import { OutsideAgentsSettings } from "./OutsideAgentsSettings"
import { signIn } from "../../../server/test/outsideAgent"
import { renderWithBackend } from "../../test/app"

afterEach(cleanup)

it("lists an agent that connects while Settings is open, and disconnects it", async () => {
  const { user, call } = renderWithBackend(<OutsideAgentsSettings />)

  expect(await screen.findByText("No outside agents are connected.")).toBeTruthy()

  await call((client) => signIn(client, "Claude Code"))

  expect(await screen.findByText("Claude Code")).toBeTruthy()
  expect(screen.getByText(/^Connected until \d{4}-\d{2}-\d{2}$/)).toBeTruthy()

  await user.click(screen.getByRole("button", { name: "Disconnect Claude Code" }))

  expect(await screen.findByText("No outside agents are connected.")).toBeTruthy()
})
