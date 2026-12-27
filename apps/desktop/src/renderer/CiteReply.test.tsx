// @vitest-environment happy-dom
import { type FeedbackNote, TextPart, Thread, TurnDone } from "@glass/contracts"
import { fireEvent, screen, waitFor, within } from "@testing-library/react"
import { DateTime, Effect } from "effect"
import { beforeEach, expect, it, vi } from "vite-plus/test"
import { thread, threadFields, turnEvents } from "../../test/thread"
import { recording, seedThreads, seedTranscript } from "../../test/testBackend"
import { mount } from "../../test/threadApp"

const sentAt = DateTime.makeUnsafe("2026-10-26T12:00:00Z")

beforeEach(() => {
  const shown = vi
    .spyOn(Range.prototype, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(0, -1, 10, 2))

  return () => shown.mockRestore()
})

const selectTextOf = (element: Element) => {
  document.getSelection()?.selectAllChildren(element)
  fireEvent(document, new Event("selectionchange"))
}

const replied = (text: string, id = "turn-1") =>
  turnEvents({
    id,
    message: "Build it",
    images: [],
    context: null,
    feedback: [],
    sentAt,
    parts: [TextPart.make({ text })],
    ended: { at: sentAt, ending: TurnDone.make({}) },
  })

const openThread = async () => {
  const saved: Array<{ note: FeedbackNote }> = []
  const sent: Array<{ message: string; feedback: ReadonlyArray<string> }> = []

  const { user } = mount({
    seed: seedTranscript(thread.id, replied("Retries wait 2 s.")),
    handlers: {
      SaveFeedbackNote: recording(saved),
      SendMessage: ({ message, feedback }) =>
        Effect.sync(() => void sent.push({ message, feedback })),
    },
  })

  return { user, saved, sent, reply: await screen.findByText("Retries wait 2 s.") }
}

it("cites a reply's selected text by keyboard without a comment, and sends it with the next message", async () => {
  const { user, saved, sent, reply } = await openThread()

  selectTextOf(reply)
  const cite = await screen.findByRole("button", { name: "Cite" })
  await user.keyboard("{Tab}")
  expect(document.activeElement).toBe(cite)
  await user.keyboard("{Enter}")

  await screen.findByRole("textbox", { name: "Comment on the cited text" })
  await user.keyboard("{Control>}{Enter}{/Control}")

  const attached = await screen.findByRole("region", { name: "Feedback attached to this message" })
  expect(within(attached).getByText("Retries wait 2 s.")).toBeTruthy()
  expect(saved.map(({ note }) => note)).toMatchObject([{ excerpt: "Retries wait 2 s.", text: "" }])

  const box = screen.getByRole("textbox", { name: "Message" })
  await waitFor(() => expect(document.activeElement).toBe(box))
  await user.keyboard("{Enter}")
  await waitFor(() => expect(sent).toEqual([{ message: "", feedback: [saved[0]!.note.id] }]))
})

it("still hides the toolbar when the text scrolls out of view after it was copied", async () => {
  const { user, reply } = await openThread()

  selectTextOf(reply)
  await screen.findByRole("button", { name: "Cite" })
  await user.keyboard("{Control>}c{/Control}")
  expect(screen.getByRole("button", { name: "Cite" })).toBeTruthy()

  vi.spyOn(Range.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, -500, 10, 2))
  fireEvent.scroll(document)
  await waitFor(() => expect(screen.queryByRole("button", { name: "Cite" })).toBeNull())
})

it("keeps a comment being written when the user presses outside, and drops it on Escape", async () => {
  const { user, saved, reply } = await openThread()

  selectTextOf(reply)
  await user.click(await screen.findByRole("button", { name: "Cite" }))
  await user.type(screen.getByRole("textbox", { name: "Comment on the cited text" }), "Why 2 s?")
  await user.click(document.body)

  const comment = screen.getByRole("textbox", { name: "Comment on the cited text" })
  expect(comment).toHaveProperty("value", "Why 2 s?")

  await user.type(comment, "{Escape}")
  await waitFor(() =>
    expect(screen.queryByRole("textbox", { name: "Comment on the cited text" })).toBeNull(),
  )
  expect(saved).toEqual([])
})

it("cites a side chat's reply only in that side chat, and its Thread's reply only in the Thread", async () => {
  const sideChat = new Thread({
    ...threadFields,
    id: "side-1",
    name: "Why wait?",
    branch: null,
    sideChat: { of: thread.id, used: true },
  })

  const saved: Array<{ threadId: string; note: FeedbackNote }> = []
  const sent: Array<{ threadId: string; feedback: ReadonlyArray<string> }> = []

  const { user } = mount(
    {
      seed: Effect.all([
        seedThreads([sideChat]),
        seedTranscript(thread.id, replied("Retries wait 2 s.")),
        seedTranscript(sideChat.id, replied("Servers need a pause.", "side-turn")),
      ]),
      handlers: {
        SaveFeedbackNote: recording(saved),
        SendMessage: ({ threadId, feedback }) =>
          Effect.sync(() => void sent.push({ threadId, feedback })),
      },
    },
    `/threads/${sideChat.id}`,
  )

  const sideReply = await screen.findByText("Servers need a pause.")
  const threadReply = await screen.findByText("Retries wait 2 s.")
  const pane = screen.getByRole("tabpanel", { name: sideChat.name })
  const attached = { name: "Feedback attached to this message" }

  selectTextOf(sideReply)
  const cite = await screen.findByRole("button", { name: "Cite" })
  await user.keyboard("{Tab}")
  expect(document.activeElement).toBe(cite)
  await user.keyboard("{Enter}")
  await screen.findByRole("textbox", { name: "Comment on the cited text" })
  await user.keyboard("{Control>}{Enter}{/Control}")

  const inSideChat = await within(pane).findByRole("region", attached)
  expect(within(inSideChat).getByText("Servers need a pause.")).toBeTruthy()
  expect(screen.getAllByRole("region", attached)).toHaveLength(1)

  selectTextOf(threadReply)
  await screen.findByRole("button", { name: "Cite" })
  await user.keyboard("{Control>}{Shift>}c{/Shift}{/Control}")
  await screen.findByRole("textbox", { name: "Comment on the cited text" })
  await user.keyboard("{Control>}{Enter}{/Control}")
  await waitFor(() => expect(screen.getAllByRole("region", attached)).toHaveLength(2))

  expect(saved).toMatchObject([
    { threadId: sideChat.id, note: { excerpt: "Servers need a pause." } },
    { threadId: thread.id, note: { excerpt: "Retries wait 2 s." } },
  ])

  await user.click(within(pane).getByRole("textbox", { name: "Message the side chat" }))
  await user.keyboard("{Enter}")
  await waitFor(() =>
    expect(sent).toEqual([{ threadId: sideChat.id, feedback: [saved[0]!.note.id] }]),
  )
})
