// @vitest-environment happy-dom
import {
  Highlights,
  ImageFile,
  LoggedEvent,
  Report,
  SandboxPlace,
  SandboxStatus,
  TextFile,
  TextPart,
  Thread,
  threadChanges,
  ThreadFinishedEvent,
  ThreadSubject,
  TranscriptSnapshot,
  TurnDone,
  Update,
  VisualizationLinkOpened,
  ThreadReport,
} from "@glass/contracts"
import { screen, waitFor, within } from "@testing-library/react"
import { DateTime, Deferred, Effect, Exit, Stream } from "effect"
import { expect, it } from "vite-plus/test"
import { thread, threadFields, turnEvents } from "../../test/thread"
import { mount } from "../../test/threadApp"
import { passThroughStream, seedThreads, seedTranscript } from "../../test/testBackend"
import { shownVisualization } from "../../test/visualization"

const since = DateTime.makeUnsafe("2026-10-26T12:00:00Z")

const lead = new Thread({
  ...threadFields,
  id: "lead-1",
  name: "Desktop",
  lead: { mark: "compass", color: "violet" },
})

const working = new Thread({
  ...threadFields,
  id: "working-1",
  name: "agent/schedule-list",
  startedBy: lead.id,
  issue: 1,
})

const asleep = new Thread({
  ...threadFields,
  id: "asleep-1",
  name: "agent/schedule-notes",
  startedBy: lead.id,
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

const finished = (id: number, started: Thread) =>
  turnEvents({
    id: `update-${id}`,
    message: "",
    sentAt: since,
    ended,
    parts: [TextPart.make({ text: `Reply ${id}` })],
    context: Update.make({
      subscriptions: [
        {
          subscriptionId: "sub",
          subject: ThreadSubject.make({ threadId: started.id }),
          note: "",
          events: [
            new LoggedEvent({
              id,
              source: "glass",
              occurredAt: since,
              event: ThreadFinishedEvent.make({
                threadId: started.id,
                name: started.name,
                endedAt: since,
                report: ThreadReport.make({
                  report: new Report({
                    changed: "Listed every Schedule.",
                    checked: [],
                    unchecked: [],
                    commit: "abc1234",
                    writtenAt: since,
                  }),
                  outdated: false,
                }),
              }),
            }),
          ],
        },
      ],
    }),
  })

it("shows a started Thread's Highlights once in its Lead's chat, and opens them beside that Thread's chat", async () => {
  const watched = new Set<string>()

  const { user } = mount(
    {
      seed: Effect.andThen(
        seedThreads([lead, working, asleep]),
        seedTranscript(lead.id, [
          ...finished(1, working),
          ...finished(2, working),
          ...finished(3, asleep),
        ]),
      ),
      handlers: {
        ...showing({ pinned: [], files: [] }),
        WatchThreads: () => threadChanges(Stream.make([lead, working, asleep])),
        WatchHighlights: ({ threadId }) => {
          watched.add(threadId)

          return Stream.make<ReadonlyArray<Highlights>>({
            pinned: [],
            files: threadId === working.id ? [{ path: "mock.md", turnId: "its-turn" }] : [],
          }).pipe(Stream.concat(Stream.never))
        },
      },
    },
    `/threads/${lead.id}`,
  )

  const card = await screen.findByRole("button", { name: "mock.md" })
  expect(screen.getAllByRole("list", { name: "Update from Glass" })[1]!.contains(card)).toBe(true)
  expect([...watched].toSorted()).toEqual([lead.id, working.id])

  await user.click(card)

  const dialog = within(await artifactView())
  expect(await dialog.findByRole("heading", { name: "Contents of mock.md" })).toBeTruthy()
  expect(dialog.getByRole("heading", { name: working.name })).toBeTruthy()

  await user.click(dialog.getByRole("link", { name: "Open the Thread" }))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(window.location.hash).toBe(`#/threads/${working.id}`)
})

const chartMadeIn = (turnId: string): Highlights => ({
  pinned: [],
  files: [{ path: "chart.png", turnId }],
})

const chartTurn = (id: string, text: string, ending: typeof ended | null) => ({
  id,
  message: id,
  images: [],
  context: null,
  feedback: [],
  sentAt: since,
  ended: ending,
  parts: [TextPart.make({ text })],
})

const chartTranscript = (secondEnding: typeof ended | null) =>
  TranscriptSnapshot.make({
    turns: [
      chartTurn("turn-1", "Ready.", ended),
      chartTurn("turn-2", "![The chart](chart.png)", secondEnding),
    ],
    queued: [],
    status: null,
  })

const chartImage = (data: string) => `data:image/png;base64,${data}`

const chartShown = () => screen.getByRole("img", { name: "The chart" }).getAttribute("src")

const openLeadShowingChart = async () => {
  const pinnedAgain = Deferred.makeUnsafe<void>()
  const turnEnds = Deferred.makeUnsafe<void>()
  const chart = { drawn: "first" }

  const { user } = mount(
    {
      seed: Effect.andThen(
        seedThreads([lead, working]),
        seedTranscript(lead.id, finished(1, working)),
      ),
      handlers: {
        ...showing({ pinned: [], files: [] }),
        WatchThreads: () => threadChanges(Stream.make([lead, working])),
        GetThreadFile: () =>
          Effect.sync(() => ImageFile.make({ mediaType: "image/png", data: chart.drawn })),
        WatchHighlights: ({ threadId }) =>
          threadId === working.id
            ? Stream.make(chartMadeIn("turn-1")).pipe(
                Stream.concat(
                  Stream.fromEffect(
                    Deferred.await(pinnedAgain).pipe(Effect.as(chartMadeIn("turn-2"))),
                  ),
                ),
                Stream.concat(Stream.never),
              )
            : Stream.never,
        WatchTranscript: (payload, options) =>
          payload.threadId === working.id
            ? Stream.make(chartTranscript(null)).pipe(
                Stream.concat(
                  Stream.fromEffect(
                    Deferred.await(turnEnds).pipe(Effect.as(chartTranscript(ended))),
                  ),
                ),
                Stream.concat(Stream.never),
              )
            : passThroughStream(payload, options),
      },
    },
    `/threads/${lead.id}`,
  )

  const card = await screen.findByRole("button", { name: "chart.png" })
  await waitFor(() => expect(card.querySelector("img")).not.toBeNull())

  return {
    chart,
    pinAgain: () => Deferred.doneUnsafe(pinnedAgain, Exit.void),
    endTurn: () => Deferred.doneUnsafe(turnEnds, Exit.void),
    shownOnCard: () => card.querySelector("img")?.getAttribute("src"),
    openThread: () =>
      user.click(
        within(screen.getByRole("list", { name: "Update from Glass" })).getByRole("link", {
          name: new RegExp(working.name),
        }),
      ),
  }
}

it("rereads a Thread's image when its Turn ends, though its Lead's card already followed that Turn", async () => {
  const f = await openLeadShowingChart()
  await f.openThread()
  await waitFor(() => expect(chartShown()).toBe(chartImage("first")))

  f.chart.drawn = "second"
  f.pinAgain()
  await waitFor(() => expect(chartShown()).toBe(chartImage("second")))

  f.chart.drawn = "final"
  f.endTurn()
  await waitFor(() => expect(chartShown()).toBe(chartImage("final")))
})

it("rereads an image its Lead's card showed earlier when the Thread opens after its Turn ended", async () => {
  const f = await openLeadShowingChart()
  await waitFor(() => expect(f.shownOnCard()).toBe(chartImage("first")))

  f.chart.drawn = "final"
  f.endTurn()
  await f.openThread()
  await waitFor(() => expect(chartShown()).toBe(chartImage("final")))
})
