// @vitest-environment happy-dom
import { VisualizationSized } from "@glass/contracts"
import { act, cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vite-plus/test"
import { shownVisualization } from "../../test/visualization"
import { TurnParts } from "./TurnParts"

afterEach(cleanup)

it("shows a Visualization inline in a sandboxed frame that fits the page's height", () => {
  render(<TurnParts parts={[shownVisualization]} />)

  const frame = screen.getByTitle<HTMLIFrameElement>("Latency by week")
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts")
  expect(frame.getAttribute("src")).toMatch(
    /^glass-visualization:\/\/visualization-1\/#glass-theme=/,
  )

  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: VisualizationSized.make({ height: 432.4 }),
        source: frame.contentWindow,
      }),
    )
  })

  expect(frame.style.height).toBe("433px")
})
