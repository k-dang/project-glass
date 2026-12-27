// @vitest-environment happy-dom
import { TextPart, type Turn, TurnDone } from "@glass/contracts"
import { act, cleanup, render, screen } from "@testing-library/react"
import { DateTime } from "effect"
import { afterEach, expect, it, vi } from "vite-plus/test"
import { threadAtoms, ThreadAtomsContext } from "./thread"
import { Transcript } from "./Transcript"

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const at = DateTime.makeUnsafe(0)

const turn = (id: string, text: string): Turn => ({
  id,
  message: "Go on",
  images: [],
  context: null,
  feedback: [],
  sentAt: at,
  ended: { at, ending: TurnDone.make({}) },
  parts: [TextPart.make({ text })],
})

const showEarlier = () => screen.queryByRole("button", { name: "Show earlier Turns" })

it("opens a long transcript at its last rows, then shows the rest while its agent keeps streaming", () => {
  vi.useFakeTimers({
    toFake: ["requestAnimationFrame", "cancelAnimationFrame", "setTimeout", "clearTimeout"],
  })

  const earlier = Array.from({ length: 11 }, (_, index) => turn(`turn-${index}`, "Done."))

  const transcript = (reply: string) => (
    <ThreadAtomsContext value={threadAtoms("agent-1")}>
      <Transcript
        turns={[...earlier, { ...turn("turn-11", reply), ended: null }]}
        earlierTurns={5}
        onShowEarlier={() => {}}
        status={null}
      />
    </ThreadAtomsContext>
  )

  const { container, rerender } = render(transcript("Working"))
  const rows = () => container.querySelectorAll("[data-message-id]").length

  expect(rows()).toBe(3)
  expect(showEarlier()).toBeNull()

  for (let update = 0; update < 10; update++) {
    rerender(transcript(`Working ${update}`))
    act(() => void vi.advanceTimersByTime(5))
  }

  expect(rows()).toBe(12)
  expect(showEarlier()).not.toBeNull()
})
