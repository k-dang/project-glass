// @vitest-environment happy-dom
import { RegistryContext } from "@effect/atom-react"
import { TextPart, type Turn, TurnDone } from "@glass/contracts"
import { cleanup, render, waitFor } from "@testing-library/react"
import { DateTime } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { afterEach, expect, it, vi } from "vite-plus/test"
import { Sought, soughtAtom } from "./sought"
import { threadAtoms, ThreadAtomsContext } from "./thread"
import { Transcript } from "./Transcript"

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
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

it("loads a quote's Turn again when the live transcript drops it just after the reveal, and tries once more on another click", async () => {
  const highlights = new Map<string, unknown>()
  vi.stubGlobal("IntersectionObserver", undefined)
  vi.stubGlobal("Highlight", Array)
  vi.stubGlobal("CSS", { highlights, escape: (text: string) => text })

  const registry = AtomRegistry.make()
  const onShowEarlier = vi.fn<(before: string) => void>()

  const transcript = (turns: ReadonlyArray<Turn>, earlierTurns: number) => (
    <RegistryContext value={registry}>
      <ThreadAtomsContext value={threadAtoms("agent-1")}>
        <Transcript
          turns={turns}
          earlierTurns={earlierTurns}
          onShowEarlier={onShowEarlier}
          status={null}
        />
      </ThreadAtomsContext>
    </RegistryContext>
  )

  const quote = {
    threadId: "agent-1",
    rowTurnId: "turn-1",
    before: "",
    text: "2 s",
    after: "",
    comment: "",
  }

  registry.set(soughtAtom("agent-1"), Sought.Quote({ quote }))

  const [first, second] = [turn("turn-1", "Retries wait 2 s."), turn("turn-2", "Done.")]
  const { rerender } = render(transcript([first, second], 0))
  await waitFor(() => expect(highlights.size).toBe(1))
  expect(onShowEarlier).not.toHaveBeenCalled()

  rerender(transcript([second], 1))
  await waitFor(() => expect(onShowEarlier).toHaveBeenCalledWith("turn-2"))

  registry.set(soughtAtom("agent-1"), Sought.Quote({ quote }))
  await waitFor(() => expect(onShowEarlier).toHaveBeenCalledTimes(2))
})
