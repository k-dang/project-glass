// @vitest-environment happy-dom
import { type Turn, TextPart, ToolCallPart, TurnDone, TurnFailed } from "@glass/contracts"
import { cleanup, render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { createAgent } from "@ui-sdk/react/agent"
import { DateTime } from "effect"
import { Atom } from "effect/reactivity"
import { afterEach, expect, it, vi } from "vite-plus/test"
import { threadAtoms, ThreadAtomsContext } from "./thread"
import { BackgroundToolCalls } from "./toolCalls"
import { Transcript } from "./Transcript"

afterEach(cleanup)

const sentAt = DateTime.makeUnsafe(0)

const turn = (id: string, fields: Partial<Turn>): Turn => ({
  id,
  message: "",
  images: [],
  context: null,
  feedback: [],
  sentAt,
  ended: { at: DateTime.makeUnsafe(12_000), ending: TurnDone.make({}) },
  parts: [TextPart.make({ text: "On it." })],
  ...fields,
})

const turns = [
  turn("turn-1", { message: "Rename the greeting\nand keep the tests green" }),
  turn("turn-2", {
    message: "Then bump the version",
    parts: [TextPart.make({ text: "- See [the change](docs/change.md).\n- **Done.**" })],
    ended: { at: DateTime.makeUnsafe(75_000), ending: TurnFailed.make({ reason: "No network" }) },
  }),
  turn("turn-3", { message: "Try again", ended: null, parts: [] }),
]

const backgroundCallsAtom = Atom.make<ReadonlySet<string>>(new Set(["bash-1"]))

const renderTranscript = (props: Partial<Parameters<typeof Transcript>[0]> = {}) => {
  const onShowEarlier = vi.fn<(before: string) => void>()

  const transcript = (more: Partial<Parameters<typeof Transcript>[0]>) => (
    <ThreadAtomsContext value={threadAtoms("agent-1")}>
      <BackgroundToolCalls value={backgroundCallsAtom}>
        <Transcript
          turns={turns}
          earlierTurns={0}
          onShowEarlier={onShowEarlier}
          status="Reading files"
          {...props}
          {...more}
        />
      </BackgroundToolCalls>
    </ThreadAtomsContext>
  )

  const { rerender } = render(transcript({}))

  const viewport = document.querySelector<HTMLElement>("[data-slot=message-scroller-viewport]")!
  const scrollTo = vi.spyOn(viewport, "scrollTo")

  return {
    onShowEarlier,
    scrollTo,
    rerender: (more: Partial<Parameters<typeof Transcript>[0]>) => rerender(transcript(more)),
  }
}

const placeTurn = (id: string, top: number) =>
  vi
    .spyOn(
      document.querySelector<HTMLElement>(`[data-message-id="${id}"]`)!,
      "getBoundingClientRect",
    )
    .mockReturnValue(DOMRect.fromRect({ y: top, height: 80 }))

it("marks each Turn on a rail by its first line", () => {
  renderTranscript()

  expect(
    within(screen.getByRole("toolbar", { name: "Turns" }))
      .getAllByRole("button")
      .map((tick) => tick.getAttribute("aria-label")),
  ).toEqual(["Turn 1: Rename the greeting", "Turn 2: Then bump the version", "Turn 3: Try again"])
})

it("previews a Turn's first line, final reply and ending on hover", async () => {
  renderTranscript()

  await userEvent.hover(screen.getByRole("button", { name: "Turn 2: Then bump the version" }))

  expect((await screen.findByRole("tooltip")).textContent).toBe(
    "Then bump the versionSee the change. Done.Failed after 1m 15s: No network",
  )
})

it("keeps a previewed Turn's count of background tasks current", async () => {
  const call = ToolCallPart.make({
    toolCallId: "bash-1",
    name: "Bash",
    inputSummary: "pnpm dev",
    input: "pnpm dev",
    output: "",
    status: "done",
    parentToolCallId: null,
  })

  const { rerender } = renderTranscript({
    turns: [...turns.slice(0, 2), turn("turn-3", { message: "Serve it", parts: [call] })],
    backgroundTaskCount: 2,
  })

  await userEvent.hover(screen.getByRole("button", { name: "Turn 3: Serve it" }))
  const preview = await screen.findByRole("tooltip")
  expect(preview.textContent).toContain("Replied in 12s · 2 tasks in the background")

  rerender({ backgroundTaskCount: 1 })
  expect(preview.textContent).toContain("Replied in 12s · 1 task in the background")
})

it("keeps previewing the same Turn when earlier Turns load above it", async () => {
  const { rerender } = renderTranscript({ earlierTurns: 1 })

  await userEvent.hover(screen.getByRole("button", { name: "Turn 2: Then bump the version" }))
  rerender({ turns: [turn("turn-0", { message: "Start here" }), ...turns], earlierTurns: 0 })

  expect((await screen.findByRole("tooltip")).textContent).toContain("Then bump the version")
})

it("leaves the rail out of a Thread with one Turn", () => {
  renderTranscript({ turns: turns.slice(0, 1) })

  expect(screen.queryByRole("toolbar", { name: "Turns" })).toBeNull()
})

it("loads earlier Turns from the top of the rail", async () => {
  const { onShowEarlier } = renderTranscript({ turns: turns.slice(0, 1), earlierTurns: 40 })

  await userEvent.click(screen.getByRole("button", { name: "Show 40 earlier Turns" }))

  expect(onShowEarlier).toHaveBeenCalledWith("turn-1")
})

it("lets an agent find each Turn on the rail by name and jump to one", async () => {
  const { scrollTo } = renderTranscript()
  placeTurn("turn-2", 500)
  const agent = createAgent()
  const components = agent.snapshot().filter((entry) => !entry.offPage)

  for (const entry of components) {
    expect(entry.label, `${entry.component} ${entry.ref} has no name`).toBeTruthy()
  }

  expect(components.map((entry) => entry.label)).toContain("Turns")

  const result = await agent.act({
    steps: [{ ref: "Turns", action: "press", args: ["Turn 2: Then bump the version"] }],
  })

  expect(result.error).toBeUndefined()
  expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 484 }))
})
