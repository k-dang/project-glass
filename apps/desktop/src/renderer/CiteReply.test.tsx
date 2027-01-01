// @vitest-environment happy-dom
import {
  fileMention,
  mentionLink,
  mentionsIn,
  QuestionPart,
  TextPart,
  Thread,
  toDoMention,
  TranscriptSnapshot,
  Turn,
  TurnDone,
} from "@glass/contracts"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { DateTime, Effect, Stream } from "effect"
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test"
import { otherThread, thread, threadFields, turnEvents } from "../../test/thread"
import { seedThreads, seedTranscript } from "../../test/testBackend"
import { mount } from "../../test/threadApp"
import { CiteReply } from "./CiteReply"

const sentAt = DateTime.makeUnsafe("2026-10-26T12:00:00Z")

beforeEach(() => {
  const shown = vi
    .spyOn(Range.prototype, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(0, -1, 10, 2))

  return () => shown.mockRestore()
})

afterEach(() => vi.unstubAllGlobals())

const messageBox = () => screen.getByRole("textbox", { name: "Message" })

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
    box: messageBox(),
  }
}

const cited = (comment: string) => ({
  kind: "quote" as const,
  threadId: thread.id,
  rowTurnId: "turn-1",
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

  await within(box).findByRole("button", { name: "Quote: Retries wait 2 s., comment: Why 2 s?" })
  await waitFor(() => expect(document.activeElement).toBe(box))
  expect(sent).toEqual([])

  await user.keyboard("{Enter}")
  await waitFor(() => expect(sent).toHaveLength(1))
  expect(sent[0]).toMatch(/^Look at \[Quote\]/)
  expect(mentionsIn(sent[0]!)).toEqual([cited("Why\n2 s?")])
  expect(within(box).queryByRole("button")).toBeNull()
})

it("saves the quote and sends the message with Ctrl+Enter", async () => {
  const { user, sent, reply, box } = await openThread()

  selectTextOf(reply)
  await user.click(await screen.findByRole("button", { name: "Cite" }))
  await user.type(await screen.findByRole("textbox", COMMENT), "{Control>}{Enter}{/Control}")

  await waitFor(() => expect(sent).toHaveLength(1))
  expect(mentionsIn(sent[0]!)).toEqual([cited("")])
  expect(within(box).queryByRole("button")).toBeNull()
})

it("only saves a quote while an open Question holds the message box", async () => {
  const { user } = mount({
    handlers: {
      WatchTranscript: () =>
        Stream.make(
          TranscriptSnapshot.make({
            turns: [
              Turn.make({
                id: "turn-1",
                message: "Build it",
                images: [],
                feedback: [],
                context: null,
                sentAt,
                parts: [TextPart.make({ text: "Retries wait 2 s." })],
                ended: { at: sentAt, ending: TurnDone.make({}) },
              }),
            ],
            earlierTurns: 0,
            waiting: [
              QuestionPart.make({
                requestId: "ask-1",
                questions: [
                  {
                    header: null,
                    question: "Which branch?",
                    detail: null,
                    options: [],
                    multiSelect: false,
                    freeText: true,
                  },
                ],
                status: "waiting",
                answers: null,
                async: true,
              }),
            ],
            queued: [],
            status: null,
          }),
        ),
    },
  })

  selectTextOf(await screen.findByText("Retries wait 2 s."))
  await screen.findByRole("group", { name: "Which branch?" })
  await user.click(await screen.findByRole("button", { name: "Cite" }))
  const comment = await screen.findByRole("textbox", COMMENT)
  const popup = screen.getByRole("dialog", { name: "Selected reply text" })
  expect(within(popup).queryByRole("button", { name: "Send" })).toBeNull()
  await user.type(comment, "{Enter}")

  await within(messageBox()).findByRole("button", { name: "Quote: Retries wait 2 s." })
  expect(screen.getByRole("button", { name: "Show the question" })).toBeTruthy()
})

it("edits a quote's comment from its chip", async () => {
  const { user, sent, reply, box } = await openThread()

  selectTextOf(reply)
  await user.click(await screen.findByRole("button", { name: "Cite" }))
  await user.type(await screen.findByRole("textbox", COMMENT), "{Enter}")
  await user.click(await within(box).findByRole("button", { name: "Quote: Retries wait 2 s." }))
  await user.type(await screen.findByRole("textbox", COMMENT), "Too long{Enter}")

  await within(box).findByRole("button", { name: "Quote: Retries wait 2 s., comment: Too long" })
  await waitFor(() => expect(document.activeElement).toBe(box))
  await user.keyboard("{Enter}")
  await waitFor(() => expect(sent).toHaveLength(1))
  expect(mentionsIn(sent[0]!)).toEqual([cited("Too long")])
})

it("copies chips as readable text, and pastes them into another Thread's message with a quote's comment and source", async () => {
  const sent: Array<{ threadId: string; message: string }> = []

  const { user } = mount({
    seed: seedThreads([otherThread]),
    handlers: {
      SendMessage: ({ threadId, message }) =>
        Effect.sync(() => void sent.push({ threadId, message })),
    },
  })

  const toDo = toDoMention({ id: 3, title: "Ship docs" })
  const message = `Is ${mentionLink(cited("Why 2 s?"))} in ${fileMention("src/a.ts")} for ${toDo}?`

  const box = await screen.findByRole("textbox", { name: "Message" })
  await user.click(box)
  await user.paste(message)
  await within(box).findByRole("button", { name: "Quote: Retries wait 2 s., comment: Why 2 s?" })
  await user.keyboard("{Control>}a{/Control}")

  const clipboardData = new DataTransfer()
  fireEvent.copy(box, { clipboardData })

  expect(clipboardData.getData("text/plain")).toBe(
    "Is “Retries wait 2 s.” (comment: Why 2 s?) in src/a.ts for Ship docs?",
  )

  await user.click(await screen.findByRole("link", { name: new RegExp(otherThread.name) }))
  await waitFor(() => expect(messageBox().textContent).toBe(""))
  const other = messageBox()
  await user.click(other)
  fireEvent.paste(other, { clipboardData })
  await within(other).findByRole("button", { name: "Quote: Retries wait 2 s., comment: Why 2 s?" })
  await user.keyboard("{Enter}")

  await waitFor(() => expect(sent).toEqual([{ threadId: otherThread.id, message }]))
})

it("shows a sent quote within the text around it, with its comment and the message on their own lines", async () => {
  const link = mentionLink({
    ...cited("Why 2 s?"),
    before: "Requests can fail. ",
    after: ` Then ${"they stop ".repeat(6)}`,
  })

  mount({ seed: seedTranscript(thread.id, turn(`Look: ${link} Please check.`, "Got it.")) })

  const quote = await screen.findByRole("link", { name: "Quote: Retries wait 2 s." })
  expect(quote.textContent).toBe(
    "Requests can fail. Retries wait 2 s. Then they stop they stop they s…",
  )
  expect(within(quote).getByText("Retries wait 2 s.").tagName).toBe("MARK")

  const message = quote.closest("[data-slot=bubble-content]")
  expect(message?.textContent).toBe(`Look:${quote.textContent}Why 2 s?Please check.`)
})

it("says so when a quote's source is no longer in the Thread, and still shows the quote", async () => {
  const link = mentionLink({ ...cited(""), rowTurnId: "gone" })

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

it("keeps a comment being written when the user presses outside or Escape there, and drops it on Escape inside", async () => {
  const { user, box, reply } = await openThread()

  selectTextOf(reply)
  await user.click(await screen.findByRole("button", { name: "Cite" }))
  await user.type(screen.getByRole("textbox", { name: "Comment on the quote" }), "Why 2 s?")
  await user.click(document.body)
  await user.keyboard("{Escape}")

  const comment = screen.getByRole("textbox", { name: "Comment on the quote" })
  expect(comment).toHaveProperty("value", "Why 2 s?")

  await user.click(comment)
  await user.tab()
  await user.keyboard("{Escape}")
  await waitFor(() =>
    expect(screen.queryByRole("textbox", { name: "Comment on the quote" })).toBeNull(),
  )
  expect(within(box).queryByRole("button")).toBeNull()
})

const streaming = (text: string, key = "streaming") => (
  <CiteReply threadId={thread.id} enabled>
    <div data-slot="message-scroller-viewport">
      <div data-message-id="turn-1">
        <div data-agent-reply>
          <p key={key}>{text}</p>
        </div>
      </div>
    </div>
  </CiteReply>
)

it("keeps the cited text highlighted while its paragraph streams on and is then rendered again", async () => {
  const highlights = new Map<string, Set<Range>>()
  vi.stubGlobal("Highlight", Set)
  vi.stubGlobal("CSS", { highlights, escape: (text: string) => text })

  const { rerender } = render(streaming("Retries wait 2 s."))
  selectTextOf(screen.getByText("Retries wait 2 s."))
  fireEvent.click(await screen.findByRole("button", { name: "Cite" }))

  const highlighted = () => Array.from(highlights.get("cited-passage") ?? [], String)
  await waitFor(() => expect(highlighted()).toEqual(["Retries wait 2 s."]))

  rerender(streaming("Retries wait 2 s. Then they stop."))
  await waitFor(() => expect(highlighted()).toEqual(["Retries wait 2 s."]))

  rerender(streaming("Retries wait 2 s. Then they stop.", "done"))

  await waitFor(() => {
    const [range] = highlights.get("cited-passage") ?? []
    expect(range?.startContainer.isConnected).toBe(true)
    expect(highlighted()).toEqual(["Retries wait 2 s."])
  })
})

const sideChatFields = { ...threadFields, id: "side-1", name: "Why wait?", branch: null }

const sideChat = new Thread({ ...sideChatFields, sideChat: { of: thread.id, used: true } })

it("asks about selected text in the open unused side chat, after what is typed there", async () => {
  const sent: Array<{ threadId: string; message: string }> = []

  const { user } = mount(
    {
      seed: Effect.all([
        seedThreads([new Thread({ ...sideChatFields, sideChat: { of: thread.id, used: false } })]),
        seedTranscript(thread.id, turn("Build it", "Retries wait 2 s.")),
      ]),
      handlers: {
        OpenSideChat: () => Effect.die("The open side chat should be used as it is"),
        SendMessage: ({ threadId, message }) =>
          Effect.sync(() => void sent.push({ threadId, message })),
      },
    },
    `/threads/${sideChat.id}`,
  )

  const side = await screen.findByRole("textbox", { name: "Message the side chat" })
  await user.type(side, "Explain")
  selectTextOf(await screen.findByText("Retries wait 2 s."))
  await user.click(await screen.findByRole("button", { name: "Ask in side chat" }))

  await within(side).findByRole("button", { name: "Quote: Retries wait 2 s." })
  await waitFor(() => expect(document.activeElement).toBe(side))
  expect(within(messageBox()).queryByRole("button")).toBeNull()
  expect(sent).toEqual([])

  await user.keyboard("why?{Enter}")
  await waitFor(() => expect(sent).toHaveLength(1))
  expect(sent[0]?.threadId).toBe(sideChat.id)
  expect(sent[0]?.message).toMatch(/^Explain \[Quote\]\S+ why\?$/)
  expect(mentionsIn(sent[0]!.message)).toEqual([cited("")])
})

it("cites a side chat's reply only in that side chat, and its Thread's reply only in the Thread", async () => {
  const sent: Array<{ threadId: string; message: string }> = []

  const { user } = mount(
    {
      seed: Effect.all([
        seedThreads([sideChat]),
        seedTranscript(thread.id, turn("Build it", "Retries wait 2 s.")),
        seedTranscript(sideChat.id, turn("Why?", "Servers need a pause.", "side-turn")),
      ]),
      handlers: {
        SendMessage: ({ threadId, message }) =>
          Effect.sync(() => void sent.push({ threadId, message })),
      },
    },
    `/threads/${sideChat.id}`,
  )

  const sideReply = await screen.findByText("Servers need a pause.")
  const threadReply = await screen.findByText("Retries wait 2 s.")
  const side = screen.getByRole("textbox", { name: "Message the side chat" })
  const box = messageBox()

  await waitFor(() => expect(document.activeElement).toBe(side))
  await user.click(sideReply)
  selectTextOf(sideReply)
  const cite = await screen.findByRole("button", { name: "Cite" })
  expect(screen.queryByRole("button", { name: "Ask in side chat" })).toBeNull()
  await user.keyboard("{Tab}")
  expect(document.activeElement).toBe(cite)
  await user.keyboard("{Enter}")
  await user.type(await screen.findByRole("textbox", COMMENT), "{Enter}")
  await within(side).findByRole("button", { name: "Quote: Servers need a pause." })
  await waitFor(() => expect(document.activeElement).toBe(side))
  expect(within(box).queryByRole("button")).toBeNull()

  await user.click(threadReply)
  selectTextOf(threadReply)
  await screen.findByRole("button", { name: "Ask in side chat" })
  await user.keyboard("{Control>}{Shift>}c{/Shift}{/Control}")
  await user.type(await screen.findByRole("textbox", COMMENT), "{Enter}")
  await within(box).findByRole("button", { name: "Quote: Retries wait 2 s." })
  expect(within(side).getAllByRole("button")).toHaveLength(1)

  await user.click(side)
  await user.keyboard("{Enter}")
  await waitFor(() => expect(sent).toHaveLength(1))
  expect(sent[0]?.threadId).toBe(sideChat.id)

  expect(mentionsIn(sent[0]!.message)).toEqual([
    { ...cited(""), threadId: sideChat.id, rowTurnId: "side-turn", text: "Servers need a pause." },
  ])
})

it("opens a side chat beside its Thread each time a quote from it is clicked, even one whose source is gone", async () => {
  const link = mentionLink({
    ...cited(""),
    threadId: sideChat.id,
    rowTurnId: "gone",
    text: "Servers need a pause.",
  })

  const { user } = mount({
    seed: Effect.all([
      seedThreads([sideChat]),
      seedTranscript(thread.id, turn(`See ${link}`, "Retries wait 2 s.")),
      seedTranscript(sideChat.id, turn("Why?", "Servers need a pause.", "side-turn")),
    ]),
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
