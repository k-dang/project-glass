// @vitest-environment happy-dom
import { RegistryContext } from "@effect/atom-react"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { createAgent } from "@ui-sdk/react/agent"
import { expect, it, onTestFinished, vi } from "vite-plus/test"
import { KeptView } from "./inBackground"
import { SidePanel, SidePanelLayout, SidePanelMain, threadPaneWidthAtom } from "./SidePanel"
import { testRegistry } from "../../test/testBackend"

it("lets an agent read the pane divider and resize the pane", async () => {
  render(
    <RegistryContext.Provider value={testRegistry()}>
      <SidePanelLayout label="Pane layout">
        <SidePanelMain>
          <p>Chat</p>
        </SidePanelMain>
        <SidePanel name="Side panel" width={threadPaneWidthAtom}>
          <p>Choices</p>
        </SidePanel>
      </SidePanelLayout>
    </RegistryContext.Provider>,
  )
  const agent = createAgent()

  expect(agent.snapshot().find((entry) => entry.label === "Pane layout")).toMatchObject({
    component: "resizable",
    actions: expect.arrayContaining(["setLayout"]),
  })

  const result = await agent.act({
    steps: [{ ref: "Pane layout", action: "setLayout", args: ["70,30"] }],
  })

  expect(result.error).toBeUndefined()
  expect(
    screen.getByRole("separator", { name: "Resize the Side panel" }).getAttribute("aria-valuenow"),
  ).toBe("70")
})

const dragsOnPress = async (name: string) => {
  const divider = await screen.findByRole("separator", { name: `Resize the ${name} panel` })
  await waitFor(() => expect(divider.getAttribute("aria-valuenow")).not.toBeNull())

  const press = { button: 0, isPrimary: true, pointerType: "mouse", clientX: 500, clientY: 300 }
  fireEvent.pointerDown(divider, { ...press, buttons: 1 })

  const dragging = divider.hasAttribute("data-dragging")
  fireEvent.pointerUp(divider, press)

  return dragging
}

it("drags the shown pane's divider, not a kept view's in the same place", async () => {
  const laidOut = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      return this.role === "separator" ? new DOMRect(500, 0, 1, 600) : new DOMRect(0, 0, 500, 600)
    })

  onTestFinished(() => laidOut.mockRestore())

  const registry = testRegistry()

  const views = (shown: string) => (
    <RegistryContext.Provider value={registry}>
      {["First", "Second"].map((name) => (
        <KeptView key={name} shown={name === shown}>
          <SidePanelLayout label={name}>
            <SidePanelMain>
              <p>Chat</p>
            </SidePanelMain>
            <SidePanel name={`${name} panel`} width={threadPaneWidthAtom}>
              <p>Choices</p>
            </SidePanel>
          </SidePanelLayout>
        </KeptView>
      ))}
    </RegistryContext.Provider>
  )

  const { rerender } = render(views("First"))

  expect(await dragsOnPress("First")).toBe(true)
  act(() => rerender(views("Second")))
  expect(await dragsOnPress("Second")).toBe(true)
  act(() => rerender(views("First")))
  expect(await dragsOnPress("First")).toBe(true)
})
