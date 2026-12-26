// @vitest-environment happy-dom
import { SUBAGENT_TOOL, TextPart, ThinkingPart, ToolCallPart } from "@glass/contracts"
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vite-plus/test"
import { ThreadMarkdown, TurnParts } from "./TurnParts"

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const call = (toolCallId: string, changes: Partial<typeof ToolCallPart.Type> = {}) =>
  ToolCallPart.make({
    toolCallId,
    name: "bash",
    inputSummary: "pnpm test",
    input: "pnpm test",
    output: "ok",
    status: "done",
    parentToolCallId: null,
    ...changes,
  })

it("re-renders only what changed as a running Turn grows", () => {
  let statusReads = 0

  const finished = (toolCallId: string, name: string) =>
    Object.defineProperty(call(toolCallId, { name }), "status", {
      get: () => {
        statusReads += 1

        return "done" as const
      },
    })

  const before = [
    finished("grouped", "bash"),
    ThinkingPart.make({ text: "Next file." }),
    TextPart.make({ text: "Step 2" }),
    finished("subagent", SUBAGENT_TOOL),
    call("nested", { parentToolCallId: "subagent" }),
    TextPart.make({ text: "Step 3" }),
    call("latest"),
    ThinkingPart.make({ text: "Then the tests." }),
  ]

  const { rerender } = render(<TurnParts streaming parts={before} />)
  const readsWhenFirstShown = statusReads

  rerender(<TurnParts streaming parts={[...before, call("new")]} />)

  expect(screen.getByRole("button", { name: "1 tool call, 1 thought" })).toBeTruthy()
  expect(screen.getByRole("button", { name: "2 tool calls, 1 thought" })).toBeTruthy()
  expect(readsWhenFirstShown).toBeGreaterThan(0)
  expect(statusReads).toBe(readsWhenFirstShown)
})

it("keeps an open subagent's nested calls up to date in a group", () => {
  const subagents = [call("one", { name: SUBAGENT_TOOL }), call("two", { name: SUBAGENT_TOOL })]
  const nested = { name: "read", parentToolCallId: "one" }

  const { rerender } = render(
    <TurnParts
      streaming
      parts={[...subagents, call("nested", { ...nested, status: "running" })]}
    />,
  )

  fireEvent.click(screen.getByRole("button", { name: /^2 subagents/ }))
  fireEvent.click(screen.getAllByRole("button", { name: new RegExp(SUBAGENT_TOOL) })[0]!)
  expect(screen.getByRole("button", { name: /^Running: read/ })).toBeTruthy()

  rerender(<TurnParts streaming parts={[...subagents, call("nested", nested)]} />)

  expect(screen.getByRole("button", { name: /^Done: read/ })).toBeTruthy()
})

it("parses a finished Turn's markdown once that text is on screen", async () => {
  const reveal = new Map<Element, () => void>()
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private readonly notify: (entries: Array<{ isIntersecting: boolean }>) => void) {}
      observe(element: Element) {
        reveal.set(element, () => this.notify([{ isIntersecting: true }]))
      }
      unobserve(element: Element) {
        reveal.delete(element)
      }
      disconnect() {}
    },
  )

  render(<TurnParts parts={[TextPart.make({ text: "- one\n- two" })]} />)

  expect(screen.getByText(/one/)).toBeTruthy()
  expect(screen.queryByRole("list")).toBeNull()

  reveal.values().next().value?.()

  expect(await screen.findByRole("list")).toBeTruthy()
})

it("keeps a reply formatted after it is no longer the latest Turn", () => {
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )

  const parts = [TextPart.make({ text: "- one\n- two" })]
  const { rerender } = render(<TurnParts eagerMarkdown parts={parts} />)

  expect(screen.getByRole("list")).toBeTruthy()

  rerender(<TurnParts parts={parts} />)

  expect(screen.getByRole("list")).toBeTruthy()
})

it("parses markdown that is not deferred", () => {
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )

  render(<ThreadMarkdown text={"- one\n- two"} />)

  expect(screen.getByRole("list")).toBeTruthy()
})
