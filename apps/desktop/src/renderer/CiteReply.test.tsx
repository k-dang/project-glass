// @vitest-environment happy-dom
import { mentionLink, mentionsIn, TextPart, Thread, TurnDone } from "@glass/contracts"
import { fireEvent, screen, waitFor, within } from "@testing-library/react"
import { DateTime, Effect } from "effect"
import { beforeEach, expect, it, vi } from "vite-plus/test"
import { thread, threadFields, turnEvents } from "../../test/thread"
import { seedThreads, seedTranscript } from "../../test/testBackend"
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

const turn = (message: string, text: string, id = "turn-1") =>
  turnEvents({
    id,
    message,
    context: null,
    sentAt,
    parts: [TextPart.make({ text })],
    ended: { at: sentAt, ending: TurnDone.make({}) },
  })

const openThread = async () => {
  const sent: Array<string> = []

  const { user } = mount({
    seed: seedTranscript(thread.id, turn("Build it", "Retries wait 2 s.")),
    handlers: {
      SendMessage: ({ message }) => Effect.sync(() => void sent.push(message)),
    },
  })

  return {
    user,
    sent,
    reply: await screen.findByText("Retries wait 2 s."),
    box: screen.getByRole("textbox", { name: "Message" }),
  }
}

const cited = (comment: string) => ({
  kind: "quote" as const,
  threadId: thread.id,
  turnId: "turn-1",
  before: "",
  text: "Retries wait 2 s.",
  after: "",
  comment,
})

const COMMENT = { name: "Comment on the quote" }

it("puts a cited reply in the message by keyboard, and sends it with the text around it", async () => {
  const { user, sent, reply, box } = await openThread()

  await user.type(box, "Look at")
  selectTextOf(reply)
  const cite = await screen.findByRole("button", { name: "Cite" })
  await user.keyboard("{Tab}")
  expect(document.activeElement).toBe(cite)
  await user.keyboard("{Enter}")

  await user.type(
    await screen.findByRole("textbox", COMMENT),
    "Why{Shift>}{Enter}{/Shift}2 s?{Enter}",
  )

  await within(box).findByRole("link", { name: "Quote: Why 2 s?" })
  await waitFor(() => expect(document.activeElement).toBe(box))
  expect(sent).toEqual([])

  await user.keyboard("{Enter}")
  await waitFor(() => expect(sent).toHaveLength(1))
  expect(sent[0]).toMatch(/^Look at \[Quote\]/)
  expect(mentionsIn(sent[0]!)).toEqual([cited("Why\n2 s?")])
  expect(within(box).queryByRole("link")).toBeNull()
})

it("saves the quote and sends the message with Ctrl+Enter", async () => {
  const { user, sent, reply, box } = await openThread()

  selectTextOf(reply)
  await user.click(await screen.findByRole("button", { name: "Cite" }))
  await user.type(await screen.findByRole("textbox", COMMENT), "{Control>}{Enter}{/Control}")

  await waitFor(() => expect(sent).toHaveLength(1))
  expect(mentionsIn(sent[0]!)).toEqual([cited("")])
  expect(within(box).queryByRole("link")).toBeNull()
})

it("edits a quote's comment from its chip", async () => {
  const { user, sent, reply, box } = await openThread()

  selectTextOf(reply)
  await user.click(await screen.findByRole("button", { name: "Cite" }))
  await user.type(await screen.findByRole("textbox", COMMENT), "{Enter}")
  await user.click(await within(box).findByRole("button", { name: "Add a comment to this quote" }))
  await user.type(await screen.findByRole("textbox", COMMENT), "Too long{Enter}")

  await within(box).findByRole("link", { name: "Quote: Too long" })
  await waitFor(() => expect(document.activeElement).toBe(box))
  await user.keyboard("{Enter}")
  await waitFor(() => expect(sent).toHaveLength(1))
  expect(mentionsIn(sent[0]!)).toEqual([cited("Too long")])
})

it("says so when a quote's source is no longer in the Thread, and still shows the quote", async () => {
  const link = mentionLink({ ...cited(""), turnId: "gone" })

  const { user } = mount({
    seed: seedTranscript(thread.id, turn(`See ${link}`, "Got it.")),
  })

  const quote = await screen.findByRole("link", { name: "Quote: Retries wait 2 s." })
  await user.click(quote)
  await screen.findByText("The reply this quote came from is no longer in this Thread")
  expect(quote.isConnected).toBe(true)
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
  const { user, box, reply } = await openThread()

  selectTextOf(reply)
  await user.click(await screen.findByRole("button", { name: "Cite" }))
  await user.type(screen.getByRole("textbox", { name: "Comment on the quote" }), "Why 2 s?")
  await user.click(document.body)

  const comment = screen.getByRole("textbox", { name: "Comment on the quote" })
  expect(comment).toHaveProperty("value", "Why 2 s?")

  await user.type(comment, "{Escape}")
  await waitFor(() =>
    expect(screen.queryByRole("textbox", { name: "Comment on the quote" })).toBeNull(),
  )
  expect(within(box).queryByRole("link")).toBeNull()
})

const sideChat = (used: boolean) =>
  new Thread({
    ...threadFields,
    id: "side-1",
    name: "Why wait?",
    branch: null,
    sideChat: { of: thread.id, used },
  })

it("asks about selected text in the open unused side chat, after what is typed there", async () => {
  const sent: Array<{ threadId: string; message: string }> = []

  const { user } = mount(
    {
      seed: Effect.all([
        seedThreads([sideChat(false)]),
        seedTranscript(thread.id, turn("Build it", "Retries wait 2 s.")),
      ]),
      handlers: {
        OpenSideChat: () => Effect.die("The open side chat should be used as it is"),
        SendMessage: ({ threadId, message }) =>
          Effect.sync(() => void sent.push({ threadId, message })),
      },
    },
    "/threads/side-1",
  )

  const side = await screen.findByRole("textbox", { name: "Message the side chat" })
  await user.type(side, "Explain")
  selectTextOf(await screen.findByText("Retries wait 2 s."))
  await user.click(await screen.findByRole("button", { name: "Ask in side chat" }))

  await within(side).findByRole("link", { name: "Quote: Retries wait 2 s." })
  await waitFor(() => expect(document.activeElement).toBe(side))
  expect(within(screen.getByRole("textbox", { name: "Message" })).queryByRole("link")).toBeNull()
  expect(sent).toEqual([])

  await user.keyboard("why?{Enter}")
  await waitFor(() => expect(sent).toHaveLength(1))
  expect(sent[0]?.threadId).toBe("side-1")
  expect(sent[0]?.message).toMatch(/^Explain \[Quote\]\S+ why\?$/)
  expect(mentionsIn(sent[0]!.message)).toEqual([cited("")])
})

it("cites a side chat's reply only in that side chat, and offers no side chat of its own", async () => {
  const { user } = mount(
    {
      seed: Effect.all([
        seedThreads([sideChat(true)]),
        seedTranscript(thread.id, turn("Build it", "Retries wait 2 s.")),
        seedTranscript("side-1", turn("Why?", "Servers need a pause.", "side-turn")),
      ]),
    },
    "/threads/side-1",
  )

  const box = await screen.findByRole("textbox", { name: "Message" })
  const side = await screen.findByRole("textbox", { name: "Message the side chat" })

  const reply = await screen.findByText("Servers need a pause.")
  await waitFor(() => expect(document.activeElement).toBe(side))
  await user.click(reply)
  selectTextOf(reply)
  const cite = await screen.findByRole("button", { name: "Cite" })
  expect(screen.queryByRole("button", { name: "Ask in side chat" })).toBeNull()
  await user.keyboard("{Tab}")
  expect(document.activeElement).toBe(cite)
  await user.keyboard("{Enter}")
  await user.type(await screen.findByRole("textbox", COMMENT), "{Enter}")
  await within(side).findByRole("link", { name: "Quote: Servers need a pause." })

  selectTextOf(await screen.findByText("Retries wait 2 s."))
  await screen.findByRole("button", { name: "Ask in side chat" })
  await user.keyboard("{Control>}{Shift>}c{/Shift}{/Control}")
  await user.type(await screen.findByRole("textbox", COMMENT), "{Enter}")
  await within(box).findByRole("link", { name: "Quote: Retries wait 2 s." })
  expect(within(side).getAllByRole("link")).toHaveLength(1)
})

it("opens a side chat beside its Thread each time a quote of its reply is clicked", async () => {
  const link = mentionLink({
    ...cited(""),
    threadId: "side-1",
    turnId: "side-turn",
    text: "Servers need a pause.",
  })

  const { user } = mount({
    seed: Effect.all([
      seedThreads([sideChat(true)]),
      seedTranscript(thread.id, turn(`See ${link}`, "Retries wait 2 s.")),
      seedTranscript("side-1", []),
    ]),
    handlers: { CloseSideChat: () => Effect.void },
  })

  const quote = await screen.findByRole("link", { name: "Quote: Servers need a pause." })

  await user.click(quote)
  await screen.findByRole("textbox", { name: "Message the side chat" })
  expect(quote.isConnected).toBe(true)

  await user.click(screen.getByRole("button", { name: "Close Why wait?" }))
  await waitFor(() =>
    expect(screen.queryByRole("textbox", { name: "Message the side chat" })).toBeNull(),
  )

  await user.click(quote)
  await screen.findByRole("textbox", { name: "Message the side chat" })
})
