// @vitest-environment happy-dom
import { RegistryContext } from "@effect/atom-react"
import { render, screen } from "@testing-library/react"
import { createAgent } from "@ui-sdk/react/agent"
import { expect, it } from "vite-plus/test"
import { SidePanel, SidePanelLayout, SidePanelMain, threadPaneWidthAtom } from "./SidePanel"
import { testRegistry } from "../../test/testBackend"

it("lets an agent read the pane divider and resize the pane", async () => {
  render(
    <RegistryContext.Provider value={testRegistry()}>
      <SidePanelLayout label="Pane layout">
        <SidePanelMain>
          <p>Chat</p>
        </SidePanelMain>
        <SidePanel
          name="Pane picker"
          heading="Open a pane"
          width={threadPaneWidthAtom}
          onClose={() => {}}
        >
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
    screen.getByRole("separator", { name: "Resize the Pane picker" }).getAttribute("aria-valuenow"),
  ).toBe("70")
})
