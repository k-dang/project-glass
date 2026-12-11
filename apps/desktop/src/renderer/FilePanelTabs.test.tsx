// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react"
import { createAgent } from "@ui-sdk/react/agent"
import { FolderTree, MessageSquare } from "lucide-react"
import { useState } from "react"
import { afterEach, expect, it } from "vite-plus/test"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import { FilePanelTabTrigger, FilePanelTabsList } from "./FilePanelTabs"

afterEach(cleanup)

function FilePanel() {
  const [tab, setTab] = useState("files")

  return (
    <Tabs value={tab} onValueChange={setTab}>
      <FilePanelTabsList>
        <FilePanelTabTrigger value="files" icon={FolderTree}>
          Files
        </FilePanelTabTrigger>
        <FilePanelTabTrigger value="feedback" icon={MessageSquare}>
          Feedback
        </FilePanelTabTrigger>
      </FilePanelTabsList>
      <TabsContent value="files">Changed files</TabsContent>
      <TabsContent value="feedback">Review feedback</TabsContent>
    </Tabs>
  )
}

it("lets an agent read the file panel tabs and switch to one by its label", async () => {
  render(<FilePanel />)
  const agent = createAgent()

  expect(agent.snapshot().find((entry) => entry.label === "File panel")).toMatchObject({
    component: "tabs",
    value: "files",
    items: [
      { value: "files", label: "Files" },
      { value: "feedback", label: "Feedback" },
    ],
  })

  const result = await agent.act({
    steps: [{ ref: "File panel", action: "setValue", args: ["Feedback"] }],
  })

  expect(result.error).toBeUndefined()
  await waitFor(() => expect(screen.getByRole("tabpanel").textContent).toBe("Review feedback"))
})
