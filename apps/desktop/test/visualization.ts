import { SHOW_VISUALIZATION_TOOL, ToolCallPart } from "@glass/contracts"

export const shownVisualization = ToolCallPart.make({
  toolCallId: "show-1",
  name: SHOW_VISUALIZATION_TOOL,
  inputSummary: "Latency by week",
  input: JSON.stringify({ title: "Latency by week", html: "<!doctype html>" }),
  output: JSON.stringify({
    visualization: { id: "visualization-1", title: "Latency by week" },
    message: "Shown",
  }),
  status: "done",
  parentToolCallId: null,
})
