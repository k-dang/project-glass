// @vitest-environment happy-dom
import {
  type FeedbackNote,
  LineNote,
  StandingWorking,
  Thread,
  ThreadChanges,
  ThreadError,
  TranscriptSnapshot,
  type TranscriptUpdate,
  TurnDone,
  TurnEnded,
} from "@glass/contracts"
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react"
import userEvent, { PointerEventsCheckLevel, type UserEvent } from "@testing-library/user-event"
import { DateTime, Deferred, Effect, Exit, Stream } from "effect"
import { afterEach, expect, it, onTestFinished, vi } from "vite-plus/test"
import { FeedbackNotes, threadNotes } from "../../../server/test/desktopTests"
import { idle, standingOf, thread, threadFields } from "../../test/thread"
import { mount } from "../../test/threadApp"
import { renderedRegistry } from "../../test/registry"
import { type Handlers, hold, next, seedThreads, type HeldCall } from "../../test/testBackend"
import { changedFile } from "../../test/workspace"
import { threadDetailsPinnedAtom } from "./threadsArea"

const sentAt = DateTime.makeUnsafe("2026-10-26T12:00:00Z")

const threadId = thread.id

const note = (id: string, changesId: string, text: string) =>
  new LineNote({
    id,
    path: "greet.ts",
    side: "new",
    start: 2,
    end: 2,
    code: "B",
    changesId,
    text,
  })

const oneFile = new ThreadChanges({ id: "read-1", files: [changedFile("greet.ts")] })

const twoFiles = new ThreadChanges({
  id: "read-2",
  files: [changedFile("greet.ts"), changedFile("farewell.ts")],
})

const mountThread = ({
  changes = oneFile,
  notes = [],
  unsent,
  handlers = {},
}: {
  readonly changes?: ThreadChanges
  readonly notes?: ReadonlyArray<FeedbackNote>
  readonly unsent?: string
  readonly handlers?: Partial<Handlers>
} = {}) => {
  const host = { changes }

  const { call } = mount({
    seed: Effect.flatMap(FeedbackNotes, (saved) =>
      Effect.forEach(notes, (saving) => saved.save(threadNotes(threadId), saving)),
    ).pipe(Effect.provide(FeedbackNotes.layer)),
    setup: (client) =>
      unsent === undefined
        ? Effect.void
        : client.SaveUnsentMessage({ threadId, message: unsent, images: [] }),
    handlers: { GetThreadChanges: () => Effect.sync(() => host.changes), ...handlers },
  })

  return {
    host,
    user: userEvent.setup({ pointerEventsCheck: PointerEventsCheckLevel.Never }),
    saved: () => call((client) => client.ListFeedbackNotes({ threadId })),
    restore: (restored: FeedbackNote) =>
      call((client) => client.SaveFeedbackNote({ threadId, note: restored })),
  }
}

const openChanges = async (options: Parameters<typeof mountThread>[0] = {}) => {
  const mounted = mountThread(options)
  const { user } = mounted
  await user.click(await screen.findByRole("textbox", { name: "Message" }))
  await user.keyboard("{Control>}d{/Control}")
  await screen.findByRole("tabpanel", { name: "New tab" })
  await user.keyboard("d")
  const region = await screen.findByRole("tabpanel", { name: "Changes" })

  return { ...mounted, region }
}

const startNote = async (user: ReturnType<typeof userEvent.setup>, region: HTMLElement) => {
  const toggle = await within(region).findByRole("button", { name: "Hide greet.ts" })
  const diff = toggle.parentElement!
  fireEvent.keyDown(diff, { key: "ArrowDown", shiftKey: true })
  fireEvent.keyDown(diff, { key: "Enter" })

  return within(region).findByRole("textbox", { name: "Feedback on selected code" })
}

const openFromCount = async () => {
  const reads: Array<HeldCall<"GetThreadChanges">> = []
  const { user } = mountThread({ handlers: { GetThreadChanges: hold(reads) } })

  await user.click(await screen.findByRole("button", { name: "Details" }))
  ;(await next(reads)).answer(Effect.succeed(oneFile))
  await user.click(
    await screen.findByRole("button", { name: "Changes 1 line added, 1 line removed" }),
  )

  const region = await screen.findByRole("tabpanel", { name: "Changes" })

  return { user, region, reread: await next(reads) }
}

const runningTurn = (message: string, feedback: ReadonlyArray<FeedbackNote> = []) => ({
  id: "t",
  message,
  images: [],
  context: null,
  feedback,
  sentAt,
  ended: null,
  parts: [],
})

const endingTurn = (turnEnded: Deferred.Deferred<void>) => () =>
  Stream.concat(
    Stream.make(
      TranscriptSnapshot.make({ turns: [runningTurn("Work")], queued: [], status: null }),
    ),
    Stream.fromEffect(Deferred.await(turnEnded)).pipe(
      Stream.as(TurnEnded.make({ turnId: "t", ended: { at: sentAt, ending: TurnDone.make({}) } })),
    ),
  )

let undoFit = () => {}

const fitDetailsCard = () => {
  const style = document.createElement("style")
  style.textContent = '[aria-label="Details"] { --details-fits: 1 }'
  document.head.append(style)
  undoFit = () => style.remove()
}

afterEach(() => {
  cleanup()
  window.history.replaceState(null, "", "#/")
  undoFit()
  vi.unstubAllGlobals()
})

const openAttachment = async (user: ReturnType<typeof userEvent.setup>) => {
  const attached = await screen.findByRole("region", { name: "Feedback attached to this message" })
  const details = attached.querySelector("details")!
  expect(details.open).toBe(false)
  await user.click(within(attached).getByText(/attached to this message/))
  expect(details.open).toBe(true)

  return attached
}

it("edits and removes Feedback notes, listing older ones only on the composer with their code", async () => {
  const { user, region, saved } = await openChanges({
    notes: [note("current", oneFile.id, "Rename B"), note("older", "read-0", "Drop B")],
  })

  const current = await within(region).findByRole("article", {
    name: "Feedback on greet.ts New line 2",
  })

  expect(within(region).queryByText("Drop B")).toBeNull()

  const attached = await openAttachment(user)
  const [, older] = within(attached).getAllByRole("article")
  expect(within(older!).getByText("Drop B")).toBeTruthy()
  expect(within(older!).getByText("B")).toBeTruthy()

  await user.click(within(current).getByRole("button", { name: "Edit" }))
  const editor = within(region).getByRole("textbox", { name: "Feedback on selected code" })
  await user.clear(editor)
  await user.type(editor, "Rename B to Greeting")
  await user.click(within(region).getByRole("button", { name: "Save changes" }))

  expect(await within(attached).findByText("Rename B to Greeting")).toBeTruthy()

  await user.click(within(older!).getByRole("button", { name: "Remove" }))
  await waitFor(() => expect(within(attached).queryByText("Drop B")).toBeNull())
  expect(await saved()).toEqual([note("current", oneFile.id, "Rename B to Greeting")])
})

it("keeps what the user wrote when a Feedback note can't be saved, until a retry saves it", async () => {
  const saves: Array<HeldCall<"SaveFeedbackNote">> = []

  const { user, region } = await openChanges({
    notes: [note("current", oneFile.id, "Rename B")],
    handlers: { SaveFeedbackNote: hold(saves) },
  })

  await user.click(await within(region).findByRole("button", { name: "Edit" }))
  const editor = within(region).getByRole("textbox", { name: "Feedback on selected code" })
  await user.type(editor, " to Greeting")
  await user.keyboard("{Control>}{Enter}{/Control}")
  ;(await next(saves)).answer(Effect.fail(new ThreadError({ message: "Disk is full." })))

  expect(await within(region).findByText("Disk is full.")).toBeTruthy()
  expect(editor).toHaveProperty("value", "Rename B to Greeting")

  await user.click(within(region).getByRole("button", { name: "Save changes" }))
  ;(await next(saves)).proceed()
  expect(await within(region).findByText("Rename B to Greeting")).toBeTruthy()
  expect(within(region).queryByText("Disk is full.")).toBeNull()
})

it("keeps the displayed Changes and their notes when reading the latest fails, then offers the latest once a retry reads it", async () => {
  const turnEnded = Deferred.makeUnsafe<void>()
  let latest: Effect.Effect<ThreadChanges, ThreadError> = Effect.succeed(oneFile)

  const { user, region } = await openChanges({
    notes: [note("current", oneFile.id, "Rename B")],
    handlers: { WatchTranscript: endingTurn(turnEnded), GetThreadChanges: () => latest },
  })

  const listed = await within(region).findByRole("article", {
    name: "Feedback on greet.ts New line 2",
  })

  latest = Effect.fail(new ThreadError({ message: "The Sandbox didn't answer." }))
  Deferred.doneUnsafe(turnEnded, Exit.void)

  expect(await within(region).findByText("The Sandbox didn't answer.")).toBeTruthy()
  expect(listed.isConnected).toBe(true)

  latest = Effect.succeed(twoFiles)
  await user.click(within(region).getByRole("button", { name: "Retry" }))
  await user.click(await within(region).findByRole("button", { name: "Show latest" }))
  await waitFor(() => expect(within(region).queryByText("Rename B")).toBeNull())
})

it("shows the Changes while Feedback notes can't load, then the notes once a retry reads them", async () => {
  const lists: Array<HeldCall<"ListFeedbackNotes">> = []

  const { user, region } = await openChanges({
    notes: [note("current", oneFile.id, "Rename B")],
    handlers: { ListFeedbackNotes: hold(lists) },
  })

  ;(await next(lists)).answer(
    Effect.fail(new ThreadError({ message: "Couldn't read your Feedback notes. Try again." })),
  )

  expect(
    await within(region).findByText("Couldn't read your Feedback notes. Try again."),
  ).toBeTruthy()
  expect(await within(region).findByText("1 file changed")).toBeTruthy()
  expect(within(region).queryByText(/No feedback yet/)).toBeNull()

  await user.click(within(region).getByRole("button", { name: "Retry" }))
  ;(await next(lists)).proceed()
  expect(await within(region).findByText("Rename B")).toBeTruthy()
})

it("keeps the note being edited, and holds the message, until it's saved or cancelled", async () => {
  const { user, region } = await openChanges({
    notes: [note("first", oneFile.id, "Rename B"), note("second", oneFile.id, "Test B")],
  })

  const [first, second] = await within(region).findAllByRole("article", {
    name: "Feedback on greet.ts New line 2",
  })

  await user.click(within(first!).getByRole("button", { name: "Edit" }))
  await user.type(within(region).getByRole("textbox", { name: "Feedback on selected code" }), "!")

  expect(within(region).queryByRole("button", { name: "Add feedback" })).toBeNull()
  expect(within(second!).getByRole("button", { name: "Edit" })).toHaveProperty("disabled", true)
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", true),
  )

  await user.click(within(region).getByRole("button", { name: "Cancel" }))
  const edits = await within(region).findAllByRole("button", { name: "Edit" })
  expect(edits.map((edit) => edit.hasAttribute("disabled"))).toEqual([false, false])
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", false),
  )
})

it("attaches saved Feedback notes beside the unsent text and sends them as one message once accepted", async () => {
  const sends: Array<HeldCall<"SendMessage">> = []

  const { user, region, saved } = await openChanges({
    notes: [note("first", oneFile.id, "Rename B"), note("second", oneFile.id, "Test B")],
    unsent: "Also add docs",
    handlers: { SendMessage: hold(sends) },
  })

  const attached = await openAttachment(user)
  expect(within(attached).getAllByRole("article")).toHaveLength(2)
  expect(screen.getByRole("textbox", { name: "Message" }).textContent).toBe("Also add docs")

  const [first] = within(attached).getAllByRole("article")
  await user.click(within(first!).getByRole("button", { name: "Edit" }))
  await user.type(within(attached).getByRole("textbox", { name: "Feedback on selected code" }), "!")
  expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", true)
  await user.click(within(attached).getByRole("button", { name: "Save changes" }))
  expect(await within(attached).findByText("Rename B!")).toBeTruthy()
  expect((await saved())[0]).toEqual(note("first", oneFile.id, "Rename B!"))

  await user.click(screen.getByRole("button", { name: "Send" }))
  ;(await next(sends)).answer(
    Effect.fail(new ThreadError({ message: "Couldn't read or save the transcript." })),
  )
  expect(await screen.findByText("Couldn't read or save the transcript.")).toBeTruthy()
  expect(within(attached).getAllByRole("article")).toHaveLength(2)
  expect(screen.getByRole("textbox", { name: "Message" }).textContent).toBe("Also add docs")

  await user.click(screen.getByRole("button", { name: "Send" }))
  const send = await next(sends)
  expect(send.payload).toMatchObject({ message: "Also add docs", feedback: ["first", "second"] })
  send.answer(Effect.void)
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: "Feedback attached to this message" })).toBeNull(),
  )
  expect(screen.getByRole("textbox", { name: "Message" }).textContent).toBe("")
  expect(within(region).queryByRole("article")).toBeNull()
})

it("shows Feedback notes sent without a message as the user's, apart from the Turn before them", async () => {
  await openChanges({
    handlers: {
      WatchTranscript: () =>
        Stream.make(
          TranscriptSnapshot.make({
            turns: [
              { ...runningTurn("Build it"), id: "turn-0" },
              runningTurn("", [note("first", oneFile.id, "Rename B")]),
            ],
            queued: [],
            status: null,
          }),
        ),
    },
  })

  const transcript = await screen.findByRole("region", { name: "Transcript" })
  expect(await within(transcript).findByText("1 Feedback note")).toBeTruthy()
})

it("offers to queue attached notes while the agent works and send them once it finishes", async () => {
  const turnEnded = Deferred.makeUnsafe<void>()
  await openChanges({
    notes: [note("current", oneFile.id, "Rename B")],
    handlers: { WatchTranscript: endingTurn(turnEnded) },
  })

  const composer = screen.getByRole("textbox", { name: "Message" })
  await waitFor(() =>
    expect(composer.getAttribute("aria-placeholder")).toMatch(/Enter to queue notes/),
  )

  Deferred.doneUnsafe(turnEnded, Exit.void)
  await waitFor(() =>
    expect(composer.getAttribute("aria-placeholder")).toMatch(/Enter to send notes/),
  )
})

it("shows sent and Queued Feedback notes with the code they were left on", async () => {
  const feedback = [note("first", oneFile.id, "Rename B")]

  await openChanges({
    handlers: {
      WatchTranscript: () =>
        Stream.make(
          TranscriptSnapshot.make({
            turns: [runningTurn("", feedback)],
            queued: [{ id: "queued-1", message: "", images: [], context: null, feedback }],
            status: null,
          }),
        ),
    },
  })

  const queue = await screen.findByRole("region", { name: "Queued messages" })
  expect(
    within(queue).getByRole("listitem", { name: "Feedback notes without a message" }),
  ).toBeTruthy()
  expect(within(queue).getByText("1 Feedback note")).toBeTruthy()

  const transcript = screen.getByRole("region", { name: "Transcript" })
  expect(within(transcript).getByText("1 Feedback note")).toBeTruthy()
  expect(within(transcript).getByText("Rename B", { exact: true })).toBeTruthy()
})

it("returns a canceled Queued message's Feedback notes beside newer work once a retry cancels it", async () => {
  const newer = note("newer", twoFiles.id, "Newer")
  const queuedNote = note("queued", oneFile.id, "Cap the attempts")

  const cancels: Array<HeldCall<"CancelQueuedMessage">> = []

  const { user, region, restore } = await openChanges({
    changes: twoFiles,
    notes: [newer],
    unsent: "Also add docs",
    handlers: {
      WatchTranscript: () =>
        Stream.make(
          TranscriptSnapshot.make({
            turns: [runningTurn("Build it")],
            queued: [
              { id: "queued-1", message: "", images: [], context: null, feedback: [queuedNote] },
            ],
            status: null,
          }),
        ),
      CancelQueuedMessage: hold(cancels),
    },
  })

  const attached = await openAttachment(user)

  const queue = await screen.findByRole("region", { name: "Queued messages" })
  const cancelFeedback = "Cancel: Feedback notes without a message"
  await user.click(within(queue).getByRole("button", { name: cancelFeedback }))
  ;(await next(cancels)).answer(
    Effect.fail(new ThreadError({ message: "Couldn't cancel a Queued message." })),
  )
  expect(await screen.findByText("Couldn't cancel a Queued message.")).toBeTruthy()

  await user.click(within(queue).getByRole("button", { name: cancelFeedback }))
  const cancel = await next(cancels)
  cancel.answer(Effect.succeed(await restore(queuedNote)))

  await waitFor(() => expect(within(attached).getAllByRole("article")).toHaveLength(2))
  const [, restored] = within(attached).getAllByRole("article")
  expect(within(restored!).getByText("Cap the attempts")).toBeTruthy()
  expect(within(restored!).getByText("B")).toBeTruthy()
  expect(screen.getByRole("textbox", { name: "Message" }).textContent).toBe("Also add docs")
  expect(within(region).getByText("Newer")).toBeTruthy()
  expect(within(region).queryByText("Cap the attempts")).toBeNull()
})

it("opens every file of a small change, and lets the user collapse one", async () => {
  const { user, region } = await openChanges({ changes: twoFiles })
  const pane = within(region)

  await user.click(await pane.findByRole("button", { name: "Hide greet.ts" }))
  expect(await pane.findByRole("button", { name: "Show greet.ts" })).toBeTruthy()
  expect(pane.getByRole("button", { name: "Hide farewell.ts" })).toBeTruthy()
  expect(pane.getByRole("button", { name: "Collapse all files" })).toBeTruthy()
})

it("starts a larger change collapsed, except files with a Feedback note", async () => {
  const paths = ["greet.ts", "b.ts", "c.ts", "d.ts", "e.ts", "f.ts"]

  const { region } = await openChanges({
    changes: new ThreadChanges({ id: "read-1", files: paths.map((path) => changedFile(path)) }),
    notes: [note("n", "read-1", "Rename A")],
  })

  const pane = within(region)

  expect(await pane.findByRole("button", { name: "Hide greet.ts" })).toBeTruthy()
  expect(pane.getByRole("button", { name: "Show b.ts" })).toBeTruthy()
})

it("selects lines with Shift+Arrow keys and starts a Feedback note on them with Enter", async () => {
  const { user, region } = await openChanges()

  const editor = await startNote(user, region)
  await user.type(editor, "Rename A")
  await user.click(within(region).getByRole("button", { name: "Add note" }))

  expect(await within(region).findByText("Rename A")).toBeTruthy()
})

it("reads Changes again when a side chat's Turn ends", async () => {
  const ended = Deferred.makeUnsafe<void>()
  const host = { changes: oneFile }

  const sideChat = new Thread({
    ...threadFields,
    id: "side-1",
    branch: null,
    sideChat: { of: threadId, used: true },
  })

  mount({
    seed: seedThreads([sideChat]),
    handlers: {
      GetThreadChanges: () => Effect.sync(() => host.changes),
      WatchThreadStandings: () =>
        Stream.make([standingOf(sideChat, StandingWorking.make({}))]).pipe(
          Stream.concat(
            Stream.fromEffect(Deferred.await(ended).pipe(Effect.as([standingOf(sideChat, idle)]))),
          ),
          Stream.concat(Stream.never),
        ),
    },
  })

  const user = userEvent.setup({ pointerEventsCheck: PointerEventsCheckLevel.Never })
  await user.click(await screen.findByRole("textbox", { name: "Message" }))
  await user.keyboard("{Control>}d{/Control}")
  await screen.findByRole("tabpanel", { name: "New tab" })
  await user.keyboard("d")
  const region = await screen.findByRole("tabpanel", { name: "Changes" })
  await within(region).findByRole("button", { name: "Hide greet.ts" })

  host.changes = twoFiles
  Deferred.doneUnsafe(ended, Exit.void)
  await user.click(await within(region).findByRole("button", { name: "Show latest" }))
  expect(await within(region).findByRole("button", { name: "Hide farewell.ts" })).toBeTruthy()
})

it("does not read Changes while pinned Details are hidden, then shows them when Details open", async () => {
  fitDetailsCard()

  const snapshot = Deferred.makeUnsafe<TranscriptUpdate>()
  const read = vi.fn<Handlers["GetThreadChanges"]>(() => Effect.succeed(oneFile))

  const finished = {
    ...runningTurn("Finished work"),
    ended: { at: sentAt, ending: TurnDone.make({}) },
  }

  const { user } = mountThread({
    handlers: {
      WatchTranscript: () => Stream.fromEffect(Deferred.await(snapshot)),
      GetThreadChanges: read,
    },
  })

  await user.click(await screen.findByRole("button", { name: "Details", pressed: true }))
  expect(screen.queryByRole("complementary", { name: "Details" })).toBeNull()

  Deferred.doneUnsafe(
    snapshot,
    Exit.succeed(TranscriptSnapshot.make({ turns: [finished], queued: [], status: null })),
  )
  await screen.findByText("Finished work")
  expect(read).not.toHaveBeenCalled()

  await user.click(screen.getByRole("button", { name: "Details", pressed: false }))
  expect(
    await screen.findByRole("button", { name: "Changes 1 line added, 1 line removed" }),
  ).toBeTruthy()
  expect(read).toHaveBeenCalledTimes(1)

  await user.click(screen.getByRole("button", { name: "Changes 1 line added, 1 line removed" }))
  const region = await screen.findByRole("tabpanel", { name: "Changes" })
  expect(await within(region).findByText("1 file changed")).toBeTruthy()
})

it("shows and hides the Details card without asking a popover to open", async () => {
  fitDetailsCard()
  mountThread()
  const button = await screen.findByRole("button", { name: "Details", pressed: true })

  const warn = vi.spyOn(console, "warn")
  onTestFinished(() => warn.mockRestore())
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  onTestFinished(() => void vi.useRealTimers())

  for (const pressed of ["false", "true"]) {
    fireEvent.click(button)
    expect(button.getAttribute("aria-pressed")).toBe(pressed)
    act(() => void vi.advanceTimersByTime(1000))
  }

  expect(warn).not.toHaveBeenCalledWith(expect.stringMatching(/popover.*asked to open/))
})

const resizableDetails = () => {
  const resized = new Set<() => void>()

  vi.stubGlobal(
    "ResizeObserver",
    class {
      readonly #callback: () => void

      constructor(callback: () => void) {
        this.#callback = callback
        resized.add(callback)
      }

      observe() {}
      unobserve() {}
      disconnect() {
        resized.delete(this.#callback)
      }
    },
  )

  return () => act(() => resized.forEach((resize) => resize()))
}

it.each([
  {
    how: "its button",
    hide: (user: UserEvent) => user.click(screen.getByRole("button", { name: "Details" })),
  },
  { how: "Escape", hide: (user: UserEvent) => user.keyboard("{Escape}") },
  {
    how: "its shortcut",
    hide: (user: UserEvent) => user.keyboard("{Control>}{Shift>}B{/Shift}{/Control}"),
  },
  {
    how: "a press outside",
    hide: (user: UserEvent) => user.click(screen.getByRole("textbox", { name: "Message" })),
  },
])("keeps Details hidden by $how when the Chat widens, until pressed again", async ({ hide }) => {
  const resize = resizableDetails()
  const { user } = mountThread()

  await user.click(await screen.findByRole("button", { name: "Details" }))
  await screen.findByRole("dialog", { name: "Details" })
  await hide(user)
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Details" })).toBeNull())

  fitDetailsCard()
  resize()
  expect(screen.queryByRole("complementary", { name: "Details" })).toBeNull()

  await user.click(screen.getByRole("button", { name: "Details", pressed: false }))
  expect(screen.getByRole("complementary", { name: "Details" })).toBeTruthy()
})

it("turns open Details into the card when the Chat widens, even if they were hidden before", async () => {
  const resize = resizableDetails()
  fitDetailsCard()
  const { user } = mountThread()

  await user.click(await screen.findByRole("button", { name: "Details", pressed: true }))
  undoFit()
  resize()
  await user.click(screen.getByRole("button", { name: "Details" }))
  await screen.findByRole("dialog", { name: "Details" })

  fitDetailsCard()
  resize()
  expect(screen.getByRole("complementary", { name: "Details" })).toBeTruthy()
})

it("names its shortcut on hover, which hides and shows the Details card while typing", async () => {
  fitDetailsCard()
  const { user } = mountThread()
  const button = await screen.findByRole("button", { name: "Details", pressed: true })

  await user.hover(button)
  expect((await screen.findByRole("tooltip")).textContent).toBe("Hide DetailsCtrl+Shift+B")
  await user.unhover(button)

  const composer = screen.getByRole("textbox", { name: "Message" })
  await user.click(composer)
  await user.keyboard("{Control>}{Shift>}B{/Shift}{/Control}")
  expect(screen.queryByRole("complementary", { name: "Details" })).toBeNull()
  expect(document.activeElement).toBe(composer)

  await user.keyboard("{Control>}{Shift>}B{/Shift}{/Control}")

  const card = screen.getByRole("complementary", { name: "Details" })

  ;(await within(card).findByRole("button", { name: "Browser" })).focus()
  await user.keyboard("{Control>}{Shift>}B{/Shift}{/Control}")
  expect(document.activeElement).toBe(button)
})

it("opens the Details popover by shortcut, and returns focus to the message when closed by it", async () => {
  const { user } = mountThread()
  const composer = await screen.findByRole("textbox", { name: "Message" })

  await user.click(composer)
  await user.keyboard("{Control>}{Shift>}B{/Shift}{/Control}")
  const popover = await screen.findByRole("dialog", { name: "Details" })
  await waitFor(() => expect(popover.contains(document.activeElement)).toBe(true))

  await user.keyboard("{Control>}{Shift>}B{/Shift}{/Control}")
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Details" })).toBeNull())
  expect(document.activeElement).toBe(composer)
})

it("remembers across restarts that Details were hidden", () => {
  onTestFinished(() => localStorage.clear())
  localStorage.clear()

  const before = renderedRegistry()
  expect(before.get(threadDetailsPinnedAtom)).toBe(true)
  before.set(threadDetailsPinnedAtom, false)

  expect(renderedRegistry().get(threadDetailsPinnedAtom)).toBe(false)
})

it("moves focus from the Details card to its button when the card stops fitting", async () => {
  const resized: Array<() => void> = []

  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resized.push(callback)
      }

      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  fitDetailsCard()
  mountThread()

  const card = await screen.findByRole("complementary", { name: "Details" })

  ;(await within(card).findByRole("button", { name: "Browser" })).focus()

  undoFit()
  act(() => resized.forEach((resize) => resize()))

  const button = screen.getByRole("button", { name: "Details", expanded: false })
  expect(document.activeElement).toBe(button)
  expect(within(card).queryByRole("button")).toBeNull()
  expect(screen.queryByRole("dialog")).toBeNull()
})

it("rereads Changes when another pane reopens the side panel", async () => {
  fitDetailsCard()

  const { host, user, region } = await openChanges()
  await within(region).findByText("1 file changed")

  await user.keyboard("{Control>}d{/Control}")
  await screen.findByRole("button", { name: "Changes 1 line added, 1 line removed" })
  host.changes = twoFiles
  await user.click(screen.getByRole("button", { name: "Browser" }))
  await user.click(await screen.findByRole("tab", { name: "Changes" }))

  const reopened = await screen.findByRole("tabpanel", { name: "Changes" })
  expect(await within(reopened).findByText("2 files changed")).toBeTruthy()
})

it("does not read Changes when a Turn ends while pinned Details stay hidden", async () => {
  fitDetailsCard()

  const snapshot = Deferred.makeUnsafe<TranscriptUpdate>()
  const turnEnded = Deferred.makeUnsafe<void>()
  const read = vi.fn<Handlers["GetThreadChanges"]>(() => Effect.succeed(oneFile))

  const { user } = mountThread({
    handlers: {
      WatchTranscript: () =>
        Stream.concat(
          Stream.fromEffect(Deferred.await(snapshot)),
          Stream.fromEffect(Deferred.await(turnEnded)).pipe(
            Stream.as(
              TurnEnded.make({ turnId: "t", ended: { at: sentAt, ending: TurnDone.make({}) } }),
            ),
          ),
        ).pipe(Stream.concat(Stream.never)),
      GetThreadChanges: read,
    },
  })

  await user.click(await screen.findByRole("button", { name: "Details", pressed: true }))

  Deferred.doneUnsafe(
    snapshot,
    Exit.succeed(
      TranscriptSnapshot.make({ turns: [runningTurn("Work")], queued: [], status: null }),
    ),
  )
  await screen.findByRole("button", { name: "Stop" })
  expect(read).not.toHaveBeenCalled()

  Deferred.doneUnsafe(turnEnded, Exit.void)
  await waitFor(() => expect(screen.queryByRole("button", { name: "Stop" })).toBeNull())
  expect(read).not.toHaveBeenCalled()

  await user.click(screen.getByRole("button", { name: "Details", pressed: false }))
  expect(
    await screen.findByRole("button", { name: "Changes 1 line added, 1 line removed" }),
  ).toBeTruthy()
  expect(read).toHaveBeenCalledTimes(1)
})

it("reads Changes once when opening a Thread with a finished Turn", async () => {
  const snapshot = Deferred.makeUnsafe<TranscriptUpdate>()
  const read = vi.fn<Handlers["GetThreadChanges"]>(() => Effect.succeed(oneFile))

  const finished = {
    ...runningTurn("Finished work"),
    ended: { at: sentAt, ending: TurnDone.make({}) },
  }

  const { user } = mountThread({
    handlers: {
      WatchTranscript: () => Stream.fromEffect(Deferred.await(snapshot)),
      GetThreadChanges: read,
    },
  })

  await user.click(await screen.findByRole("button", { name: "Details" }))
  await screen.findByRole("button", { name: "Changes" })
  expect(read).not.toHaveBeenCalled()

  Deferred.doneUnsafe(
    snapshot,
    Exit.succeed(TranscriptSnapshot.make({ turns: [finished], queued: [], status: null })),
  )
  await screen.findByText("Finished work")
  await screen.findByRole("button", { name: "Changes 1 line added, 1 line removed" })
  expect(read).toHaveBeenCalledTimes(1)
})

it("still reads Changes when the transcript fails to load", async () => {
  const { user } = mountThread({
    handlers: {
      WatchTranscript: () => Stream.fail(new ThreadError({ message: "Transcript unavailable" })),
    },
  })

  await user.click(await screen.findByRole("button", { name: "Details" }))
  expect(
    await screen.findByRole("button", { name: "Changes 1 line added, 1 line removed" }),
  ).toBeTruthy()
})

it("counts the Thread's changed lines on its Changes action, again each time a Turn ends", async () => {
  const turnEnded = Deferred.makeUnsafe<void>()
  const { user, host } = mountThread({ handlers: { WatchTranscript: endingTurn(turnEnded) } })

  await user.click(await screen.findByRole("button", { name: "Details" }))
  expect(
    await screen.findByRole("button", { name: "Changes 1 line added, 1 line removed" }),
  ).toBeTruthy()

  host.changes = twoFiles
  Deferred.doneUnsafe(turnEnded, Exit.void)
  expect(
    await screen.findByRole("button", { name: "Changes 2 lines added, 2 lines removed" }),
  ).toBeTruthy()
})

it("shows the Changes the count already read while reading them again, then the latest", async () => {
  const { region, reread } = await openFromCount()

  expect(await within(region).findByText("1 file changed")).toBeTruthy()

  reread.answer(Effect.succeed(twoFiles))
  expect(await within(region).findByText("2 files changed")).toBeTruthy()
  expect(within(region).queryByRole("button", { name: "Show latest" })).toBeNull()
})

it("keeps a Feedback note being written when the reread finds newer Changes, and offers the latest", async () => {
  const { user, region, reread } = await openFromCount()

  const editor = await startNote(user, region)
  await user.type(editor, "Rename A")

  reread.answer(Effect.succeed(twoFiles))
  expect(await within(region).findByRole("button", { name: "Show latest" })).toBeTruthy()
  expect(editor.isConnected).toBe(true)
  expect(editor).toHaveProperty("value", "Rename A")
  expect(within(region).getByText("1 file changed")).toBeTruthy()
})
