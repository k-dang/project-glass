// @vitest-environment happy-dom
import {
  Highlights,
  SandboxPlace,
  SandboxStatus,
  TextFile,
  TextPart,
  Thread,
  threadChanges,
  TurnDone,
  VisualizationLinkOpened,
} from "@glass/contracts"
import { screen, waitFor, within } from "@testing-library/react"
import { DateTime, Effect, Stream } from "effect"
import { expect, it } from "vite-plus/test"
import { thread, threadFields, turnEvents } from "../../test/thread"
import { mount } from "../../test/threadApp"
import { seedThreads, seedTranscript } from "../../test/testBackend"
import { shownVisualization } from "../../test/visualization"

const since = DateTime.makeUnsafe("2026-10-26T12:00:00Z")

const asleep = new Thread({
  ...threadFields,
  id: "asleep-1",
  name: "agent/schedule-notes",
  place: SandboxPlace.make({ providerId: "fake" }),
  sandbox: new SandboxStatus({ expiresAt: null, reach: "unreachable" }),
})

const ended = { at: since, ending: TurnDone.make({}) }

type TurnFields = Parameters<typeof turnEvents>[0]

const turn = (id: string, parts: TurnFields["parts"], ending: TurnFields["ended"] = ended) =>
  turnEvents({ id, message: id, context: null, sentAt: since, ended: ending, parts })

const showing = (highlights: Highlights) => ({
  WatchHighlights: () => Stream.make(highlights).pipe(Stream.concat(Stream.never)),
  GetThreadFile: ({ path }: { readonly path: string }) =>
    Effect.succeed(TextFile.make({ text: `# Contents of ${path}` })),
})

const seeded = (...events: ReturnType<typeof turnEvents>) => seedTranscript(thread.id, events)

const artifactView = () => screen.findByRole("dialog")

it("puts each Highlight under the Turn that made it, and pages through them beside the chat", async () => {
  const sent: Array<string> = []

  const { user } = mount({
    seed: seeded(
      ...turn("first", [TextPart.make({ text: "Wrote the notes." })]),
      ...turn("second", [shownVisualization, TextPart.make({ text: "Wrote the plan." })]),
    ),
    handlers: {
      ...showing({
        pinned: [
          { title: "The plan", note: "Is it enough?", target: "plan.png", turnId: "second" },
        ],
        files: [
          { path: "chart.svg", turnId: "first" },
          { path: "notes.md", turnId: "first" },
        ],
      }),
      SendMessage: ({ message }) => Effect.sync(() => void sent.push(message)),
    },
  })

  const cards = await screen.findAllByRole("list", { name: "Highlights" })
  expect(cards.map(({ textContent }) => textContent)).toEqual(["chart.svgnotes.md", "The plan"])

  await user.click(within(cards[1]!).getByRole("button", { name: "The plan" }))

  const dialog = within(await artifactView())
  expect(dialog.getByRole("heading", { name: "The plan" })).toBeTruthy()
  expect(dialog.getByText("Is it enough?")).toBeTruthy()
  expect(dialog.getByText("1 of 3")).toBeTruthy()

  expect(dialog.queryByRole("link", { name: "Open the Thread" })).toBeNull()

  await user.click(dialog.getByRole("button", { name: "Next" }))
  expect(dialog.getByRole("heading", { name: "chart.svg" })).toBeTruthy()
  expect(dialog.getByRole("button", { name: "chart.svg" }).getAttribute("aria-current")).toBe(
    "true",
  )

  await user.click(dialog.getByRole("button", { name: "Next" }))
  expect(dialog.getByRole("heading", { name: "Latency by week" })).toBeTruthy()
  expect(dialog.getByRole("button", { name: "Next" }).hasAttribute("disabled")).toBe(true)

  await user.type(dialog.getByRole("textbox", { name: "Message" }), "Tighten it{Enter}")
  await waitFor(() => expect(sent).toEqual(["Tighten it"]))

  await user.click(dialog.getByRole("button", { name: "Chat" }))
  expect(dialog.queryByRole("textbox", { name: "Message" })).toBeNull()

  await user.click(dialog.getByRole("button", { name: "Close" }))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
})

it("opens a text file's card beside the chat, not in the Artifact view", async () => {
  const { user } = mount({
    seed: seeded(...turn("first", [TextPart.make({ text: "Wrote the notes." })])),
    handlers: showing({ pinned: [], files: [{ path: "notes.md", turnId: "first" }] }),
  })

  await user.click(await screen.findByRole("button", { name: "notes.md" }))

  const pane = await screen.findByRole("tabpanel", { name: "notes.md" })
  expect(await within(pane).findByRole("heading", { name: "Contents of notes.md" })).toBeTruthy()
  expect(screen.queryByRole("dialog")).toBeNull()
})

it("expands a running Turn's Visualization into the Artifact view, among the Thread's other Artifacts", async () => {
  const { user } = mount({
    seed: seeded(
      ...turn("first", [TextPart.make({ text: "Wrote the notes." })]),
      ...turn("second", [shownVisualization], null),
    ),
    handlers: showing({ pinned: [], files: [{ path: "chart.svg", turnId: "first" }] }),
  })

  await user.click(await screen.findByRole("button", { name: "Expand Latency by week" }))

  const dialog = within(await artifactView())
  expect(dialog.getByRole("heading", { name: "Latency by week" })).toBeTruthy()
  expect(dialog.getByRole("textbox", { name: "Message" })).toBeTruthy()

  expect(await dialog.findByText("2 of 2")).toBeTruthy()

  const chat = dialog.getByRole("complementary", { name: "Chat" })

  const frame = dialog.getByTitle<HTMLIFrameElement>(
    (title, element) =>
      title === "Latency by week" &&
      element instanceof HTMLIFrameElement &&
      !chat.contains(element),
  )

  frame.focus()
  Object.assign(navigator, { userActivation: { isActive: true } })
  window.dispatchEvent(
    new MessageEvent("message", {
      source: frame.contentWindow,
      data: VisualizationLinkOpened.make({ url: "http://localhost:3000/" }),
    }),
  )
  expect(await dialog.findByRole("heading", { name: "localhost:3000" })).toBeTruthy()
})

it("shows a Turn's first four cards until asked for the rest", async () => {
  const files = ["a.md", "b.md", "c.md", "d.md", "e.md", "f.md"]

  const { user } = mount({
    seed: seeded(...turn("first", [TextPart.make({ text: "Wrote them all." })])),
    handlers: showing({ pinned: [], files: files.map((path) => ({ path, turnId: "first" })) }),
  })

  const cards = within(await screen.findByRole("list", { name: "Highlights" }))
  expect(cards.queryByRole("button", { name: "e.md" })).toBeNull()

  await user.click(cards.getByRole("button", { name: "2 more" }))
  expect(cards.getAllByRole("button").map(({ textContent }) => textContent)).toEqual(files)
})

it("leaves out the cards of a Thread whose Sandbox is out of reach", async () => {
  const { user } = mount(
    {
      seed: Effect.andThen(
        seedThreads([asleep]),
        seedTranscript(asleep.id, turn("first", [TextPart.make({ text: "Wrote the notes." })])),
      ),
      handlers: {
        ...showing({ pinned: [], files: [{ path: "notes.md", turnId: "first" }] }),
        WatchThreads: () => threadChanges(Stream.make([asleep])),
      },
    },
    `/threads/${asleep.id}`,
  )

  expect(await screen.findByText("Wrote the notes.")).toBeTruthy()
  await user.click(screen.getByRole("button", { name: "Details" }))
  expect(await screen.findByRole("button", { name: "Highlights 1" })).toBeTruthy()
  expect(screen.queryByRole("list", { name: "Highlights" })).toBeNull()
})
