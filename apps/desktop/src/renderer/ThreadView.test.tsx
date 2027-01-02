// @vitest-environment happy-dom
import { RegistryContext } from "@effect/atom-react"
import { createAgent } from "@ui-sdk/react/agent"
import {
  isWaiting,
  type BackgroundTask,
  mentionsIn,
  Thread,
  NeedsYouThread,
  AnswerQuestion,
  DenyRequest,
  AgentMessage,
  AgentStatusesChanged,
  BackgroundReplyPart,
  BackgroundWorkEnded,
  PermissionRequestPart,
  QuestionPart,
  type RequestAnswer,
  type Turn,
  type TurnPart,
  FollowedRepository,
  PartAppended,
  type PageEvent,
  type PageState,
  PageText,
  PartSet,
  QueuedMessagesChanged,
  PullRequestClosed,
  PullRequestMerged,
  PullRequestRef,
  PullRequestStatus,
  ThreadPullRequest,
  KeptThread,
  ThreadsRemoved,
  SetupChanged,
  type SetupRun,
  type TranscriptUpdate,
  type ResumableDestination,
  ThreadError,
  SandboxPlace,
  type SandboxReach,
  SandboxStatus,
  ImageFile,
  StartedByLead,
  SteerPart,
  TextFile,
  TextPart,
  ThinkingPart,
  ToDo,
  toDoMention,
  fileMention,
  ToolCallPart,
  ToolCallStatusSet,
  TranscriptSnapshot,
  StandingBackgrounded,
  StandingIdle,
  StandingSettled,
  StandingWaiting,
  StandingWorking,
  type ThreadStanding,
  type ThreadModelChoice,
  emptyTranscript,
  TurnDone,
  TurnEnded,
  TurnFailed,
  TurnStarted,
  TurnStopped,
  GitHubUnavailable,
  type FeedbackNote,
  threadChanges,
  SavedDescription,
} from "@glass/contracts"
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent, { PointerEventsCheckLevel, type UserEvent } from "@testing-library/user-event"
import {
  DateTime,
  Deferred,
  Effect,
  Equal,
  Exit,
  Hash,
  Queue,
  Stream,
  SubscriptionRef,
} from "effect"
import { Atom, AtomRegistry } from "effect/reactivity"
import type { Window as TestWindow } from "happy-dom"
import { Profiler } from "react"
import { RegistryProvider } from "../../test/registry"
import { afterEach, expect, it, onTestFinished, vi } from "vite-plus/test"
import { findToast } from "../../test/toast"
import {
  idle,
  standingOf,
  turnEvents,
  otherThread,
  otherThreadFields,
  settleThreads,
  thread,
  threadFields,
} from "../../test/thread"
import { modelOption, mount, pastePixel, pixel } from "../../test/threadApp"
import { shownVisualization } from "../../test/visualization"
import {
  type Client,
  combined,
  FakeGitHub,
  hold,
  next,
  passThroughStream,
  recording,
  run,
  seedAgentReview,
  seedFailedRemoval,
  seedSandboxRecord,
  seedThreads,
  seedTranscript,
  type TestBackend,
  VIEWER,
  type HeldCall,
  fakePullRequest,
} from "../../test/testBackend"
import { Gone } from "../../../server/test/desktopTests"
import { BROWSER_PARTITION, PAGE_EVENT_CHANNEL } from "@glass/contracts/desktop"
import { loadHighlighter } from "./lib/highlighter"
import { backendConnectedAtom } from "./backend"
import { steerAtom } from "./threadsArea"
import { useThreadCommands } from "./thread"
import { InBackground } from "./inBackground"
import { threadFileAddress } from "./browserAddress"
import { foundFilesAtom, NamedPathsKey } from "./ThreadFiles"
import { BackgroundToolCalls } from "./toolCalls"
import { PartView } from "./TurnParts"
import { base, diff, seedGreeting } from "../../test/pullRequests"
import { pullRequestFields, pullRequestRef, revision } from "../../test/workspace"
import { openWith } from "../../../server/test/openWith"

const sentAt = DateTime.makeUnsafe("2026-10-26T12:00:00Z")

const turnEnding = (text: string) => (_content: string, element: Element | null) =>
  element?.getAttribute("data-slot") === "trace-title" && element.textContent === text

const seeded = (...events: Parameters<typeof seedTranscript>[1]) =>
  seedTranscript(thread.id, events)

const sending =
  (sent: Array<string>) =>
  ({ message }: { message: string }) =>
    Effect.sync(() => void sent.push(message))

const attachPage = () => {
  const page = document.querySelector("webview")!

  const laidOut = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      return this.matches('[data-slot^="resizable"]') ? new DOMRect() : new DOMRect(0, 0, 800, 600)
    })

  onTestFinished(() => laidOut.mockRestore())

  const loaded: Array<string> = []
  const toPage: Array<PageState> = []
  let reloads = 0

  Object.assign(page, {
    reload: () => {
      reloads++
    },
    loadURL: (url: string) => Promise.resolve(void loaded.push(url)),
    send: (_channel: string, state: PageState) => Promise.resolve(void toPage.push(state)),
    canGoBack: () => false,
    canGoForward: () => false,
  })
  page.dispatchEvent(new Event("dom-ready"))

  return {
    page,
    loaded,
    toPage,
    reloads: () => reloads,
    navigate: (url: string) =>
      page.dispatchEvent(Object.assign(new Event("did-navigate"), { url })),
    fromPage: (event: PageEvent) =>
      page.dispatchEvent(
        Object.assign(new Event("ipc-message"), { channel: PAGE_EVENT_CHANNEL, args: [event] }),
      ),
  }
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it("shows the Thread under Local and its Turn's parts as they stream", async () => {
  const turnId = "turn-1"

  mount({
    seed: seeded(
      TurnStarted.make({
        turnId,
        message: "Run echo",
        images: [],
        context: null,
        feedback: [],
        sentAt,
      }),
      PartSet.make({ turnId, index: 0, part: ThinkingPart.make({ text: "I should " }) }),
      PartAppended.make({ turnId, index: 0, text: "run echo." }),
      PartSet.make({
        turnId,
        index: 1,
        part: ToolCallPart.make({
          toolCallId: "call-1",
          name: "bash",
          inputSummary: "echo hi",
          input: '{ "command": "echo hi" }',
          output: "hi",
          status: "done",
          parentToolCallId: null,
        }),
      }),
      PartSet.make({ turnId, index: 2, part: TextPart.make({ text: "It says hi." }) }),
      TurnEnded.make({
        turnId,
        ended: { at: DateTime.add(sentAt, { seconds: 3 }), ending: TurnDone.make({}) },
      }),
    ),
  })

  const list = await screen.findByRole("navigation", { name: "Threads list" })
  const onLocal = within(list).getByRole("region", { name: "Local" })
  expect(within(onLocal).getByRole("link", { name: thread.name })).toBeTruthy()

  const transcript = await screen.findByRole("region", { name: "Transcript" })
  expect(await within(transcript).findByText("It says hi.")).toBeTruthy()
  expect(within(transcript).getByText("Run echo")).toBeTruthy()
  expect(within(transcript).queryByRole("button", { name: "Thinking" })).toBeNull()

  const user = userEvent.setup()
  await user.click(within(transcript).getByRole("button", { name: "Worked for 3s" }))
  await user.click(
    await within(transcript).findByRole("button", { name: "1 tool call, 1 thought" }),
  )
  const thinking = await within(transcript).findByRole("button", { name: "Thinking" })
  expect(thinking.getAttribute("aria-expanded")).toBe("false")

  await user.click(thinking)
  expect(await within(transcript).findByText("I should run echo.")).toBeTruthy()

  const tool = within(transcript).getByRole("button", { name: "Done: bash echo hi" })
  await user.click(tool)
  expect(await within(transcript).findByText("hi")).toBeTruthy()
})

it("keeps every Visualization with the reply when the agent worked on after showing it", async () => {
  const ended = { at: sentAt, ending: TurnDone.make({}) }

  mount({
    seed: seeded(
      ...turnEvents({
        id: "turn-1",
        message: "Show me",
        context: null,
        sentAt,
        ended,
        parts: [shownVisualization, TextPart.make({ text: "Checking the rest." })],
      }),
      ...turnEvents({
        id: "turn-2",
        message: "",
        context: null,
        sentAt,
        ended,
        parts: [
          call("read", "Read", null),
          ToolCallPart.make({ ...shownVisualization, toolCallId: "show-2" }),
          ThinkingPart.make({ text: "Now explain it." }),
          TextPart.make({ text: "It got faster." }),
        ],
      }),
    ),
  })

  const worked = await screen.findByRole("button", { name: "Worked for 0s" })
  expect(screen.queryByText("Checking the rest.")).toBeNull()
  expect(screen.getAllByTitle("Latency by week")).toHaveLength(2)

  await userEvent.setup().click(worked)
  expect(await screen.findByRole("button", { name: "1 tool call, 1 thought" })).toBeTruthy()
  expect(screen.getAllByTitle("Latency by week")).toHaveLength(2)
})

it("folds a subagent's Visualization under the subagent", async () => {
  const { user } = mount({
    seed: seeded(
      ...turnEvents({
        id: "turn-1",
        message: "Show me",
        context: null,
        sentAt,
        ended: { at: sentAt, ending: TurnDone.make({}) },
        parts: [
          call("agent-1", "Agent", null),
          ToolCallPart.make({ ...shownVisualization, parentToolCallId: "agent-1" }),
          TextPart.make({ text: "It got faster." }),
        ],
      }),
    ),
  })

  const worked = await screen.findByRole("button", { name: "Worked for 0s" })
  expect(screen.queryByTitle("Latency by week")).toBeNull()

  await user.click(worked)
  await user.click(await screen.findByRole("button", { name: /^Done: Subagent agent-1/ }))
  expect(await screen.findByTitle("Latency by week")).toBeTruthy()
})

it("shows a failed Turn's reason", async () => {
  const reason = "The process that runs Threads took too long to answer. Try again."

  mount({
    seed: seeded(
      ...turnEvents({
        id: "turn-1",
        message: "Build it",
        context: null,
        sentAt,
        parts: [],
        ended: { at: DateTime.add(sentAt, { seconds: 3 }), ending: TurnFailed.make({ reason }) },
      }),
    ),
  })

  const transcript = await screen.findByRole("region", { name: "Transcript" })
  const failed = await within(transcript).findByRole("alert")
  expect(failed.textContent).toBe(`Failed after 3s: ${reason}`)
})

it("marks the finished Turn seen once Glass is focused on the Thread's Chat", async () => {
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(false)
  const seen: Array<HeldCall<"MarkTurnSeen">> = []
  const endedAt = DateTime.add(sentAt, { seconds: 3 })

  mount({
    seed: seeded(
      ...turnEvents({
        id: "turn-1",
        message: "Run echo",
        context: null,
        sentAt,
        parts: [TextPart.make({ text: "It says hi." })],
        ended: { at: endedAt, ending: TurnDone.make({}) },
      }),
    ),
    handlers: { MarkTurnSeen: hold(seen) },
  })

  expect(await screen.findByText("It says hi.")).toBeTruthy()
  expect(seen).toEqual([])

  focused.mockReturnValue(true)
  window.dispatchEvent(new Event("focus"))

  const marked = await next(seen)
  expect(marked.payload).toEqual({ threadId: thread.id, endedAt })
  marked.proceed()
  focused.mockRestore()
})

it("lists Settled Threads apart from the ones still going, in a section that starts collapsed", async () => {
  const { user } = mount({ seed: settleThreads([thread.id]) }, "/threads")

  const settled = await screen.findByRole("region", { name: "Settled" })

  expect(within(settled).queryByRole("link")).toBeNull()
  expect(screen.queryByRole("region", { name: "Local" })).toBeNull()

  const toggle = within(settled).getByRole("button", { name: "Settled 1" })
  await user.click(toggle)
  expect(await within(settled).findByRole("link", { name: thread.name })).toBeTruthy()

  await user.click(toggle)
  await waitFor(() => expect(within(settled).queryByRole("link")).toBeNull())

  await user.click(toggle)

  await user.click(
    await within(settled).findByRole("button", { name: `Bring back ${thread.name}` }),
  )

  const local = await screen.findByRole("region", { name: "Local" })
  expect(within(local).getByRole("link", { name: thread.name })).toBeTruthy()
})

const standingsWith = (other: ThreadStanding, own: ThreadStanding = StandingWorking.make({})) => [
  { threadId: thread.id, standing: own },
  { threadId: otherThread.id, standing: other },
]

it("keeps a Thread under Working between its background tasks' Turns, and lists it again once it fails or stops", async () => {
  const done = { ended: { at: sentAt, ending: TurnDone.make({}) }, unseen: true }

  const failed = {
    ended: { at: sentAt, ending: TurnFailed.make({ reason: "Out of tokens" }) },
    unseen: true,
  }

  const standings = Effect.runSync(SubscriptionRef.make(standingsWith(StandingWorking.make({}))))

  const { user } = mount(
    {
      seed: seedThreads([otherThread]),
      handlers: { WatchThreadStandings: () => SubscriptionRef.changes(standings) },
    },
    "/threads",
  )

  const section = await screen.findByRole("region", { name: "Working" })
  expect(within(section).queryByRole("link")).toBeNull()
  expect(screen.queryByRole("region", { name: "Local" })).toBeNull()

  await user.click(within(section).getByRole("button", { name: "Working 2" }))
  const row = await within(section).findByRole("link", { name: otherThread.name })

  await run(
    SubscriptionRef.set(
      standings,
      standingsWith(StandingBackgrounded.make(done), StandingWaiting.make({})),
    ),
  )
  await within(section).findByRole("button", { name: "Working 1" })
  expect(
    within(section).getByRole("link", { name: otherThread.name, description: /Working/ }),
  ).toBe(row)

  await run(SubscriptionRef.set(standings, standingsWith(StandingWorking.make({}))))
  await within(section).findByRole("button", { name: "Working 2" })
  expect(within(section).getByRole("link", { name: otherThread.name })).toBe(row)

  await run(SubscriptionRef.set(standings, standingsWith(StandingBackgrounded.make(failed))))

  const local = await screen.findByRole("region", { name: "Local" })
  expect(
    within(local).getByRole("link", { name: otherThread.name, description: /Failed/ }),
  ).toBeTruthy()

  await run(SubscriptionRef.set(standings, standingsWith(StandingIdle.make(done))))
  expect(
    await within(local).findByRole("link", { name: otherThread.name, description: /Finished/ }),
  ).toBeTruthy()
})

it("offers a retry when standings fail instead of saying there are no Threads", async () => {
  let failed = false

  const { user } = mount({
    handlers: {
      WatchThreadStandings: (payload, options) => {
        if (failed) return passThroughStream(payload, options)

        failed = true

        return Stream.die("Standings dropped")
      },
    },
  })

  const panel = await screen.findByRole("complementary", { name: "Threads panel" })
  await user.click(await within(panel).findByRole("button", { name: "Retry" }))
  expect(await within(panel).findByRole("link", { name: thread.name })).toBeTruthy()
})

it("scrolls the Threads list to the open Thread once, not again as it starts and stops working", async () => {
  const scrolled = vi.spyOn(Element.prototype, "scrollIntoView")
  onTestFinished(() => scrolled.mockRestore())

  const standings = Effect.runSync(SubscriptionRef.make([standingOf(thread, idle)]))

  mount({ handlers: { WatchThreadStandings: () => SubscriptionRef.changes(standings) } })

  const reveals = () =>
    scrolled.mock.contexts.filter((element) => element instanceof HTMLAnchorElement)

  await screen.findByRole("region", { name: "Local" })
  expect(reveals()).toHaveLength(1)

  await run(SubscriptionRef.set(standings, [standingOf(thread, StandingWorking.make({}))]))
  await screen.findByRole("region", { name: "Working" })
  await run(SubscriptionRef.set(standings, [standingOf(thread, idle)]))
  await screen.findByRole("region", { name: "Local" })

  expect(reveals()).toHaveLength(1)
})

it("windows the Local list while retaining the open Thread and keyboard focus", async () => {
  const rows = Array.from(
    { length: 100 },
    (_, index) =>
      new Thread({
        ...threadFields,
        id: "local-" + index,
        name: "Local " + index,
        createdAt: DateTime.subtract(threadFields.createdAt, { minutes: index + 1 }),
      }),
  )

  const { user } = mount({ seed: seedThreads(rows) }, "/threads/local-80")
  const nav = await screen.findByRole("navigation", { name: "Threads list" })
  const viewport = nav.parentElement!
  const list = within(within(nav).getByRole("region", { name: "Local" })).getByRole("list")
  Object.defineProperty(viewport, "clientHeight", { value: 370 })
  vi.spyOn(list, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, -viewport.scrollTop, 240, 7472),
  )
  const links = within(list)
  const focused = links.getByRole("link", { name: "Local 1" })
  focused.focus()
  viewport.scrollTop = 3700
  fireEvent.scroll(viewport)
  const middle = await links.findByRole("link", { name: "Local 49" })
  expect(middle.closest("li")?.getAttribute("aria-posinset")).toBe("51")
  expect(middle.closest("li")?.getAttribute("aria-setsize")).toBe("101")
  expect(links.getAllByRole("link").length).toBeLessThan(25)
  expect(links.getByRole("link", { name: "Local 80" }).getAttribute("aria-current")).toBe("page")
  expect(document.activeElement).toBe(focused)
  await user.tab()
  await user.tab()
  expect(document.activeElement).toBe(links.getByRole("link", { name: "Local 2" }))
})

it("lists the newest 25 Settled Threads and 25 more on each ask, keeping the open one listed", async () => {
  const settled = Array.from(
    { length: 60 },
    (_, index) =>
      new Thread({
        ...threadFields,
        id: `settled-${index}`,
        name: `agent/settled-${index}`,
        createdAt: DateTime.subtract(threadFields.createdAt, { minutes: index }),
      }),
  )

  const open = settled[40]!

  const { user } = mount(
    {
      seed: seedThreads(settled).pipe(Effect.andThen(settleThreads(settled.map(({ id }) => id)))),
    },
    `/threads/${open.id}`,
  )

  const section = await screen.findByRole("region", { name: "Settled" })
  const nav = screen.getByRole("navigation", { name: "Threads list" })
  Object.defineProperty(nav.parentElement!, "clientHeight", { value: 5000 })
  await user.click(within(section).getByRole("button", { name: "Settled 60" }))

  const listed = async () =>
    (await within(section).findAllByRole("link")).map((link) => link.getAttribute("aria-label"))

  expect(await listed()).toEqual([...settled.slice(0, 25), open].map(({ name }) => name))

  await user.click(within(section).getByRole("button", { name: "Show 24 more" }))
  await waitFor(async () => expect(await listed()).toHaveLength(50))

  await user.click(within(section).getByRole("button", { name: "Show 10 more" }))
  await waitFor(async () => expect(await listed()).toHaveLength(60))
  expect(within(section).queryByRole("button", { name: /^Show/ })).toBeNull()
})

it("keeps the Threads list loading until it knows which Threads are Settled", async () => {
  const settledKnown = Deferred.makeUnsafe<void>()

  mount(
    {
      handlers: {
        WatchThreadStandings: () =>
          Stream.fromEffect(
            Deferred.await(settledKnown).pipe(
              Effect.as([
                {
                  threadId: thread.id,
                  standing: StandingSettled.make({ ended: null, unseen: false }),
                },
              ]),
            ),
          ),
      },
    },
    "/threads",
  )

  await screen.findByText("Loading Threads…")
  expect(screen.queryByRole("link", { name: thread.name })).toBeNull()

  Deferred.doneUnsafe(settledKnown, Exit.void)

  expect(await screen.findByRole("region", { name: "Settled" })).toBeTruthy()
  expect(screen.queryByRole("region", { name: "Local" })).toBeNull()
})

it("removes the Settled Threads, then the kept ones once you confirm again", async () => {
  const removals: Array<{ threadIds: ReadonlyArray<string>; force: boolean }> = []

  const { user } = mount(
    {
      seed: seedThreads([otherThread]).pipe(
        Effect.andThen(settleThreads([thread.id, otherThread.id])),
      ),
      handlers: {
        RemoveSettledThreads: ({ threadIds, force }) =>
          Effect.sync(() => {
            removals.push({ threadIds, force })

            return force
              ? new ThreadsRemoved({ removed: threadIds, kept: [] })
              : new ThreadsRemoved({
                  removed: [otherThread.id],
                  kept: [new KeptThread({ thread, reason: "uncommittedChanges" })],
                })
          }),
      },
    },
    "/threads",
  )

  await user.click(await screen.findByRole("button", { name: "Remove Settled Threads" }))
  await user.click(
    within(await screen.findByRole("alertdialog", { name: "Remove 2 Settled Threads?" })).getByRole(
      "button",
      { name: "Remove Threads" },
    ),
  )

  const kept = await screen.findByRole("alertdialog", { name: "Remove 1 kept Thread anyway?" })

  expect(within(kept).getByText("Uncommitted changes")).toBeTruthy()

  await user.click(within(kept).getByRole("button", { name: "Remove anyway" }))

  await waitFor(() =>
    expect(removals).toEqual([
      { threadIds: [thread.id, otherThread.id], force: false },
      { threadIds: [thread.id], force: true },
    ]),
  )
})

it("removes only the selected Settled Threads from the context menu", async () => {
  const removals: Array<HeldCall<"RemoveSettledThreads">> = []

  const rows = Array.from(
    { length: 4 },
    (_, index) =>
      new Thread({
        ...threadFields,
        id: `row-${index}`,
        name: `agent/row-${index}`,
        createdAt: DateTime.subtract(threadFields.createdAt, { minutes: index }),
      }),
  )

  const { user } = mount(
    {
      seed: seedThreads(rows).pipe(Effect.andThen(settleThreads(rows.map(({ id }) => id)))),
      handlers: { RemoveSettledThreads: hold(removals) },
    },
    "/threads",
  )

  const section = await screen.findByRole("region", { name: "Settled" })
  await user.click(within(section).getByRole("button", { name: "Settled 4" }))
  const links = await within(section).findAllByRole("link")
  await user.keyboard("{Control>}")
  await user.click(links[0]!)
  await user.keyboard("{/Control}{Shift>}")
  await user.click(links[2]!)
  await user.keyboard("{/Shift}")
  await user.pointer({ keys: "[MouseRight]", target: links[1]! })
  await user.click(await screen.findByRole("menuitem", { name: "Remove 3 Threads" }))
  await user.click(
    within(await screen.findByRole("alertdialog", { name: "Remove 3 Settled Threads?" })).getByRole(
      "button",
      { name: "Remove Threads" },
    ),
  )
  const removal = await next(removals)
  expect(removal.payload).toEqual({ threadIds: ["row-0", "row-1", "row-2"], force: false })
  removal.answer(
    Effect.succeed(new ThreadsRemoved({ removed: removal.payload.threadIds, kept: [] })),
  )
  await findToast("Removed 3 Settled Threads")
})

it("keeps the removal pending across navigation and only discards selected work", async () => {
  const removals: Array<HeldCall<"RemoveSettledThreads">> = []

  const { user } = mount(
    {
      seed: seedThreads([otherThread]).pipe(
        Effect.andThen(settleThreads([thread.id, otherThread.id])),
      ),
      handlers: { RemoveSettledThreads: hold(removals) },
    },
    "/threads",
  )

  await user.click(await screen.findByRole("button", { name: "Remove Settled Threads" }))
  await user.click(
    within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Remove Threads" }),
  )
  const removal = await next(removals)
  await user.click(screen.getByRole("link", { name: "Inbox" }))
  await screen.findByRole("main", { name: "Inbox" })
  await user.click(screen.getByRole("link", { name: "Threads" }))
  await screen.findByRole("button", { name: "Removing Settled Threads" })
  removal.answer(
    Effect.succeed(
      new ThreadsRemoved({
        removed: [],
        kept: [
          new KeptThread({ thread, reason: "uncommittedChanges" }),
          new KeptThread({ thread: otherThread, reason: "unchecked" }),
        ],
      }),
    ),
  )
  const dialog = within(await screen.findByRole("alertdialog"))
  const confirm = dialog.getByRole<HTMLButtonElement>("button", { name: "Remove anyway" })
  expect(confirm.disabled).toBe(true)
  await user.click(dialog.getByRole("checkbox", { name: otherThread.name }))
  await user.click(confirm)
  const forced = await next(removals)
  expect(forced.payload).toEqual({ threadIds: [otherThread.id], force: true })
  forced.proceed()
  await findToast("Removed 1 Settled Thread")
})

it("shows Settled Threads being removed until they're gone", async () => {
  const removals: Array<HeldCall<"RemoveSettledThreads">> = []

  const { user } = mount(
    {
      seed: settleThreads([thread.id]),
      handlers: { RemoveSettledThreads: hold(removals) },
    },
    "/threads",
  )

  await user.click(await screen.findByRole("button", { name: "Remove Settled Threads" }))
  await user.click(
    within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Remove Threads" }),
  )

  const removal = await next(removals)

  expect(
    (await screen.findByRole<HTMLButtonElement>("button", { name: "Removing Settled Threads" }))
      .disabled,
  ).toBe(true)

  removal.answer(Effect.succeed(new ThreadsRemoved({ removed: [thread.id], kept: [] })))

  await findToast("Removed 1 Settled Thread")
})

it("shows the statuses the Thread's extensions set while no Turn runs, until they clear", async () => {
  const cleared = Deferred.makeUnsafe<void>()

  mount({
    handlers: {
      WatchTranscript: () =>
        Stream.make(
          TranscriptSnapshot.make({
            turns: [],
            queued: [],
            status: null,
            agentStatuses: ["Explore: Trace composer to harness"],
          }),
        ).pipe(
          Stream.concat(
            Stream.fromEffect(
              Deferred.await(cleared).pipe(
                Effect.as(AgentStatusesChanged.make({ agentStatuses: [] })),
              ),
            ),
          ),
        ),
    },
  })

  const statuses = await screen.findByRole("status", { name: "Agent statuses" })
  expect(within(statuses).getByText("Explore: Trace composer to harness")).toBeTruthy()

  Deferred.doneUnsafe(cleared, Exit.void)
  await waitFor(() => expect(screen.queryByRole("status", { name: "Agent statuses" })).toBeNull())
})

it("shows the setup command while it runs, folds it once it finished, and leaves a failure open", async () => {
  const updates = Effect.runSync(Queue.unbounded<TranscriptUpdate>())

  const running: SetupRun = {
    turnId: "setting-up",
    command: "pnpm install",
    startedAt: sentAt,
    output: "one\ntwo\nthree\nfour\nfive",
    ended: null,
  }

  const turn: Turn = { ...runningTurn, id: running.turnId }
  const at = DateTime.add(sentAt, { seconds: 14 })

  const { user } = mount({
    handlers: {
      WatchTranscript: () =>
        Stream.make(
          TranscriptSnapshot.make({ turns: [turn], queued: [], status: null, setup: running }),
        ).pipe(Stream.concat(Stream.fromQueue(updates))),
    },
  })

  const output = await screen.findByLabelText("Setup command output")
  expect(output.textContent).toBe("two\nthree\nfour\nfive")
  expect(screen.queryByText(/Working/)).toBeNull()

  Queue.offerUnsafe(
    updates,
    SetupChanged.make({ setup: { ...running, ended: { at, failure: null } } }),
  )

  const ran = await screen.findByRole("button", { name: "Ran pnpm install 14s" })
  expect(ran.getAttribute("aria-expanded")).toBe("false")
  expect(screen.getByText("Working")).toBeTruthy()
  await user.click(ran)
  expect((await screen.findByLabelText("Setup command output")).textContent).toBe(running.output)

  Queue.offerUnsafe(
    updates,
    SetupChanged.make({
      setup: { ...running, ended: { at, failure: "failed with exit code 1" } },
    }),
  )

  const failed = await screen.findByRole("button", {
    name: "pnpm install failed with exit code 1 14s",
  })

  expect(failed.getAttribute("aria-expanded")).toBe("true")

  Queue.offerUnsafe(
    updates,
    PartSet.make({
      turnId: turn.id,
      index: 0,
      part: ToolCallPart.make({
        toolCallId: "call",
        name: "Bash",
        inputSummary: "ls",
        input: "{}",
        output: "",
        status: "done",
        parentToolCallId: null,
      }),
    }),
  )
  Queue.offerUnsafe(
    updates,
    PartSet.make({ turnId: turn.id, index: 1, part: TextPart.make({ text: "All done" }) }),
  )
  Queue.offerUnsafe(
    updates,
    TurnEnded.make({ turnId: turn.id, ended: { at, ending: TurnDone.make({}) } }),
  )

  await screen.findByRole("button", { name: "Worked for 14s" })
  expect(screen.getByLabelText("Setup command output")).toBeTruthy()
})

it("sends a message with Enter and clears the composer", async () => {
  const sent: Array<string> = []

  const { user } = mount({ handlers: { SendMessage: sending(sent) } })

  const composer = await screen.findByRole("textbox", { name: "Message" })
  await user.type(composer, "Add a test{Shift>}{Enter}{/Shift}for it{Enter}")

  await waitFor(() => expect(sent).toEqual(["Add a test\nfor it"]))
  expect(composer).toHaveProperty("textContent", "")
})

it("keeps what you typed while a refused message was sending, and puts the message back once the composer is empty", async () => {
  const sends: Array<HeldCall<"SendMessage">> = []

  const { user } = mount({ handlers: { SendMessage: hold(sends) } })

  const composer = await screen.findByRole("textbox", { name: "Message" })
  await user.type(composer, "First{Enter}")
  const first = await next(sends)
  await user.type(composer, "Second")

  first.answer(Effect.fail(new ThreadError({ message: "Glass is busy." })))
  await screen.findByText("Glass is busy.")
  expect(composer).toHaveProperty("textContent", "Second")

  await user.type(composer, "{Enter}")
  const second = await next(sends)
  expect(composer).toHaveProperty("textContent", "")
  second.answer(Effect.fail(new ThreadError({ message: "Still busy." })))

  await waitFor(() => expect(composer).toHaveProperty("textContent", "Second"))
})

it("shows a message in the chat as soon as it is sent, keeping the composer focused, and once the transcript has it, only once", async () => {
  const sends: Array<HeldCall<"SendMessage">> = []
  const updates = Effect.runSync(Queue.unbounded<TranscriptUpdate>())

  const { user } = mount({
    handlers: {
      WatchTranscript: () =>
        Stream.concat(
          Stream.make(TranscriptSnapshot.make({ turns: [], queued: [], status: null })),
          Stream.fromQueue(updates),
        ),
      SendMessage: hold(sends),
    },
  })

  const composer = await screen.findByRole("textbox", { name: "Message" })
  await user.type(composer, "Fix the tests{Enter}Also")
  const send = await next(sends)

  const transcript = screen.getByRole("region", { name: "Transcript" })
  expect(within(transcript).getByText("Fix the tests")).toBeTruthy()
  expect(composer).toHaveProperty("textContent", "Also")
  expect(screen.queryByText("Sending…")).toBeNull()

  Queue.offerUnsafe(
    updates,
    TurnStarted.make({
      turnId: send.payload.messageId,
      message: "Fix the tests",
      images: [],
      context: null,
      feedback: [],
      sentAt,
    }),
  )
  send.answer(Effect.void)

  await screen.findByRole("button", { name: "Stop" })
  expect(within(transcript).getAllByText("Fix the tests")).toHaveLength(1)
})

it("shows a message sent offline in the chat, waiting for the connection instead of Working", async () => {
  const { user, registry } = mount()

  const composer = await screen.findByRole("textbox", { name: "Message" })
  act(() => registry.set(backendConnectedAtom, false))
  await user.type(composer, "Fix the tests{Enter}")

  await screen.findByText("Waiting for connection")
  const transcript = screen.getByRole("region", { name: "Transcript" })
  expect(within(transcript).getByText("Fix the tests")).toBeTruthy()
  expect(within(transcript).queryByText(/Working/)).toBeNull()
})

it("shows a Lead's task in a bubble that opens as Markdown, and leaves the user's message whole", async () => {
  const task = "Fix the *greeter*.\n\nRun `pnpm test` before you finish."

  const { user } = mount({
    seed: seeded(
      ...turnEvents({
        ...runningTurn,
        message: task,
        context: StartedByLead.make({ lead: "Work", rules: "" }),
        ended: { at: sentAt, ending: TurnDone.make({}) },
      }),
      ...turnEvents({ ...runningTurn, id: "turn-2", message: "Also\n\nrun `pnpm check`" }),
    ),
  })

  const bubble = await screen.findByRole("button", {
    name: /^From Work\s*Fix the greeter\.$/,
  })

  expect(screen.queryByText(/before you finish/)).toBeNull()
  expect(screen.getByText(/run `pnpm check`/)).toBeTruthy()

  await user.click(bubble)
  const command = await screen.findByText("pnpm test")
  expect(command.tagName).toBe("CODE")

  await user.click(command)
  const arrow = screen.getByRole("button", { name: /^From Work/, expanded: true })

  await user.click(arrow)
  await waitFor(() => expect(screen.queryByText("pnpm test")).toBeNull())
})

it("closes a Lead's task from the Show less row by keyboard, and returns focus to the bubble", async () => {
  const { user } = mount({
    seed: seeded(
      ...turnEvents({
        ...runningTurn,
        message: "Fix the greeter.\n\nRun the tests before you finish.",
        context: StartedByLead.make({ lead: "Work", rules: "" }),
        ended: { at: sentAt, ending: TurnDone.make({}) },
      }),
    ),
  })

  const bubble = await screen.findByRole("button", { name: /^From Work/ })
  await user.click(bubble)
  await screen.findByText(/before you finish/)

  await user.tab()
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Show less" }))

  await user.keyboard("{Enter}")
  await waitFor(() => expect(screen.queryByText(/before you finish/)).toBeNull())
  expect(bubble.getAttribute("aria-expanded")).toBe("false")
  expect(document.activeElement).toBe(bubble)
})

it("names the Lead that started the Thread as it's called now", async () => {
  const lead = new Thread({
    ...otherThreadFields,
    name: "Desktop",
    lead: { mark: "gem", color: "violet" },
  })

  const started = new Thread({ ...threadFields, id: "started-1", startedBy: lead.id })

  mount(
    {
      seed: Effect.andThen(
        seedThreads([lead, started]),
        seedTranscript(
          started.id,
          turnEvents({
            ...runningTurn,
            message: "Fix the greeter.",
            context: StartedByLead.make({ lead: "Work", rules: "" }),
          }),
        ),
      ),
    },
    `/threads/${started.id}`,
  )

  expect(await screen.findByRole("button", { name: /^From Desktop/ })).toBeTruthy()
})

it("folds a Steer from a Lead under who sent it", async () => {
  mount({
    seed: seeded(
      ...turnEvents({
        ...runningTurn,
        parts: [
          SteerPart.make({
            message: "Use tabs.\n\nThe linter wants them.",
            images: [],
            context: AgentMessage.make({ sender: "Work" }),
          }),
        ],
      }),
    ),
  })

  expect(
    await screen.findByRole("button", { name: /^Steered · From Work\s*· Use tabs\.$/ }),
  ).toBeTruthy()
  expect(screen.queryByText(/The linter wants them/)).toBeNull()
})

it("shows a Steer waiting for the agent until its Turn takes it in", async () => {
  const updates = Effect.runSync(Queue.unbounded<TranscriptUpdate>())

  const { user } = mount({
    handlers: {
      WatchTranscript: () => Stream.concat(running(), Stream.fromQueue(updates)),
      Steer: () => Effect.void,
    },
  })

  const composer = await screen.findByRole("textbox", { name: "Message" })
  await screen.findByRole("button", { name: "Stop" })
  await user.type(composer, "Use tabs{Meta>}{Enter}{/Meta}")
  expect(await screen.findByText("Waiting for the agent")).toBeTruthy()

  Queue.offerUnsafe(
    updates,
    PartSet.make({
      turnId: runningTurn.id,
      index: runningTurn.parts.length,
      part: SteerPart.make({ message: "Use tabs", images: [], context: null }),
    }),
  )

  await screen.findByText("Steered")
  expect(screen.queryByText("Waiting for the agent")).toBeNull()
  expect(screen.getAllByText("Use tabs")).toHaveLength(1)
})

it("keeps a message Steered into an idle Thread in the chat until its Turn starts", async () => {
  const steers: Array<HeldCall<"Steer">> = []
  const updates = Effect.runSync(Queue.unbounded<TranscriptUpdate>())
  const ended = { ...runningTurn, ended: { at: sentAt, ending: TurnDone.make({}) } }

  const { user, registry } = mount({
    handlers: {
      WatchTranscript: () =>
        Stream.concat(
          Stream.make(TranscriptSnapshot.make({ turns: [ended], queued: [], status: null })),
          Stream.fromQueue(updates),
        ),
      Steer: hold(steers),
    },
  })

  const composer = await screen.findByRole("textbox", { name: "Message" })
  await user.type(composer, "Use tabs{Meta>}{Enter}{/Meta}")
  const steer = await next(steers)
  steer.answer(Effect.void)
  await waitFor(() => expect(registry.get(steerAtom(thread.id)).waiting).toBe(false))
  expect(screen.getAllByText("Use tabs")).toHaveLength(1)

  Queue.offerUnsafe(
    updates,
    TurnStarted.make({
      turnId: "steered-turn",
      message: "Use tabs",
      images: [],
      context: null,
      feedback: [],
      sentAt,
    }),
  )

  await screen.findByRole("button", { name: "Stop" })
  expect(screen.getAllByText("Use tabs")).toHaveLength(1)
})

it("keeps a Steer on screen when its Turn ends before the reply, until the Turn it starts instead", async () => {
  const steers: Array<HeldCall<"Steer">> = []
  const updates = Effect.runSync(Queue.unbounded<TranscriptUpdate>())

  const { user, registry } = mount({
    handlers: {
      WatchTranscript: () => Stream.concat(running(), Stream.fromQueue(updates)),
      Steer: hold(steers),
    },
  })

  const composer = await screen.findByRole("textbox", { name: "Message" })
  await screen.findByRole("button", { name: "Stop" })
  await user.type(composer, "Use tabs{Meta>}{Enter}{/Meta}")
  const steer = await next(steers)

  Queue.offerUnsafe(
    updates,
    TurnEnded.make({ turnId: runningTurn.id, ended: { at: sentAt, ending: TurnDone.make({}) } }),
  )
  await waitFor(() => expect(screen.queryByRole("button", { name: "Stop" })).toBeNull())
  steer.answer(Effect.void)
  await waitFor(() => expect(registry.get(steerAtom(thread.id)).waiting).toBe(false))
  expect(screen.getAllByText("Use tabs")).toHaveLength(1)

  Queue.offerUnsafe(
    updates,
    TurnStarted.make({
      turnId: "steered-turn",
      message: "Use tabs",
      images: [],
      context: null,
      feedback: [],
      sentAt,
    }),
  )

  await screen.findByRole("button", { name: "Stop" })
  expect(screen.getAllByText("Use tabs")).toHaveLength(1)
})

it("puts a Steer the agent refused back above what was typed since", async () => {
  const steers: Array<HeldCall<"Steer">> = []
  const { user } = mount({ handlers: { WatchTranscript: () => running(), Steer: hold(steers) } })

  const composer = await screen.findByRole("textbox", { name: "Message" })
  await screen.findByRole("button", { name: "Stop" })
  await user.type(composer, "Use tabs{Meta>}{Enter}{/Meta}Then")
  const steer = await next(steers)
  steer.answer(Effect.fail(new ThreadError({ message: "Glass is busy." })))

  await waitFor(() =>
    expect(
      Array.from(composer.querySelectorAll("p"), (line) => line.textContent).slice(-2),
    ).toEqual(["Use tabs", "Then"]),
  )
  expect(screen.queryByText("Waiting for the agent")).toBeNull()
})

it("Steers the next Queued message with ⌘Enter in an empty composer, showing it once until the agent takes it", async () => {
  const updates = Effect.runSync(Queue.unbounded<TranscriptUpdate>())
  const sends: Array<HeldCall<"SendQueuedMessage">> = []

  const { user } = mount({
    handlers: {
      WatchTranscript: () =>
        Stream.concat(
          running([
            { id: "queued-1", message: "Use tabs" },
            { id: "queued-2", message: "Then docs" },
          ]),
          Stream.fromQueue(updates),
        ),
      SendQueuedMessage: hold(sends),
    },
  })

  const queue = await screen.findByRole("region", { name: "Queued messages" })
  expect(within(queue).getByRole("button", { name: "Steer: Then docs" })).toBeTruthy()
  await user.click(screen.getByRole("textbox", { name: "Message" }))
  await user.keyboard("{Meta>}{Enter}{/Meta}")
  const send = await next(sends)

  expect(await screen.findByText("Waiting for the agent")).toBeTruthy()
  expect(screen.getAllByText("Use tabs")).toHaveLength(1)
  expect(within(queue).queryByText("Use tabs")).toBeNull()

  send.answer(Effect.void)
  Queue.offerUnsafe(
    updates,
    PartSet.make({
      turnId: runningTurn.id,
      index: runningTurn.parts.length,
      part: SteerPart.make({ message: "Use tabs", images: [], context: null }),
    }),
  )

  await screen.findByText("Steered")
  expect(screen.queryByText("Waiting for the agent")).toBeNull()
})

it("clears a Steered Queued message once it arrives, though another with its text was canceled meanwhile", async () => {
  const updates = Effect.runSync(Queue.unbounded<TranscriptUpdate>())

  const { user } = mount({
    handlers: {
      WatchTranscript: () =>
        Stream.concat(
          running([
            { id: "queued-1", message: "Use tabs" },
            { id: "queued-2", message: "Use tabs" },
          ]),
          Stream.fromQueue(updates),
        ),
      SendQueuedMessage: () => Effect.void,
    },
  })

  const [first] = await screen.findAllByRole("button", { name: "Steer: Use tabs" })
  await user.click(first!)
  await screen.findByText("Waiting for the agent")

  Queue.offerUnsafe(updates, QueuedMessagesChanged.make({ queued: [] }))
  await waitFor(() => expect(screen.queryByRole("region", { name: "Queued messages" })).toBeNull())
  expect(screen.getByText("Waiting for the agent")).toBeTruthy()

  Queue.offerUnsafe(
    updates,
    PartSet.make({
      turnId: runningTurn.id,
      index: runningTurn.parts.length,
      part: SteerPart.make({ message: "Use tabs", images: [], context: null }),
    }),
  )

  await screen.findByText("Steered")
  expect(screen.queryByText("Waiting for the agent")).toBeNull()
})

it("lists a message sent during a Turn as Queued before the backend has it", async () => {
  const sends: Array<HeldCall<"SendMessage">> = []

  const { user } = mount({
    handlers: { WatchTranscript: () => running(), SendMessage: hold(sends) },
  })

  const composer = await screen.findByRole("textbox", { name: "Message" })
  await screen.findByRole("button", { name: "Stop" })
  await user.type(composer, "Then add docs{Enter}")
  await next(sends)

  const queue = screen.getByRole("region", { name: "Queued messages" })
  expect(within(queue).getByText("Then add docs")).toBeTruthy()
  expect(within(queue).queryByRole("button")).toBeNull()
})

it("opens a Follow-up Thread and keeps it out of the Threads list", async () => {
  const reviewThread = new Thread({
    ...threadFields,
    id: "review-agent",
    name: "agent/review-hare",
    forReview: true,
  })

  mount(
    {
      seed: Effect.andThen(
        seedThreads([reviewThread]),
        seedAgentReview(pullRequestRef, {
          revision,
          writtenAt: sentAt,
          markdown: "Looks good.",
          hotspots: [],
          lowAttention: [],
          threadId: reviewThread.id,
        }),
      ),
    },
    "/threads/review-agent",
  )

  expect(await screen.findByRole("heading", { name: reviewThread.name })).toBeTruthy()
  expect(await screen.findByRole("link", { name: thread.name })).toBeTruthy()
  expect(
    screen.queryByText("This Thread is gone. Pick another Thread or start a new one."),
  ).toBeNull()
  expect(screen.queryByRole("link", { name: reviewThread.name })).toBeNull()
})

const pullRequestUrl = "https://github.com/octo-org/hello-world/pull/42"

const filedPullRequest = seeded(
  ...turnEvents({
    id: "turn-1",
    message: "File the PR",
    context: null,
    sentAt,
    parts: [TextPart.make({ text: `I filed the PR: ${pullRequestUrl}` })],
    ended: { at: sentAt, ending: TurnDone.make({}) },
  }),
)

it("opens a PR the agent links to in a pane beside the chat, with its comments, its diffs and its review", async () => {
  const { user } = mount({
    seed: Effect.andThen(
      Effect.map(seedGreeting(), (greeting) =>
        greeting.addComment({ author: "hubot", bodyHtml: "<p>Ship it after the rename.</p>" }),
      ),
      filedPullRequest,
    ),
  })

  const link = await screen.findByRole("link", { name: pullRequestUrl })
  const threadHash = window.location.hash
  await user.click(link)

  const pane = await screen.findByRole("tabpanel", { name: /^#\d+$/ })
  expect(await within(pane).findByText("Greet the world")).toBeTruthy()
  expect(window.location.hash).toBe(threadHash)
  expect(within(pane).getByText("Ship it after the rename.")).toBeTruthy()

  await user.click(within(pane).getByRole("tab", { name: "Code" }))
  expect(await within(pane).findByRole("button", { name: "Hide greet.ts" })).toBeTruthy()

  await user.click(within(pane).getByRole("button", { name: "Open review" }))

  await waitFor(() => expect(window.location.hash).toBe("#/reviews/octo-org/hello-world/42"))
})

it("collapses and expands every file on a PR pane's Code tab, and still folds single files", async () => {
  mount({
    seed: Effect.andThen(
      Effect.map(seedGreeting(), (greeting) =>
        greeting.push(diff("h2", ["greet.ts", "farewell.ts"])),
      ),
      filedPullRequest,
    ),
  })

  const user = userEvent.setup({ pointerEventsCheck: PointerEventsCheckLevel.Never })
  await user.click(await screen.findByRole("link", { name: pullRequestUrl }))
  const pane = within(await screen.findByRole("tabpanel", { name: /^#\d+$/ }))
  await user.click(await pane.findByRole("tab", { name: "Code" }))
  await pane.findByRole("button", { name: "Hide greet.ts" })

  await user.click(pane.getByRole("button", { name: "Collapse all files" }))
  await pane.findByRole("button", { name: "Show greet.ts" })
  await user.click(await pane.findByRole("button", { name: "Show farewell.ts" }))
  await pane.findByRole("button", { name: "Hide farewell.ts" })
  expect(pane.getByRole("button", { name: "Show greet.ts" })).toBeTruthy()

  await user.click(pane.getByRole("tab", { name: "Summary" }))
  expect(pane.queryByRole("button", { name: "Expand all files" })).toBeNull()
  await user.click(pane.getByRole("tab", { name: "Code" }))
  await pane.findByRole("button", { name: "Hide farewell.ts" })
  expect(pane.getByRole("button", { name: "Show greet.ts" })).toBeTruthy()

  await user.click(pane.getByRole("button", { name: "Expand all files" }))
  await pane.findByRole("button", { name: "Hide greet.ts" })
  await user.click(await pane.findByRole("button", { name: "Hide farewell.ts" }))
  await pane.findByRole("button", { name: "Show farewell.ts" })
  expect(pane.getByRole("button", { name: "Hide greet.ts" })).toBeTruthy()
  expect(pane.getByRole("button", { name: "Collapse all files" })).toBeTruthy()
})

it("attaches a PR comment or review to the message, keeping what is written there, and sends nothing", async () => {
  const sent: Array<string> = []

  const { user } = mount({
    seed: Effect.andThen(
      Effect.map(seedGreeting(), (greeting) => {
        greeting.addComment({
          author: "hubot",
          bodyHtml: "<p>Ship it after the rename.</p>",
        })

        greeting.addReview({
          author: "monalisa",
          state: "CHANGES_REQUESTED",
          bodyHtml: "<p>Greet by name.</p>",
        })

        greeting.addReview({ author: "alice", state: "APPROVED", bodyHtml: "<p>Nice.</p>" })
        greeting.addReview({ author: "bob", state: "APPROVED" })
      }),
      filedPullRequest,
    ),
    handlers: { SendMessage: ({ message }) => Effect.sync(() => void sent.push(message)) },
  })

  const box = await screen.findByRole("textbox", { name: "Message" })
  await user.type(box, "Before you merge")
  await user.click(await screen.findByRole("link", { name: pullRequestUrl }))
  const pane = await screen.findByRole("tabpanel", { name: /^#\d+$/ })
  await within(pane).findByText("Ship it after the rename.")

  const named = (name: RegExp) =>
    within(pane)
      .getAllByRole("button", { name })
      .map((button) => button.getAttribute("aria-label"))

  expect(named(/^Add to chat/)).toEqual([
    "Add to chat: hubot's comment",
    "Add to chat: monalisa's review",
    "Add to chat: alice's review",
  ])

  expect(named(/^Fix/)).toEqual(["Fix: monalisa's review"])

  await user.click(within(pane).getByRole("button", { name: "Add to chat: hubot's comment" }))
  const chip = "Comment by hubot: Ship it after the rename."
  await within(box).findByRole("button", { name: chip })
  await waitFor(() => expect(document.activeElement).toBe(box))

  await user.click(within(pane).getByRole("button", { name: "Fix: monalisa's review" }))
  await within(box).findByRole("button", { name: "Comment by monalisa: Greet by name." })

  await user.click(within(box).getByRole("button", { name: chip }))
  await user.click(await screen.findByRole("button", { name: "Remove" }))
  await waitFor(() => expect(within(box).queryByRole("button", { name: chip })).toBeNull())
  expect(sent).toEqual([])

  await waitFor(() => expect(document.activeElement).toBe(box))
  await user.keyboard("{Enter}")
  await waitFor(() => expect(sent).toHaveLength(1))
  expect(sent[0]).toMatch(/^Before you merge\s+Check \[Comment\]\S+ against the code\./)

  expect(mentionsIn(sent[0]!)).toMatchObject([
    {
      kind: "comment",
      quoted: {
        pullRequest: pullRequestRef,
        place: null,
        comments: [{ author: "monalisa", text: "Greet by name." }],
      },
    },
  ])
})

const comment = (words: string) => [{ author: "hubot", bodyHtml: `<p>${words}</p>` }]

it("lists line, outdated and resolved Review threads among a PR's comments, and resolves one", async () => {
  const { user, call } = mount({
    seed: Effect.andThen(
      Effect.map(seedGreeting(), (greeting) => {
        greeting.addReviewThread({ path: "greet.ts", line: 2, comments: comment("First") })
        greeting.addComment({ author: "hubot", bodyHtml: "<p>Second</p>" })

        const outdated = greeting.addReviewThread({
          path: "greet.ts",
          line: 3,
          comments: comment("Third"),
        })

        greeting.push({ outdatedReviewThreads: [outdated.id] })
        greeting.addReviewThread({
          path: "greet.ts",
          line: 1,
          resolved: true,
          comments: comment("Fourth"),
        })
      }),
      filedPullRequest,
    ),
  })

  await user.click(await screen.findByRole("link", { name: pullRequestUrl }))
  const pane = within(await screen.findByRole("tabpanel", { name: /^#\d+$/ }))
  const heading = await pane.findByRole("heading", { name: "Comments and Reviews" })
  const entries = within(heading.parentElement!).getAllByRole("listitem")

  expect(
    entries.map((entry) => /First|Second|Third|Resolved/.exec(entry.textContent)?.[0]),
  ).toEqual(["First", "Second", "Third", "Resolved"])
  expect(within(entries[0]!).getByText("greet.ts line +2")).toBeTruthy()
  expect(within(entries[2]!).getByText("greet.ts line 3")).toBeTruthy()
  expect(within(entries[2]!).getByText("Outdated")).toBeTruthy()

  await user.click(
    within(entries[3]!).getByRole("button", { name: /^Resolved Review thread on greet.ts line/ }),
  )
  expect(await pane.findByText("Fourth")).toBeTruthy()

  await user.click(pane.getByRole("button", { name: "Resolve Review thread on greet.ts line +2" }))
  await pane.findByRole("button", { name: "Unresolve Review thread on greet.ts line +2" })
  expect((await call(() => fakePullRequest())).reviewThreads[0]!.resolved).toBe(true)
})

const seedQuestion = Effect.andThen(
  Effect.map(seedGreeting(), (greeting) => {
    greeting.addReviewThread({
      path: "greet.ts",
      line: 2,
      comments: comment("Why there?"),
    })
  }),
  filedPullRequest,
)

const replyBox = { name: "Reply to Review thread on greet.ts line +2" }

it("attaches a whole Review thread to the message, with the Reply just published, and offers no Fix once resolved", async () => {
  const { user } = mount({
    seed: Effect.andThen(
      Effect.map(seedGreeting(), (greeting) => {
        greeting.addReviewThread({ path: "greet.ts", line: 2, comments: comment("Why there?") })

        const outdated = greeting.addReviewThread({
          path: "greet.ts",
          line: 3,
          comments: comment("Too long"),
        })

        greeting.push({ outdatedReviewThreads: [outdated.id] })
        greeting.addReviewThread({ path: "greet.ts", comments: comment("Split it") })
        greeting.addReviewThread({ path: "greet.ts", line: 1, comments: comment(" ") })
      }),
      filedPullRequest,
    ),
  })

  const box = await screen.findByRole("textbox", { name: "Message" })
  await user.click(await screen.findByRole("link", { name: pullRequestUrl }))
  await user.type(await screen.findByRole("textbox", replyBox), "On purpose")
  await user.click(
    within(screen.getByRole("textbox", replyBox).closest("form")!).getByRole("button", {
      name: "Reply",
    }),
  )
  await screen.findByText("Published")

  expect(
    screen
      .getAllByRole("button", { name: /^Add to chat/ })
      .map((button) => button.getAttribute("aria-label")),
  ).toEqual([
    "Add to chat: Review thread on greet.ts line +2",
    "Add to chat: Review thread on greet.ts line 3",
    "Add to chat: Review thread on greet.ts (whole file)",
  ])

  const add = async (name: string, text: string) => {
    await user.click(screen.getByRole("button", { name }))
    await within(box).findByRole("button", { name: `Comment by hubot: ${text}` })
  }

  await add("Fix: Review thread on greet.ts line +2", "Why there?")
  await add("Add to chat: Review thread on greet.ts line 3", "Too long")
  await add("Add to chat: Review thread on greet.ts (whole file)", "Split it")

  await user.click(
    screen.getByRole("button", { name: "Resolve Review thread on greet.ts line +2" }),
  )
  await screen.findByRole("button", { name: "Unresolve Review thread on greet.ts line +2" })
  expect(
    screen.queryByRole("button", { name: "Fix: Review thread on greet.ts line +2" }),
  ).toBeNull()
  await user.click(
    screen.getByRole("button", { name: "Add to chat: Review thread on greet.ts line +2" }),
  )

  await user.click(box)
  await user.keyboard("{Control>}a{/Control}")
  const clipboardData = new DataTransfer()
  fireEvent.copy(box, { clipboardData })

  const quoted = Array.from(
    clipboardData.getData("text/html").matchAll(/data-message-link="([^"]+)"/g),
    ([, link]) => mentionsIn(link!)[0],
  )

  const reply = [
    { author: "hubot", text: "Why there?" },
    { author: VIEWER.login, text: "On purpose" },
  ]

  const onLine = { place: { path: "greet.ts", line: 2, lineIn: "new" }, comments: reply }

  expect(quoted).toMatchObject([
    { quoted: onLine },
    { quoted: { place: { path: "greet.ts", line: 3, lineIn: "outdated" } } },
    { quoted: { place: { path: "greet.ts", line: null } } },
    { quoted: onLine },
  ])
})

it("keeps a half-written Reply when the PR pane reloads, now or long after it was closed", async () => {
  const loads: Array<HeldCall<"LoadPullRequest">> = []

  const { user } = mount({ seed: seedQuestion, handlers: { LoadPullRequest: hold(loads) } })

  await user.click(await screen.findByRole("link", { name: pullRequestUrl }))
  ;(await next(loads)).proceed()
  await user.type(await screen.findByRole("textbox", replyBox), "Because")

  await user.click(screen.getByRole("button", { name: "Reload" }))
  const failed = await next(loads)
  failed.answer(Effect.fail(new GitHubUnavailable({ message: "Offline" })))
  await waitFor(() =>
    expect(screen.getByRole("textbox", replyBox)).toHaveProperty("readOnly", false),
  )
  await user.type(screen.getByRole("textbox", replyBox), " it")

  await user.click(screen.getByRole("button", { name: "Reload" }))
  ;(await next(loads)).proceed()
  await waitFor(() =>
    expect(screen.getByRole("textbox", replyBox)).toHaveProperty("readOnly", false),
  )
  await user.type(screen.getByRole("textbox", replyBox), " reads")
  expect(screen.getByRole("textbox", replyBox)).toHaveProperty("value", "Because it reads")

  await user.click(screen.getByRole("button", { name: "Close #42" }))
  passTenMinutes()

  await user.click(await screen.findByRole("link", { name: pullRequestUrl }))
  ;(await next(loads)).proceed()
  expect(await screen.findByRole("textbox", replyBox)).toHaveProperty("value", "Because it reads")
})

it("waits for a Reply being sent before the PR pane reloads, and sends it once", async () => {
  const loads: Array<HeldCall<"LoadPullRequest">> = []
  const replies: Array<HeldCall<"ReplyToReviewThread">> = []

  const { user, call } = mount({
    seed: seedQuestion,
    handlers: { LoadPullRequest: hold(loads), ReplyToReviewThread: hold(replies) },
  })

  await user.click(await screen.findByRole("link", { name: pullRequestUrl }))
  ;(await next(loads)).proceed()
  await user.type(await screen.findByRole("textbox", replyBox), "On purpose")
  await user.click(screen.getByRole("button", { name: "Reply" }))
  const reply = await next(replies)

  await user.click(screen.getByRole("button", { name: "Reload" }))
  expect(loads).toHaveLength(0)
  reply.proceed()
  ;(await next(loads)).proceed()

  await waitFor(() => expect(screen.queryByText("Published")).toBeNull())
  expect(screen.getAllByText("On purpose")).toHaveLength(1)
  expect(screen.getByRole("textbox", replyBox)).toHaveProperty("value", "")
  expect(replies).toHaveLength(0)
  expect((await call(() => fakePullRequest())).reviewThreads[0]!.comments).toHaveLength(2)
})

const passTenMinutes = () => {
  const realNow = Date.now.bind(Date)
  const now = vi.spyOn(Date, "now").mockImplementation(() => realNow() + 10 * 60_000)
  onTestFinished(() => now.mockRestore())
}

const conflicting = new PullRequestStatus({
  state: "open",
  approval: null,
  reviewers: [],
  checks: [],
  mergeable: "conflicting",
  mergeAction: null,
  mergeUnderWay: null,
})

it("stops watching a PR's status behind another tab, and still shows the last one on return", async () => {
  let watching = 0
  let watches = 0

  const { user } = mount({
    seed: Effect.andThen(seedGreeting(), filedPullRequest),
    handlers: {
      WatchPullRequestStatus: () =>
        Stream.unwrap(
          Effect.sync(() => {
            watching += 1
            watches += 1

            return watches === 1
              ? Stream.make({ status: conflicting, changed: true }).pipe(
                  Stream.concat(Stream.never),
                )
              : Stream.never
          }),
        ).pipe(
          Stream.ensuring(
            Effect.sync(() => {
              watching -= 1
            }),
          ),
        ),
    },
  })

  await user.click(await screen.findByRole("link", { name: pullRequestUrl }))
  const pane = await screen.findByRole("tabpanel", { name: "#42" })
  await within(pane).findByText("Conflicts")
  expect(
    within(pane).getByRole("button", { name: "Reload", description: /Changed on GitHub/ }),
  ).toBeTruthy()
  expect(watching).toBe(1)

  await user.click(screen.getByRole("button", { name: "New tab" }))
  await waitFor(() => expect(watching).toBe(0))

  await user.click(screen.getByRole("tab", { name: "#42" }))
  await waitFor(() => expect(watching).toBe(1))
  expect(within(screen.getByRole("tabpanel", { name: "#42" })).getByText("Conflicts")).toBeTruthy()
})

it("shows in the pane that auto-merge is on, where Merge would be missing without a reason", async () => {
  const { user } = mount({
    seed: Effect.andThen(seedGreeting(), filedPullRequest),
    handlers: {
      WatchPullRequestStatus: () =>
        Stream.concat(
          Stream.make({
            status: new PullRequestStatus({
              state: "open",
              approval: null,
              reviewers: [],
              checks: [],
              mergeable: "mergeable",
              mergeAction: null,
              mergeUnderWay: "auto-merge",
            }),
            changed: false,
          }),
          Stream.never,
        ),
    },
  })

  await user.click(await screen.findByRole("link", { name: pullRequestUrl }))
  const pane = await screen.findByRole("tabpanel", { name: "#42" })

  expect(await within(pane).findByText("Auto-merge on")).toBeTruthy()
  expect(within(pane).queryByRole("button", { name: /^merge/i })).toBeNull()
})

it("shows the PR as merged after merging it from the pane", async () => {
  const { user } = mount({
    seed: Effect.andThen(seedGreeting({ mergeMethods: ["SQUASH"] }), filedPullRequest),
  })

  await user.click(await screen.findByRole("link", { name: pullRequestUrl }))
  const pane = await screen.findByRole("tabpanel", { name: /^#\d+$/ })
  expect(await within(pane).findByText("No conflicts")).toBeTruthy()
  await user.click(within(pane).getByRole("button", { name: "Merge" }))

  await waitFor(() => expect(within(pane).queryByText("No conflicts")).toBeNull())
  expect(within(pane).getByText("Greet the world")).toBeTruthy()
  await screen.findByRole("tab", { name: "#42", description: /merged$/ })
})

it("edits the PR's description from the pane, keeping the text while you look at the code", async () => {
  const { user, call } = mount({
    seed: Effect.andThen(
      seedGreeting({ body: "Says hello.", bodyHtml: "<p>Says hello.</p>" }),
      filedPullRequest,
    ),
  })

  await user.click(await screen.findByRole("link", { name: pullRequestUrl }))
  const pane = within(await screen.findByRole("tabpanel", { name: /^#\d+$/ }))
  await user.click(await pane.findByRole("button", { name: "Edit description" }))
  const field = pane.getByRole<HTMLTextAreaElement>("textbox", { name: "Description" })
  expect(field.value).toBe("Says hello.")
  await user.clear(field)
  await user.type(field, "Mine")

  await user.click(pane.getByRole("tab", { name: "Code" }))
  await user.click(pane.getByRole("tab", { name: "Summary" }))
  expect(pane.getByRole("textbox", { name: "Description" })).toHaveProperty("value", "Mine")

  const pullRequest = await call(() => fakePullRequest())
  pullRequest.describe("Theirs")
  await user.click(pane.getByRole("button", { name: /^Save/ }))
  await pane.findByText(/^The description changed on GitHub/)
  expect(pane.getByText("Theirs")).toBeTruthy()
  expect(pullRequest.body).toBe("Theirs")

  await user.click(pane.getByRole("button", { name: "Replace it" }))
  await waitFor(() => expect(pane.queryByRole("textbox", { name: "Description" })).toBeNull())
  expect(pane.getByText("Mine")).toBeTruthy()
  expect(pullRequest.body).toBe("Mine")
})

it("shows a saved description until the reload brings GitHub's, even one changed in the same second", async () => {
  const loads: Array<HeldCall<"LoadPullRequest">> = []

  const { user, call } = mount({
    seed: Effect.andThen(seedGreeting({ body: "Old", bodyHtml: "<p>Old</p>" }), filedPullRequest),
    handlers: { LoadPullRequest: hold(loads) },
  })

  await user.click(await screen.findByRole("link", { name: pullRequestUrl }))
  const pane = within(await screen.findByRole("tabpanel", { name: /^#\d+$/ }))
  const firstLoad = await next(loads)
  firstLoad.proceed()
  await user.click(await pane.findByRole("button", { name: "Edit description" }))
  const field = pane.getByRole("textbox", { name: "Description" })
  await user.clear(field)
  await user.type(field, "New")
  await user.click(pane.getByRole("button", { name: /^Save/ }))

  const reload = await next(loads)
  expect(await pane.findByText("New")).toBeTruthy()
  expect(pane.queryByText("Old")).toBeNull()

  const pullRequest = await call(() => fakePullRequest())
  pullRequest.body = "Theirs"
  pullRequest.bodyHtml = "<p>Theirs</p>"
  reload.proceed()

  expect(await pane.findByText("Theirs")).toBeTruthy()
})

it("shows a description saved in the same second the PR last changed", async () => {
  const loads: Array<HeldCall<"LoadPullRequest">> = []
  const updatedAt = "2026-12-26T12:00:00Z"

  const { user } = mount({
    seed: Effect.andThen(
      seedGreeting({ body: "Old", bodyHtml: "<p>Old</p>", updatedAt }),
      filedPullRequest,
    ),
    handlers: {
      LoadPullRequest: hold(loads),
      UpdatePullRequestDescription: ({ description }) =>
        Effect.succeed(
          new SavedDescription({
            description,
            descriptionHtml: `<p>${description}</p>`,
            updatedAt: DateTime.makeUnsafe(updatedAt),
          }),
        ),
    },
  })

  await user.click(await screen.findByRole("link", { name: pullRequestUrl }))
  const pane = within(await screen.findByRole("tabpanel", { name: /^#\d+$/ }))
  const firstLoad = await next(loads)
  firstLoad.proceed()
  await user.click(await pane.findByRole("button", { name: "Edit description" }))
  const field = pane.getByRole("textbox", { name: "Description" })
  await user.clear(field)
  await user.type(field, "New")
  await user.click(pane.getByRole("button", { name: /^Save/ }))

  await next(loads)
  expect(await pane.findByText("New")).toBeTruthy()
  expect(pane.queryByText("Old")).toBeNull()
})

it("offers no description edit when GitHub wouldn't let you", async () => {
  const { user } = mount({
    seed: Effect.andThen(seedGreeting({ viewerCanUpdate: false }), filedPullRequest),
  })

  await user.click(await screen.findByRole("link", { name: pullRequestUrl }))
  const pane = within(await screen.findByRole("tabpanel", { name: /^#\d+$/ }))
  await pane.findByText("No description provided.")
  expect(pane.queryByRole("button", { name: "Edit description" })).toBeNull()
})

it("reloads the pane's PR after a stale merge while Reviews still has the PR open", async () => {
  const { user, call } = mount({
    seed: Effect.andThen(seedGreeting({ mergeMethods: ["SQUASH"] }), filedPullRequest),
  })

  const link = await screen.findByRole("link", { name: pullRequestUrl })
  const threadHash = window.location.hash
  await user.click(link)
  const firstPane = await screen.findByRole("tabpanel", { name: /^#\d+$/ })
  await user.click(await within(firstPane).findByRole("button", { name: "Open review" }))
  await waitFor(() => expect(window.location.hash).toBe("#/reviews/octo-org/hello-world/42"))
  window.history.pushState(null, "", threadHash)
  window.dispatchEvent(new PopStateEvent("popstate"))
  await screen.findByRole("link", { name: pullRequestUrl })
  const keptPane = screen.queryByRole("button", { name: "Close #42" })

  if (keptPane !== null) await user.click(keptPane)

  passTenMinutes()

  await user.click(await screen.findByRole("link", { name: pullRequestUrl }))
  const pane = await screen.findByRole("tabpanel", { name: /^#\d+$/ })
  await within(pane).findByRole("button", { name: "Merge" })
  const pullRequest = await call(() => fakePullRequest())
  pullRequest.push(diff("h2", ["greet.ts", "farewell.ts"]))
  await user.click(within(pane).getByRole("button", { name: "Merge" }))
  await findToast("The pull request has new commits (#42)")
  await user.click(within(pane).getByRole("button", { name: "Reload" }))
  await user.click(within(pane).getByRole("tab", { name: "Code" }))
  await within(pane).findByRole("button", { name: "Hide farewell.ts" })
  await user.click(within(pane).getByRole("tab", { name: "Summary" }))
  pullRequest.addComment({ author: "hubot", bodyHtml: "<p>Ready after the rename.</p>" })
  await user.click(within(pane).getByRole("button", { name: "Merge" }))
  await within(pane).findByText("Ready after the rename.")
  await waitFor(() => expect(within(pane).queryByText("No conflicts")).toBeNull())
  expect(pullRequest.state).toBe("MERGED")
})

it("keeps the hidden panel recoverable across Thread navigation", async () => {
  const { user } = mount({}, "/threads/missing")

  await screen.findByText("This Thread is gone. Pick another Thread or start a new one.")
  const panel = screen.getByRole("complementary", { name: "Threads panel" })
  await user.click(within(panel).getByRole("button", { name: "Hide Threads panel" }))

  expect(panel).toHaveProperty("hidden", true)
  expect(screen.queryByRole("navigation", { name: "Threads list" })).toBeNull()
  const toggle = screen.getByRole("button", { name: "Show Threads panel" })
  expect(toggle.getAttribute("aria-controls")).toBe(panel.id)
  expect(toggle.getAttribute("aria-expanded")).toBe("false")
  expect(document.activeElement).toBe(toggle)

  await user.keyboard("{Control>}n{/Control}")
  await screen.findByRole("region", { name: "New Thread" })
  expect(screen.getByRole("button", { name: "Show Threads panel" })).toBeTruthy()

  const outside = screen.getByRole("link", { name: "Dashboard" })
  outside.focus()
  await user.keyboard("{Control>}b{/Control}")
  const link = await screen.findByRole("link", { name: thread.name })
  expect(document.activeElement).toBe(outside)
  link.focus()
  await user.keyboard("{Meta>}b{/Meta}")
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Show Threads panel" }))

  await user.keyboard(" ")
  expect(screen.getByRole("link", { name: thread.name })).toBeTruthy()
  expect(document.activeElement).toBe(
    within(panel).getByRole("button", { name: "Hide Threads panel" }),
  )
  expect(screen.queryByRole("button", { name: "Show Threads panel" })).toBeNull()
})

declare const happyDOM: TestWindow["happyDOM"]

const resize = (width: number) => happyDOM.setViewport({ width })

it("folds the Threads list for a narrow split without changing the preferred layout", async () => {
  const initial = window.innerWidth
  onTestFinished(() => resize(initial))
  const { user } = mount()
  const panel = await screen.findByRole("complementary", { name: "Threads panel" })
  const show = await screen.findByRole("button", { name: "Show side panel" })

  await user.click(show)
  expect(panel.hidden).toBe(false)
  resize(720)
  await waitFor(() => expect(panel.hidden).toBe(true))
  const composer = screen.getByRole("textbox", { name: "Message" })
  await user.click(composer)
  fireEvent.keyDown(composer, { key: "b", code: "KeyB", keyCode: 66, ctrlKey: true })
  expect(document.activeElement).toBe(
    within(panel).getByRole("button", { name: "Hide Threads panel" }),
  )
  await user.keyboard("{Escape}")
  expect(panel.hidden).toBe(true)
  expect(document.activeElement).toBe(composer)
  await user.click(screen.getByRole("button", { name: "Show Threads panel" }))
  expect(panel.hidden).toBe(false)
  await user.click(screen.getByRole("button", { name: "Hide Threads panel" }))
  resize(1440)
  await waitFor(() => expect(panel.hidden).toBe(false))

  await user.click(screen.getByRole("button", { name: "Hide Threads panel" }))
  resize(720)
  await user.click(screen.getByRole("button", { name: "Hide side panel" }))
  expect(panel.hidden).toBe(true)
  resize(1440)
  expect(panel.hidden).toBe(true)
})

it("toggles the Threads panel from the message box, keeping focus and the draft", async () => {
  const { user } = mount()

  const composer = await screen.findByRole("textbox", { name: "Message" })
  await user.type(composer, "Half a")

  const panel = screen.getByRole("complementary", { name: "Threads panel" })

  for (const hidden of [true, false]) {
    fireEvent.keyDown(composer, { key: "b", code: "KeyB", keyCode: 66, ctrlKey: true })
    expect(panel).toHaveProperty("hidden", hidden)
    expect(document.activeElement).toBe(composer)
  }

  await user.keyboard(" message")
  expect(composer).toHaveProperty("textContent", "Half a message")
})

it("keeps focus on the show button when the command menu hides the panel before the Thread loads", async () => {
  const load = Deferred.makeUnsafe<void>()

  const { user } = mount({
    handlers: {
      WatchThreads: (payload, options) =>
        Stream.unwrap(Effect.as(Deferred.await(load), passThroughStream(payload, options))),
    },
  })

  const hide = await screen.findByRole("button", { name: "Hide Threads panel" })
  hide.focus()
  await user.keyboard("{Control>}k{/Control}")
  await user.type(
    await screen.findByRole("combobox", { name: /^Search actions/ }),
    "Hide the Threads list{Enter}",
  )

  const show = await screen.findByRole("button", { name: "Show Threads panel" })
  await waitFor(() => expect(document.activeElement).toBe(show))

  Deferred.doneUnsafe(load, Exit.void)
  await screen.findByRole("region", { name: thread.name })
  expect(document.activeElement).toBe(show)
})

it("settles a Thread from its row", async () => {
  const { user } = mount()

  await user.click(await screen.findByRole("button", { name: "Settle agent/swift-otter" }))

  const settled = await screen.findByRole("region", { name: "Settled" })
  expect(within(settled).getByRole("button", { name: "Settled 1" })).toBeTruthy()
  expect(screen.queryByRole("region", { name: "Local" })).toBeNull()
})

it("stops and settles working Threads from their rows, the second while the first still stops", async () => {
  const settles: Array<HeldCall<"SettleThread">> = []

  const { user } = mount({
    seed: seedThreads([otherThread]),
    handlers: {
      WatchThreadStandings: () =>
        Stream.make(
          [thread.id, otherThread.id].map((threadId) => ({
            threadId,
            standing: StandingWorking.make({}),
          })),
        ),
      SettleThread: hold(settles),
    },
  })

  await user.click(await screen.findByRole("button", { name: "Working 2" }))
  await user.click(await screen.findByRole("button", { name: "Settle agent/swift-otter" }))
  const first = await next(settles)
  await user.click(screen.getByRole("button", { name: "Settle agent/calm-heron" }))
  const second = await next(settles)

  expect([first.payload.threadId, second.payload.threadId]).toEqual([thread.id, otherThread.id])
  first.proceed()
  second.proceed()
})

it("says so when a Thread couldn't be settled", async () => {
  const { user } = mount({
    handlers: {
      SettleThread: () => Effect.fail(new ThreadError({ message: "The agent didn't stop." })),
    },
  })

  await user.click(await screen.findByRole("button", { name: "Settle agent/swift-otter" }))

  const failed = await findToast("Couldn't settle agent/swift-otter")
  expect(failed.textContent).toContain("The agent didn't stop.")
})

it("lists a Thread Glass couldn't remove with the reason, and removes it again", async () => {
  const removals: Array<HeldCall<"RemoveThread">> = []

  const { user } = mount(
    {
      seed: seedFailedRemoval(thread.id),
      handlers: { RemoveThread: hold(removals) },
    },
    "/threads",
  )

  const failed = await screen.findByRole("region", { name: "Couldn't remove" })
  within(failed).getByText("Couldn't remove agent/swift-otter's folder. Try again.")
  expect(within(failed).queryByRole("link")).toBeNull()

  await user.click(within(failed).getByRole("button", { name: "Remove agent/swift-otter again" }))

  const removal = await next(removals)
  expect(removal.payload.threadId).toBe(thread.id)
  removal.proceed()
})

const threadPullRequestUrl = "https://github.com/glass-demo/greeter/pull/264"

const threadPullRequest: TestBackend = {
  seed: Effect.map(FakeGitHub, (github) =>
    github.seedPullRequest({
      owner: "glass-demo",
      repo: "greeter",
      number: 264,
      title: "Greet by name",
      author: VIEWER.login,
      headBranch: threadFields.branch,
      checks: "SUCCESS",
      base: base("b0"),
      head: base("h1"),
    }),
  ),
  setup: (client) =>
    client
      .FollowRepository({ input: "glass-demo/greeter" })
      .pipe(Effect.andThen(client.ListPullRequests())),
}

type Loading = HeldCall<"LoadPullRequest">

it("finds a Thread by its branch in the Command menu", async () => {
  const titled = new Thread({
    ...threadFields,
    id: "agent-3",
    name: "Say hello politely",
    branch: "feat/greeting",
  })

  const { user } = mount({ seed: seedThreads([titled]) })
  await screen.findByRole("link", { name: titled.name })

  await user.keyboard("{Control>}k{/Control}")
  await screen.findByRole("dialog", { name: "Command menu" })
  await user.keyboard("feat/greeting")
  expect(await screen.findByRole("option", { name: /Say hello politely/ })).toBeTruthy()
  await user.keyboard("{Enter}")
  expect(await screen.findByRole("heading", { name: titled.name })).toBeTruthy()
})

it("links the Thread's PR from its header, its details, and its row in the list", async () => {
  const loads: Array<Loading> = []

  const { user } = mount(
    combined(threadPullRequest, { handlers: { LoadPullRequest: hold(loads) } }),
  )

  const headerLink = await screen.findByRole("link", { name: "Open PR #264, checks passing" })
  expect(headerLink.getAttribute("href")).toBe(threadPullRequestUrl)
  const early = await next(loads)
  expect(early.payload.pullRequest).toEqual(
    new PullRequestRef({ owner: "glass-demo", repo: "greeter", number: 264 }),
  )
  early.proceed()
  expect(
    await screen.findByRole("link", { name: thread.name, description: /PR #264, checks passing/ }),
  ).toBeTruthy()

  await user.click(screen.getByRole("button", { name: "Details" }))

  const detailsLink = await screen.findByRole("link", { name: /Greet by name/ })
  expect(detailsLink.getAttribute("href")).toBe(threadPullRequestUrl)

  await user.click(detailsLink)

  const pane = await screen.findByRole("tabpanel", { name: /^#\d+$/ })
  expect(await within(pane).findByRole("heading", { name: /Greet by name/ })).toBeTruthy()
  expect(loads).toEqual([])
})

const listedPullRequest = (number: number, title: string, state: ThreadPullRequest["state"]) =>
  new ThreadPullRequest({
    threadId: thread.id,
    ref: new PullRequestRef({ owner: "glass-demo", repo: "greeter", number }),
    url: `https://github.com/glass-demo/greeter/pull/${number}`,
    title,
    state,
  })

it("shows each open PR of a Thread, and folds the ended ones", async () => {
  const at = DateTime.makeUnsafe("2026-12-01T10:00:00Z")

  const { user } = mount({
    handlers: {
      WatchThreadPullRequests: () =>
        Stream.succeed([
          listedPullRequest(264, "Add contracts", PullRequestMerged.make({ mergedAt: at })),
          listedPullRequest(265, "Track it", openWith("failing")),
          listedPullRequest(266, "Show it", openWith("passing")),
          listedPullRequest(267, "Try it", PullRequestClosed.make({ closedAt: at })),
        ]),
    },
  })

  await screen.findByRole("button", { name: "4 PRs, #265 checks failing" })
  await user.click(screen.getByRole("button", { name: "Details" }))

  await screen.findByRole("link", { name: "Track it, PR #265, checks failing" })
  screen.getByRole("link", { name: "Show it, PR #266, checks passing" })
  expect(screen.queryByRole("link", { name: /^Add contracts|^Try it/ })).toBeNull()

  await user.click(screen.getByRole("button", { name: "Show 2 more" }))
  await screen.findByRole("link", { name: "Add contracts, PR #264, merged" })
  screen.getByRole("link", { name: "Try it, PR #267, closed" })
})

it("lists a Thread's PRs from the header under the most urgent status, and opens the one picked", async () => {
  const { user } = mount({
    handlers: {
      WatchThreadPullRequests: () =>
        Stream.succeed([
          listedPullRequest(
            264,
            "Add contracts",
            PullRequestMerged.make({ mergedAt: DateTime.makeUnsafe("2026-12-01T10:00:00Z") }),
          ),
          listedPullRequest(265, "Track it", { ...openWith("passing"), changesRequested: true }),
          listedPullRequest(266, "Show it", openWith("running")),
          listedPullRequest(267, "Try it", { ...openWith("passing"), mergeConflict: null }),
        ]),
    },
  })

  await user.click(await screen.findByRole("button", { name: "4 PRs, #265 changes requested" }))

  const menu = within(await screen.findByRole("dialog", { name: "Pull requests" }))
  menu.getByRole("link", { name: "#266 Show it, Checks running" })
  menu.getByRole("link", { name: "#267 Try it, Checks passing" })
  expect(menu.queryByRole("link", { name: /Add contracts/ })).toBeNull()
  await user.click(menu.getByRole("button", { name: "Show 1 more" }))
  await menu.findByRole("link", { name: "#264 Add contracts, Merged" })

  await user.click(menu.getByRole("link", { name: "#265 Track it, Changes requested" }))
  await screen.findByRole("tab", { name: "#265" })
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Pull requests" })).toBeNull())
})

const listedElsewhere = (state: ThreadPullRequest["state"], threadId = otherThread.id) =>
  new ThreadPullRequest({
    threadId,
    ref: pullRequestRef,
    url: pullRequestUrl,
    title: "Greet the world",
    state,
  })

it("marks a PR's tab as merged when another Thread's PR list says so, and keeps it after that Thread is removed", async () => {
  const merged = PullRequestMerged.make({ mergedAt: DateTime.makeUnsafe("2026-12-01T10:00:00Z") })
  const listMerged = Deferred.makeUnsafe<void>()
  const removeThread = Deferred.makeUnsafe<void>()

  const { user } = mount({
    seed: Effect.andThen(seedGreeting(), filedPullRequest),
    handlers: {
      WatchThreadPullRequests: () =>
        Stream.make([listedElsewhere(openWith("passing"))]).pipe(
          Stream.concat(
            Stream.fromEffect(
              Effect.as(Deferred.await(listMerged), [
                listedElsewhere(merged),
                listedElsewhere(openWith("passing"), "thread-not-caught-up"),
              ]),
            ),
          ),
          Stream.concat(
            Stream.fromEffect(
              Effect.as(Deferred.await(removeThread), [
                listedPullRequest(264, "Add contracts", openWith("passing")),
              ]),
            ),
          ),
          Stream.concat(Stream.never),
        ),
    },
  })

  await user.click(await screen.findByRole("link", { name: pullRequestUrl }))
  const tab = await screen.findByRole("tab", { name: "#42" })
  expect(tab.title).not.toContain("merged")

  Deferred.doneUnsafe(listMerged, Effect.void)
  await waitFor(() => expect(tab.title).toContain("merged"))

  Deferred.doneUnsafe(removeThread, Effect.void)
  await screen.findByRole("link", { name: "Open PR #264, checks passing" })
  expect(tab.title).toContain("merged")
})

const liveStatus = (state: "closed" | "open") => ({
  status: new PullRequestStatus({ ...pullRequestFields, state }),
  changed: false,
})

it("marks a PR's tab as closed once its pane loads it, and as open again when it is reopened", async () => {
  const reopen = Deferred.makeUnsafe<void>()

  const { user } = mount({
    seed: Effect.andThen(seedGreeting(), filedPullRequest),
    handlers: {
      WatchPullRequestStatus: () =>
        Stream.make(liveStatus("closed")).pipe(
          Stream.concat(Stream.fromEffect(Effect.as(Deferred.await(reopen), liveStatus("open")))),
          Stream.concat(Stream.never),
        ),
    },
  })

  await user.click(await screen.findByRole("link", { name: pullRequestUrl }))
  const tab = await screen.findByRole("tab", { name: "#42", description: /closed$/ })

  Deferred.doneUnsafe(reopen, Effect.void)
  await waitFor(() => expect(tab.title).not.toContain("closed"))
})

it("follows another Thread's PR list as a PR closes and reopens", async () => {
  const close = Deferred.makeUnsafe<void>()
  const reopen = Deferred.makeUnsafe<void>()

  const closed = PullRequestClosed.make({ closedAt: DateTime.makeUnsafe("2026-12-01T10:00:00Z") })

  const { user } = mount({
    seed: Effect.andThen(seedGreeting(), filedPullRequest),
    handlers: {
      WatchThreadPullRequests: () =>
        Stream.make([listedElsewhere(openWith("passing"))]).pipe(
          Stream.concat(
            Stream.fromEffect(Effect.as(Deferred.await(close), [listedElsewhere(closed)])),
          ),
          Stream.concat(
            Stream.fromEffect(
              Effect.as(Deferred.await(reopen), [listedElsewhere(openWith("passing"))]),
            ),
          ),
          Stream.concat(Stream.never),
        ),
    },
  })

  await user.click(await screen.findByRole("link", { name: pullRequestUrl }))
  const tab = await screen.findByRole("tab", { name: "#42" })

  Deferred.doneUnsafe(close, Effect.void)
  await waitFor(() => expect(tab.title).toContain("closed"))

  Deferred.doneUnsafe(reopen, Effect.void)
  await waitFor(() => expect(tab.title).not.toContain("closed"))
})

it("keeps a PR's tab closed when its pane opens on an older copy that was still open", async () => {
  const closed = PullRequestClosed.make({ closedAt: DateTime.makeUnsafe("2026-12-01T10:00:00Z") })

  const { user } = mount({
    seed: Effect.andThen(seedGreeting(), filedPullRequest),
    handlers: {
      WatchPullRequestStatus: () => Stream.never,
      WatchThreadPullRequests: () =>
        Stream.concat(Stream.succeed([listedElsewhere(closed)]), Stream.never),
    },
  })

  await user.click(await screen.findByRole("link", { name: pullRequestUrl }))
  const pane = await screen.findByRole("tabpanel", { name: "#42" })
  await within(pane).findByLabelText("Open")

  expect(screen.getByRole("tab", { name: "#42" }).title).toContain("closed")
})

it("marks a PR's tab as open when its pane hears so again after a PR list said closed", async () => {
  const close = Deferred.makeUnsafe<void>()
  const closed = PullRequestClosed.make({ closedAt: DateTime.makeUnsafe("2026-12-01T10:00:00Z") })

  const { user } = mount({
    seed: Effect.andThen(seedGreeting(), filedPullRequest),
    handlers: {
      WatchPullRequestStatus: () => Stream.concat(Stream.succeed(liveStatus("open")), Stream.never),
      WatchThreadPullRequests: () =>
        Stream.make([listedElsewhere(openWith("passing"))]).pipe(
          Stream.concat(
            Stream.fromEffect(Effect.as(Deferred.await(close), [listedElsewhere(closed)])),
          ),
          Stream.concat(Stream.never),
        ),
    },
  })

  await user.click(await screen.findByRole("link", { name: pullRequestUrl }))
  const tab = await screen.findByRole("tab", { name: "#42" })
  const pane = await screen.findByRole("tabpanel", { name: "#42" })
  await within(pane).findByText("No conflicts")

  await user.click(screen.getByRole("button", { name: "New tab" }))
  Deferred.doneUnsafe(close, Effect.void)
  await waitFor(() => expect(tab.title).toContain("closed"))

  await user.click(tab)
  await waitFor(() => expect(tab.title).not.toContain("closed"))
})

it("marks a PR's tab as merged from the loaded PR while its live status is missing", async () => {
  const { user } = mount({
    seed: Effect.andThen(seedGreeting({ state: "MERGED" }), filedPullRequest),
    handlers: { WatchPullRequestStatus: () => Stream.never },
  })

  await user.click(await screen.findByRole("link", { name: pullRequestUrl }))
  const tab = await screen.findByRole("tab", { name: "#42" })
  await waitFor(() => expect(tab.title).toContain("merged"))
})

it("loads the Thread's PR again when its pane opens after the early load failed", async () => {
  const loads: Array<Loading> = []

  const { user } = mount(
    combined(threadPullRequest, { handlers: { LoadPullRequest: hold(loads) } }),
  )

  ;(await next(loads)).answer(Effect.fail(new GitHubUnavailable({ message: "Try again later." })))
  await user.click(await screen.findByRole("link", { name: "Open PR #264, checks passing" }))
  ;(await next(loads)).proceed()

  const pane = await screen.findByRole("tabpanel", { name: /^#\d+$/ })
  expect(await within(pane).findByRole("heading", { name: /Greet by name/ })).toBeTruthy()
})

it("keeps a Thread as the user left it when they come back to it from another Thread or a New Thread", async () => {
  const { user } = mount({ seed: seedThreads([otherThread]) })

  await user.type(
    (await screen.findByRole("textbox", { name: "Message" })).firstElementChild!,
    "Half",
  )
  await user.click(screen.getByRole("button", { name: "Details" }))
  await user.click(await screen.findByRole("button", { name: "Changes" }))
  await screen.findByRole("tabpanel", { name: "Changes" })

  await user.click(await screen.findByRole("link", { name: otherThread.name }))
  await screen.findByRole("heading", { name: otherThread.name })
  expect(screen.queryByRole("tabpanel", { name: "Changes" })).toBeNull()

  await user.click(screen.getByRole("link", { name: thread.name }))
  expect(await screen.findByRole("tabpanel", { name: "Changes" })).toBeTruthy()

  await user.click(screen.getByRole("link", { name: "New Thread" }))
  await screen.findByRole("region", { name: "New Thread" })
  await user.click(screen.getByRole("link", { name: thread.name }))
  expect(await screen.findByRole("tabpanel", { name: "Changes" })).toBeTruthy()

  const composer = screen.getByRole("textbox", { name: "Message" })
  await user.type(composer.firstElementChild!, " a thought")
  expect(composer.textContent).toBe("Half a thought")
})

it("keeps panes stationary on a switch and evicts the least recently shown of nine Threads", async () => {
  const more = Array.from(
    { length: 7 },
    (_, i) => new Thread({ ...threadFields, id: "extra-" + i, name: "Extra " + i }),
  )

  const { user } = mount({ seed: seedThreads([otherThread, ...more]) })

  const open = async (name: string) => {
    await user.click(await screen.findByRole("link", { name }))

    return screen.findByRole("region", { name })
  }

  const first = await screen.findByRole("region", { name: thread.name })
  const second = await open(otherThread.name)
  const order = first.compareDocumentPosition(second)
  expect(first.closest("[inert]")).not.toBeNull()
  expect(await open(thread.name)).toBe(first)
  expect(first.closest("[inert]")).toBeNull()
  expect(second.closest("[inert]")).not.toBeNull()
  expect(first.compareDocumentPosition(second)).toBe(order)

  for (const extra of more.slice(0, -1)) await open(extra.name)
  expect(second.isConnected).toBe(true)
  await open(more.at(-1)!.name)
  expect(first.isConnected).toBe(true)
  expect(second.isConnected).toBe(false)
})

it("names the shown Thread in the title strip, never one kept in the background", async () => {
  const { user } = mount({ seed: seedThreads([otherThread]) })
  await screen.findByRole("heading", { name: thread.name })

  await user.click(await screen.findByRole("link", { name: otherThread.name }))
  await screen.findByRole("heading", { name: otherThread.name })
  expect(screen.queryByRole("heading", { name: thread.name })).toBeNull()
  expect(
    screen.getByRole("heading", { name: otherThread.name }).closest(".title-strip"),
  ).not.toBeNull()
})

it("opens the pane picker by shortcut in the shown Thread, never one kept in the background", async () => {
  const { user } = mount({ seed: seedThreads([otherThread]) })
  await screen.findByRole("heading", { name: thread.name })

  await user.click(await screen.findByRole("link", { name: otherThread.name }))
  await screen.findByRole("heading", { name: otherThread.name })
  await user.keyboard("{Control>}d{/Control}")
  const shown = screen.getByRole("region", { name: otherThread.name })
  expect(within(shown).getByRole("tabpanel", { name: "New tab" })).toBeTruthy()

  await user.click(screen.getByRole("link", { name: thread.name }))
  await screen.findByRole("heading", { name: thread.name })
  expect(screen.queryByRole("tabpanel", { name: "New tab" })).toBeNull()
})

it("skips command discovery while passing through a Thread and preloads on return", () => {
  vi.useFakeTimers()
  onTestFinished(() => void vi.useRealTimers())
  const list = vi.fn<() => []>(() => [])
  const commands = Atom.make(list)
  let background = false

  const { rerender } = renderHook((message: string) => useThreadCommands(commands, message), {
    initialProps: "",
    wrapper: ({ children }) => (
      <RegistryProvider>
        <InBackground value={background}>{children}</InBackground>
      </RegistryProvider>
    ),
  })

  background = true
  rerender("/saved")
  act(() => void vi.runOnlyPendingTimers())
  expect(list).not.toHaveBeenCalled()

  background = false
  rerender("")
  act(() => void vi.runOnlyPendingTimers())
  expect(list).toHaveBeenCalledTimes(1)
})

it("starts discovery immediately only for a leading command", () => {
  const list = vi.fn<() => []>(() => [])
  const commands = Atom.make(list)

  const { rerender } = renderHook((message: string) => useThreadCommands(commands, message), {
    initialProps: "Run /gr",
    wrapper: RegistryProvider,
  })

  expect(list).not.toHaveBeenCalled()
  rerender("  \n/gr")
  expect(list).toHaveBeenCalledTimes(1)
})

it("opens the typed commands picker once a Sandbox Thread's commands arrive", async () => {
  const reached = Deferred.makeUnsafe<void>()
  let made = false

  const { user } = mount({
    handlers: {
      WatchThreads: () =>
        Stream.concat(
          Stream.make([inSandboxWith("connecting")]),
          Stream.fromEffect(Deferred.await(reached)).pipe(Stream.as([inSandboxWith("reachable")])),
        ).pipe(threadChanges),
      ListThreadCommands: () =>
        Effect.sync(() =>
          made ? [{ name: "local:grilling", description: "Ask hard questions." }] : [],
        ),
    },
  })

  const composer = await screen.findByRole("textbox", { name: "Message" })
  await user.type(composer, "/gr")
  expect(screen.queryByRole("listbox", { name: "Commands" })).toBeNull()

  made = true
  Deferred.doneUnsafe(reached, Exit.void)
  const commands = await screen.findByRole("listbox", { name: "Commands" })

  expect(within(commands).getByRole("option").textContent).toBe(
    "/local:grillingAsk hard questions.",
  )
})

it("doesn't reopen the commands picker when results arrive after the composer loses focus", async () => {
  const discovered = Deferred.makeUnsafe<void>()

  const { user } = mount({
    handlers: {
      ListThreadCommands: () =>
        Deferred.await(discovered).pipe(
          Effect.as([{ name: "review", description: "Reviews the diff." }]),
        ),
    },
  })

  const composer = await screen.findByRole("textbox", { name: "Message" })
  await user.type(composer, "/review")
  await user.tab()
  expect(document.activeElement).not.toBe(composer)
  Deferred.doneUnsafe(discovered, Exit.void)
  await within(composer).findByTitle("Reviews the diff.")
  expect(screen.queryByRole("listbox", { name: "Commands" })).toBeNull()
})

it("lists a Sandbox Thread under Sandboxes, and shows the step its Sandbox is at while it's made", async () => {
  const inSandbox = new Thread({
    ...otherThreadFields,
    place: SandboxPlace.make({ providerId: "fake" }),
    harness: "claude-code",
    permissionMode: "bypassPermissions",
  })

  const onLamp = new Thread({
    ...threadFields,
    id: "agent-3",
    name: "agent/quick-wren",
    checkout: {
      ...threadFields.checkout,
      repository: new FollowedRepository({ owner: "glass-demo", repo: "lamp" }),
    },
  })

  const later = new Thread({
    ...threadFields,
    id: "agent-4",
    name: "agent/slow-newt",
    createdAt: DateTime.subtract(threadFields.createdAt, { hours: 1 }),
  })

  mount(
    {
      seed: seedThreads([inSandbox, onLamp, later]),
      handlers: {
        WatchTranscript: () =>
          Stream.make(
            TranscriptSnapshot.make({
              turns: [runningTurn],
              queued: [],
              status: "Cloning the repository",
            }),
          ),
      },
    },
    `/threads/${inSandbox.id}`,
  )

  const list = await screen.findByRole("navigation", { name: "Threads list" })
  await within(list).findByRole("region", { name: "Sandboxes" })
  const sections = within(list).getAllByRole("region")
  expect(sections.map((section) => section.getAttribute("aria-label"))).toEqual([
    "Leads",
    "Local",
    "Sandboxes",
  ])
  expect(
    within(sections[1]!)
      .getAllByRole("link")
      .map((link) => link.getAttribute("aria-label")),
  ).toEqual([thread.name, later.name, onLamp.name])
  expect(within(sections[2]!).getByRole("link", { name: inSandbox.name })).toBeTruthy()

  const transcript = await screen.findByRole("region", { name: "Transcript" })
  expect(await within(transcript).findByText("Cloning the repository")).toBeTruthy()
  await screen.findByRole("button", { name: "Claude Code: Opus 5.5" })
  expect(screen.queryByRole("combobox", { name: "Permission mode" })).toBeNull()
})

it("changes the open Thread's model from the composer, closing the picker", async () => {
  const changes: Array<{ threadId: string; model: string | null; effort: string | null }> = []

  const { user } = mount({ handlers: { ChangeThreadModel: recording(changes) } })

  await user.click(await screen.findByRole("button", { name: "pi: gpt-test" }))
  await user.click(await modelOption("Thinker"))

  await waitFor(() =>
    expect(changes).toEqual([
      { threadId: thread.id, harness: "pi", model: "glass-test/thinker", effort: null },
    ]),
  )
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(await screen.findByRole("button", { name: "pi: Thinker" })).toBeTruthy()
})

it("switches the Thread to another harness, and lists that harness's commands", async () => {
  const changes: Array<ThreadModelChoice & { readonly threadId: string }> = []
  const shown = Effect.runSync(SubscriptionRef.make([thread]))

  const { user } = mount({
    handlers: {
      WatchThreads: () => SubscriptionRef.changes(shown).pipe(threadChanges),
      ChangeThreadModel: (change) => {
        changes.push(change)
        const switched = new Thread({ ...threadFields, harness: change.harness ?? "pi" })

        return SubscriptionRef.set(shown, [switched]).pipe(Effect.as(switched))
      },
      ListThreadCommands: () =>
        Effect.succeed([{ name: `${changes.at(-1)?.harness ?? "pi"}-greet`, description: "" }]),
      WatchTranscript: () =>
        Stream.make(
          TranscriptSnapshot.make({
            ...emptyTranscript,
            turns: [
              {
                id: "turn-1",
                ranOn: { harness: "pi", model: null },
                message: "Say hello",
                images: [],
                context: null,
                feedback: [],
                sentAt,
                ended: { at: sentAt, ending: TurnDone.make({}) },
                parts: [],
              },
            ],
            backgroundTasks: [backgroundTask("task-1", "command", "npm run watch", "call-1")],
          }),
        ),
    },
  })

  const composer = await screen.findByRole("textbox", { name: "Message" })
  await user.type(composer, "/")
  await screen.findByRole("option", { name: /pi-greet/ })
  await user.click(await screen.findByRole("button", { name: "pi: gpt-test" }))
  await user.click(await screen.findByRole("button", { name: "Codex" }))

  expect(
    await screen.findByText("Codex takes over with the next message. Background tasks will stop."),
  ).toBeTruthy()
  expect(changes).toEqual([{ threadId: thread.id, harness: "codex", model: null, effort: null }])

  await user.keyboard("{Escape}")
  await user.click(composer)
  await user.keyboard("{Backspace}/")
  await screen.findByRole("option", { name: /codex-greet/ })
})

const backgroundTask = (
  taskId: string,
  kind: BackgroundTask["kind"],
  description: string,
  toolCallId: string,
  agentType?: string,
): BackgroundTask => ({
  taskId,
  kind,
  ...(agentType !== undefined && { agentType }),
  description,
  toolCallId,
  startedAt: sentAt,
})

const call = (toolCallId: string, name: string, parentToolCallId: string | null) =>
  ToolCallPart.make({
    toolCallId,
    name,
    inputSummary: toolCallId,
    input: "{}",
    output: "ok",
    status: "done",
    parentToolCallId,
  })

it("nests a subagent's tool calls under the tool call that started it", async () => {
  const turnId = "turn-1"

  const { user } = mount({
    handlers: {
      WatchTranscript: () =>
        Stream.make(
          TranscriptSnapshot.make({
            queued: [],
            status: null,
            turns: [
              {
                id: turnId,
                message: "Delegate",
                images: [],
                context: null,
                feedback: [],
                sentAt,
                ended: null,
                parts: [call("task-1", "Agent", null), call("bash-1", "Bash", "task-1")],
              },
            ],
          }),
        ),
    },
  })

  const transcript = await screen.findByRole("region", { name: "Transcript" })
  await user.click(
    await within(transcript).findByRole("button", { name: "Working · 1 subagent · 1 done" }),
  )
  const parent = await within(transcript).findByRole("button", { name: /^Done: Subagent task-1/ })
  expect(within(transcript).queryByRole("button", { name: "Done: Bash bash-1" })).toBeNull()

  await user.click(parent)
  expect(await within(transcript).findByRole("button", { name: "Done: Bash bash-1" })).toBeTruthy()
})

it("folds the latest steps of a running Turn into its Working line", async () => {
  mount({
    handlers: {
      WatchTranscript: () =>
        Stream.make(
          TranscriptSnapshot.make({
            queued: [],
            status: null,
            turns: [
              {
                id: "turn-1",
                message: "Fix it",
                images: [],
                context: null,
                feedback: [],
                sentAt,
                ended: null,
                parts: [
                  ThinkingPart.make({ text: "Look first." }),
                  call("read-1", "Read", null),
                  ToolCallPart.make({ ...call("bash-1", "Bash", null), status: "failed" }),
                  ToolCallPart.make({ ...call("bash-2", "Bash", null), status: "running" }),
                ],
              },
            ],
          }),
        ),
    },
  })

  const transcript = await screen.findByRole("region", { name: "Transcript" })
  expect(
    await within(transcript).findByRole("button", {
      name: "Working · 3 tool calls, 1 thought, 1 failed",
    }),
  ).toBeTruthy()
  expect(within(transcript).getAllByText(/Working/)).toHaveLength(1)
  expect(within(transcript).queryByRole("button", { name: "Done: Read read-1" })).toBeNull()
})

it("says a Turn replied, not that it is done, while its background work runs", async () => {
  mount({
    handlers: {
      WatchTranscript: () =>
        Stream.make(
          TranscriptSnapshot.make({
            queued: [],
            status: null,
            backgroundTasks: [backgroundTask("task-1", "command", "Run the tests", "bash-1")],
            turns: [
              {
                id: "turn-1",
                message: "Test it",
                images: [],
                context: null,
                feedback: [],
                sentAt,
                ended: { at: sentAt, ending: TurnDone.make({}) },
                parts: [ThinkingPart.make({ text: "Run them." }), call("bash-1", "Bash", null)],
              },
            ],
          }),
        ),
    },
  })

  const transcript = await screen.findByRole("region", { name: "Transcript" })
  expect(
    await within(transcript).findByRole("button", {
      name: "1 tool call, 1 thought, 1 in the background",
    }),
  ).toBeTruthy()
  expect(within(transcript).getByText(turnEnding("Replied in 0s"))).toBeTruthy()
  expect(within(transcript).queryByText(/^Done in/)).toBeNull()
})

it("counts background tasks only under the latest Turn while an earlier Turn's background work runs", async () => {
  const turn = { images: [], context: null, feedback: [], sentAt }

  mount({
    handlers: {
      WatchTranscript: () =>
        Stream.make(
          TranscriptSnapshot.make({
            queued: [],
            status: null,
            backgroundTasks: [backgroundTask("task-1", "command", "Run the tests", "bash-1")],
            turns: [
              {
                ...turn,
                id: "turn-1",
                message: "Test it",
                ended: { at: sentAt, ending: TurnDone.make({}) },
                parts: [call("bash-1", "Bash", null), TextPart.make({ text: "Started." })],
              },
              { ...turn, id: "turn-2", message: "What is next?", ended: null, parts: [] },
            ],
          }),
        ),
    },
  })

  const transcript = await screen.findByRole("region", { name: "Transcript" })
  expect(await within(transcript).findByText("Working")).toBeTruthy()
  expect(within(transcript).getByRole("button", { name: "Worked for 0s" })).toBeTruthy()
  expect(within(transcript).queryByText(/^Replied in/)).toBeNull()
})

it("folds background tasks into one line that opens to stop each, and shows the last one left on its own", async () => {
  const stops: Array<{ threadId: string; taskId: string }> = []
  const stopped = Deferred.makeUnsafe<void>()

  const { user } = mount({
    handlers: {
      WatchTranscript: () =>
        Stream.make(
          TranscriptSnapshot.make({
            queued: [],
            status: null,
            backgroundTasks: [
              backgroundTask("task-1", "command", "Run the tests", "bash-1"),
              backgroundTask("task-2", "subagent", "Trace it", "agent-1", "Explore"),
            ],
            turns: [
              {
                id: "turn-1",
                message: "Test it",
                images: [],
                context: null,
                feedback: [],
                sentAt,
                ended: { at: sentAt, ending: TurnDone.make({}) },
                parts: [call("bash-1", "Bash", null), call("agent-1", "Agent", null)],
              },
            ],
          }),
        ).pipe(
          Stream.concat(
            Stream.fromEffect(
              Deferred.await(stopped).pipe(
                Effect.as(
                  AgentStatusesChanged.make({
                    agentStatuses: [],
                    backgroundTasks: [
                      backgroundTask("task-2", "subagent", "Trace it", "agent-1", "Explore"),
                    ],
                  }),
                ),
              ),
            ),
          ),
        ),
      StopBackgroundTask: (request) =>
        Effect.sync(() => stops.push(request)).pipe(Effect.andThen(Deferred.await(stopped))),
    },
  })

  const transcript = await screen.findByRole("region", { name: "Transcript" })

  const summary = await within(transcript).findByRole("button", {
    name: /^1 subagent, 1 command running · Run the tests, Trace it/,
  })

  expect(screen.getByText(turnEnding("Replied in 0s"))).toBeTruthy()
  expect(screen.queryByRole("list", { name: "Background tasks" })).toBeNull()

  await user.click(summary)

  const statuses = await screen.findByRole("list", { name: "Background tasks" })
  const stopTests = within(statuses).getByRole("button", { name: "Stop Run the tests" })
  const stopExplore = within(statuses).getByRole("button", { name: "Stop Trace it" })

  await user.click(stopTests)
  await user.click(stopExplore)

  await waitFor(() =>
    expect(stops).toEqual([
      { threadId: thread.id, taskId: "task-1" },
      { threadId: thread.id, taskId: "task-2" },
    ]),
  )
  expect(stopTests.textContent).toBe("Stopping…")
  expect(stopExplore.textContent).toBe("Stopping…")

  await user.click(summary)
  await waitFor(() => expect(screen.queryByRole("list", { name: "Background tasks" })).toBeNull())
  await user.click(summary)
  expect(await screen.findByRole("button", { name: "Stopping Run the tests" })).toBeTruthy()

  Deferred.doneUnsafe(stopped, Exit.void)

  await waitFor(() => expect(within(statuses).queryByText(/Run the tests/)).toBeNull())
  expect(within(statuses).getByRole("listitem").textContent).toMatch(/^SubagentTrace it Explore/)
  expect(screen.queryByRole("button", { name: /running · / })).toBeNull()
  expect(screen.getByText(turnEnding("Replied in 0s"))).toBeTruthy()
})

it("lists only running subagents in Details, where each can be stopped, until none run", async () => {
  const stops: Array<{ threadId: string; taskId: string }> = []
  const stopped = Deferred.makeUnsafe<void>()
  const tests = backgroundTask("task-1", "command", "Run the tests", "bash-1")
  const trace = backgroundTask("task-2", "subagent", "Trace it", "agent-1", "Explore")

  const { user } = mount({
    handlers: {
      WatchTranscript: () =>
        Stream.make(
          TranscriptSnapshot.make({
            queued: [],
            status: null,
            backgroundTasks: [tests, trace],
            turns: [],
          }),
        ).pipe(
          Stream.concat(
            Stream.fromEffect(
              Deferred.await(stopped).pipe(
                Effect.as(
                  AgentStatusesChanged.make({ agentStatuses: [], backgroundTasks: [tests] }),
                ),
              ),
            ),
          ),
        ),
      StopBackgroundTask: (request) =>
        Effect.sync(() => stops.push(request)).pipe(Effect.andThen(Deferred.await(stopped))),
    },
  })

  await user.click(await screen.findByRole("button", { name: "Details" }))
  const subagents = await screen.findByRole("list", { name: "Subagents" })
  expect(screen.getByText("Subagents · 1 running")).toBeTruthy()
  expect(within(subagents).getAllByRole("listitem")).toHaveLength(1)

  await user.click(within(subagents).getByRole("button", { name: "Stop Trace it" }))
  await waitFor(() => expect(stops).toEqual([{ threadId: thread.id, taskId: "task-2" }]))

  Deferred.doneUnsafe(stopped, Exit.void)
  await waitFor(() => expect(screen.queryByText(/^Subagents ·/)).toBeNull())
})

it("says a subagent failed on its folded Turn when only its report says so", async () => {
  mount({
    seed: seeded(
      ...turnEvents({
        id: "turn-1",
        message: "",
        context: BackgroundWorkEnded.make({
          work: [{ kind: "subagent", description: "Explore: Trace it", outcome: "failed" }],
        }),
        sentAt,
        ended: { at: sentAt, ending: TurnDone.make({}) },
        parts: [call("read-1", "Read", null), TextPart.make({ text: "It failed." })],
      }),
    ),
  })

  expect(
    await screen.findByRole("button", { name: "Worked for 0s · 1 subagent failed" }),
  ).toBeTruthy()
})

it("folds subagents that report back together into one line that counts the failed ones", async () => {
  const { user } = mount({
    seed: seeded(
      ...turnEvents({
        id: "turn-1",
        message: "",
        context: BackgroundWorkEnded.make({
          work: [
            { kind: "subagent", description: "Explore: Trace it", outcome: "completed" },
            { kind: "subagent", description: "subagent: Fix: the bug", outcome: "failed" },
          ],
        }),
        sentAt,
        ended: { at: sentAt, ending: TurnDone.make({}) },
        parts: [TextPart.make({ text: "Both are back." })],
      }),
    ),
  })

  await user.click(
    await screen.findByRole("button", { name: "2 subagents reported back · 1 failed" }),
  )

  expect(screen.getByText("Trace it").closest("[data-slot=trace-title]")?.textContent).toBe(
    "Subagent finished: Trace it ExploreFinished",
  )
  expect(screen.getByText("Fix: the bug").closest("[data-slot=trace-title]")?.textContent).toBe(
    "Subagent failed: Fix: the bugFailed",
  )
})

it("keeps a background task that wouldn't stop in view when another one starts", async () => {
  const another = Deferred.makeUnsafe<void>()
  const first = backgroundTask("task-1", "command", "Run the tests", "bash-1")
  const second = backgroundTask("task-2", "subagent", "Trace it", "agent-1", "Explore")

  const { user } = mount({
    handlers: {
      WatchTranscript: () =>
        Stream.make(
          TranscriptSnapshot.make({
            queued: [],
            status: null,
            backgroundTasks: [first],
            turns: [],
          }),
        ).pipe(
          Stream.concat(
            Stream.fromEffect(
              Deferred.await(another).pipe(
                Effect.as(
                  AgentStatusesChanged.make({
                    agentStatuses: [],
                    backgroundTasks: [first, second],
                  }),
                ),
              ),
            ),
          ),
        ),
      StopBackgroundTask: () => Effect.fail(new ThreadError({ message: "It won't stop." })),
    },
  })

  await user.click(await screen.findByRole("button", { name: "Stop Run the tests" }))
  const problem = await screen.findByText(/It won't stop/)

  Deferred.doneUnsafe(another, Exit.void)

  await screen.findByRole("button", { name: /^1 subagent, 1 command running/ })
  expect(screen.getAllByRole("alert")).toContain(problem)
})

it("marks a tool call running in the background until its work ends, then continues its Turn with what ended", async () => {
  const ended = Deferred.makeUnsafe<void>()

  const { user } = mount({
    handlers: {
      WatchTranscript: () =>
        Stream.make(
          TranscriptSnapshot.make({
            queued: [],
            status: null,
            backgroundTasks: [
              backgroundTask("task-1", "subagent", "Count", "agent-1", "general-purpose"),
            ],
            turns: [
              {
                id: "turn-1",
                message: "Start it",
                images: [],
                context: null,
                feedback: [],
                sentAt,
                ended: { at: sentAt, ending: TurnDone.make({}) },
                parts: [call("agent-1", "Agent", null)],
              },
            ],
          }),
        ).pipe(
          Stream.concat(
            Stream.fromEffect(
              Deferred.await(ended).pipe(
                Effect.as(AgentStatusesChanged.make({ agentStatuses: [] })),
              ),
            ),
          ),
          Stream.concat(
            Stream.make(
              ToolCallStatusSet.make({ toolCallId: "agent-1", status: "failed" }),
              TurnStarted.make({
                turnId: "turn-2",
                message: "",
                images: [],
                feedback: [],
                sentAt,
                context: BackgroundWorkEnded.make({
                  work: [
                    { kind: "subagent", description: "general-purpose: Count", outcome: "failed" },
                  ],
                }),
              }),
              PartSet.make({
                turnId: "turn-2",
                index: 0,
                part: TextPart.make({ text: "It failed." }),
              }),
              TurnEnded.make({
                turnId: "turn-2",
                ended: { at: sentAt, ending: TurnDone.make({}) },
              }),
            ),
          ),
        ),
    },
  })

  const transcript = await screen.findByRole("region", { name: "Transcript" })
  expect(
    await within(transcript).findByRole("button", {
      name: /^Running in the background: Subagent agent-1/,
    }),
  ).toBeTruthy()

  Deferred.doneUnsafe(ended, Exit.void)

  expect(await within(transcript).findByText("It failed.")).toBeTruthy()
  const worked = within(transcript).getAllByRole("button", { name: /^Worked for/ })
  expect(worked.map(({ textContent }) => textContent)).toEqual([
    "Worked for 0s · 1 subagent failed",
  ])

  await user.click(worked[0]!)
  expect(
    await within(transcript).findByRole("button", { name: /^Failed: Subagent agent-1/ }),
  ).toBeTruthy()
  expect(within(transcript).getByText("Subagent failed:")).toBeTruthy()
})

it("keeps the Turns Claude Code starts on its own with the Turn before them, under one ending", async () => {
  const later = DateTime.add(sentAt, { seconds: 65 })
  const done = { at: later, ending: TurnDone.make({}) }

  const unprompted = (id: string, text: string, context: Turn["context"]) =>
    turnEvents({
      id,
      message: "",
      context,
      sentAt: later,
      ended: done,
      parts: [TextPart.make({ text })],
    })

  mount({
    seed: seeded(
      ...turnEvents({
        id: "turn-1",
        message: "Start them",
        context: null,
        sentAt,
        ended: { at: sentAt, ending: TurnDone.make({}) },
        parts: [TextPart.make({ text: "Started." })],
      }),
      ...unprompted(
        "turn-2",
        "The first is back.",
        BackgroundWorkEnded.make({
          work: [{ kind: "subagent", description: "Explore: Check it", outcome: "completed" }],
        }),
      ),
      ...unprompted("turn-3", "The second is back.", null),
    ),
  })

  const transcript = await screen.findByRole("region", { name: "Transcript" })
  expect(await within(transcript).findByText("The second is back.")).toBeTruthy()
  expect(
    within(transcript)
      .getAllByText(/^Done in/)
      .map((line) => line.textContent),
  ).toEqual(["Done in 1m 5s"])
})

it("shows ended background work by the first line of its command, with the whole command inside", async () => {
  const script = `for file in $(git ls-files); do ${"echo checking; ".repeat(10)}done\necho finished`

  const { user } = mount({
    seed: seeded(
      ...turnEvents({
        id: "turn-1",
        message: "",
        context: BackgroundWorkEnded.make({
          work: [
            { kind: "command", description: script, outcome: "completed" },
            { kind: "command", description: "pnpm test", outcome: "failed" },
          ],
        }),
        sentAt,
        ended: { at: sentAt, ending: TurnDone.make({}) },
        parts: [TextPart.make({ text: "Both are back." })],
      }),
    ),
  })

  const transcript = await screen.findByRole("region", { name: "Transcript" })

  await user.click(
    await within(transcript).findByRole("button", {
      name: "2 commands reported back · 1 failed",
    }),
  )

  const row = await within(transcript).findByRole("button", {
    name: /^Command for file in .*… finished$/,
  })

  expect(within(transcript).queryByRole("button", { name: /pnpm test/ })).toBeNull()
  expect(within(transcript).queryByText(/echo finished/)).toBeNull()

  await user.click(row)
  expect(await within(transcript).findByText(/echo finished/)).toBeTruthy()
})

it("sets the reply to background work apart from the answer to the message", async () => {
  mount({
    seed: seeded(
      ...turnEvents({
        id: "turn-1",
        message: "How is it going?",
        context: null,
        sentAt,
        ended: { at: sentAt, ending: TurnDone.make({}) },
        parts: [
          TextPart.make({ text: "The tests are back." }),
          BackgroundReplyPart.make({
            partCount: 1,
            work: [{ kind: "command", description: "pnpm test", outcome: "completed" }],
            failure: null,
          }),
          ThinkingPart.make({ text: "They asked how it goes." }),
          TextPart.make({ text: "It goes well." }),
        ],
      }),
    ),
  })

  const reply = within(await screen.findByRole("region", { name: "Reply to background work" }))
  const answer = screen.getByText("It goes well.")

  expect(reply.getByText("Command pnpm test finished")).toBeTruthy()
  expect(reply.getByText("The tests are back.")).toBeTruthy()
  expect(reply.queryByText("It goes well.")).toBeNull()
  expect(reply.getByText("The tests are back.").compareDocumentPosition(answer)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  )
})

it("folds subagents started together into one line counting how they stand", async () => {
  const { user } = mount({
    handlers: {
      WatchTranscript: () =>
        Stream.make(
          TranscriptSnapshot.make({
            queued: [],
            status: null,
            backgroundTasks: [
              backgroundTask("task-1", "subagent", "Review", "agent-1", "general-purpose"),
            ],
            turns: [
              {
                id: "turn-1",
                message: "Review it",
                images: [],
                context: null,
                feedback: [],
                sentAt,
                ended: { at: sentAt, ending: TurnDone.make({}) },
                parts: [
                  call("agent-1", "Agent", null),
                  ToolCallPart.make({ ...call("agent-2", "Agent", null), status: "failed" }),
                  call("agent-3", "Agent", null),
                ],
              },
            ],
          }),
        ),
    },
  })

  const transcript = await screen.findByRole("region", { name: "Transcript" })

  const subagents = await within(transcript).findByRole("button", {
    name: "3 subagents · 1 running · 1 done · 1 failed",
  })

  await user.click(subagents)
  expect(
    await within(transcript).findByRole("button", {
      name: /^Running in the background: Subagent agent-1/,
    }),
  ).toBeTruthy()
  expect(within(transcript).getByRole("button", { name: /^Failed: Subagent agent-2/ })).toBeTruthy()
  expect(within(transcript).getByRole("button", { name: /^Done: Subagent agent-3/ })).toBeTruthy()
})

it("makes the open Thread the Saved place, which Activity leaves for Dashboard to continue", async () => {
  const saved: Array<{ destination: ResumableDestination }> = []

  const { user } = mount({ handlers: { SavePlace: recording(saved) } })

  await waitFor(() =>
    expect(saved).toEqual([{ destination: { area: "threads", threadId: thread.id } }]),
  )

  await user.click(screen.getByRole("link", { name: "Activity" }))
  await screen.findByText("No Activity yet")
  await user.click(screen.getByRole("link", { name: "Dashboard" }))
  await user.click(await screen.findByRole("link", { name: `Continue ${thread.name}` }))

  await waitFor(() => expect(window.location.hash).toBe(`#/threads/${thread.id}`))
  expect(saved).toHaveLength(1)
})

const waitingTurn = (parts: ReadonlyArray<TurnPart>) =>
  Stream.make(
    TranscriptSnapshot.make({
      turns: [
        {
          id: "turn-1",
          message: "List files",
          images: [],
          context: null,
          feedback: [],
          sentAt,
          ended: null,
          parts,
        },
      ],
      waiting: parts.filter(isWaiting),
      queued: [],
      status: null,
    }),
  )

const bashRequest = PermissionRequestPart.make({
  requestId: "bash-1",
  toolName: "Bash",
  inputSummary: "rm -rf build",
  input: '{ "command": "rm -rf build" }',
  status: "waiting",
  reason: null,
})

it("marks a Thread waiting on a Permission request, and denies it with a reason from its card", async () => {
  const answers: Array<{ requestId: string; answer: RequestAnswer }> = []

  const { user } = mount({
    handlers: {
      WatchNeedsYou: () =>
        Stream.make([
          NeedsYouThread.make({
            thread,
            requests: [bashRequest],
            since: sentAt,
          }),
        ]),
      WatchThreadStandings: () =>
        Stream.make([{ threadId: thread.id, standing: StandingWaiting.make({}) }]),
      WatchTranscript: () =>
        waitingTurn([
          ToolCallPart.make({ ...call("agent-1", "Agent", null), status: "running" }),
          ToolCallPart.make({ ...call("read-1", "Read", "agent-1"), status: "running" }),
          ThinkingPart.make({ text: "Clean up first." }),
          ToolCallPart.make({ ...call("bash-1", "Bash", null), status: "running" }),
          bashRequest,
        ]),
      AnswerRequest: ({ requestId, answer }) =>
        Effect.sync(() => void answers.push({ requestId, answer })),
    },
  })

  expect(
    await screen.findByRole("link", { name: thread.name, description: /Waiting on you/ }),
  ).toBeTruthy()

  const composer = await screen.findByRole("textbox", { name: "Message" })
  expect(composer.getAttribute("aria-placeholder")).toBe(
    "Answer the Permission request above first",
  )
  const card = await screen.findByRole("region", { name: "Allow Bash?" })
  expect(within(card).getByText("Waiting on you")).toBeTruthy()
  const transcript = screen.getByRole("region", { name: "Transcript" })
  expect(within(transcript).queryByText(/Working/)).toBeNull()
  await user.click(within(transcript).getByRole("button", { name: /^Running: Subagent agent-1/ }))
  await user.click(within(transcript).getByRole("button", { name: "1 tool call, 1 thought" }))
  expect(within(transcript).getByRole("button", { name: "Running: Read read-1" })).toBeTruthy()
  expect(within(transcript).getByRole("button", { name: "Running: Bash bash-1" })).toBeTruthy()
  expect(transcript.querySelector("[data-status=running]")).toBeNull()
  expect(within(card).getByText('{ "command": "rm -rf build" }')).toBeTruthy()
  await user.type(
    within(card).getByRole("textbox", { name: "Why not? (optional)" }),
    "Use git clean",
  )
  await user.click(within(card).getByRole("button", { name: "Deny" }))

  await waitFor(() =>
    expect(answers).toEqual([
      { requestId: "bash-1", answer: DenyRequest.make({ reason: "Use git clean" }) },
    ]),
  )
})

const options = (...labels: ReadonlyArray<string>) =>
  labels.map((label) => ({ label, description: null }))

it("answers a Question with an option for one and the user's own words for another", async () => {
  const answers: Array<RequestAnswer> = []

  const { user } = mount({
    handlers: {
      WatchTranscript: () =>
        waitingTurn([
          QuestionPart.make({
            requestId: "ask-1",
            questions: [
              {
                header: "Indent",
                question: "Tabs or spaces?",
                detail: null,
                options: options("Tabs", "Spaces"),
                multiSelect: false,
                freeText: true,
              },
              {
                header: null,
                question: "Which folders?",
                detail: null,
                options: options("src", "test"),
                multiSelect: true,
                freeText: true,
              },
            ],
            status: "waiting",
            answers: null,
          }),
        ]),
      AnswerRequest: ({ answer }) => Effect.sync(() => void answers.push(answer)),
    },
  })

  const card = await screen.findByRole("region", { name: "The agent asks you a few things" })
  expect(within(card).getByText("Waiting on you")).toBeTruthy()
  expect(within(card).queryByRole("button")).toBeNull()
  expect(
    within(screen.getByRole("region", { name: "Transcript" })).queryByText(/Working/),
  ).toBeNull()

  const dock = screen.getByRole("region", { name: "Question" })
  expect(within(dock).queryByRole("button", { name: "Dismiss the question" })).toBeNull()
  expect(within(dock).getByRole("button", { name: "Next" })).toHaveProperty("disabled", true)
  await user.click(within(dock).getByRole("radio", { name: "Spaces" }))
  await user.click(within(dock).getByRole("button", { name: "Next" }))
  expect(within(dock).getByRole("group", { name: "Which folders?" })).toBeTruthy()
  await user.type(
    screen.getByRole("textbox", { name: "Or answer in your own words" }),
    "Only the README{Enter}",
  )

  await waitFor(() =>
    expect(answers).toEqual([
      AnswerQuestion.make({
        answers: [
          { chosen: ["Spaces"], text: null },
          { chosen: [], text: "Only the README" },
        ],
      }),
    ]),
  )
})

const asyncQuestion = QuestionPart.make({
  requestId: "ask-async",
  questions: [
    {
      header: null,
      question: "Which branch?",
      detail: null,
      options: options("main", "dev"),
      multiSelect: false,
      freeText: true,
    },
  ],
  status: "waiting",
  answers: null,
  async: true,
})

const askedInEarlierTurn = TranscriptSnapshot.make({
  turns: [],
  earlierTurns: 1,
  waiting: [asyncQuestion],
  queued: [],
  status: null,
})

it("answers a Question an ended Turn left open, without touching the message being written", async () => {
  const answers: Array<RequestAnswer> = []
  const asked = Promise.withResolvers<void>()

  const { user } = mount({
    handlers: {
      WatchTranscript: () =>
        Stream.make(TranscriptSnapshot.make(emptyTranscript)).pipe(
          Stream.concat(
            Stream.fromEffect(
              Effect.as(
                Effect.promise(() => asked.promise),
                askedInEarlierTurn,
              ),
            ),
          ),
        ),
      AnswerRequest: ({ answer }) => Effect.sync(() => void answers.push(answer)),
    },
  })

  const box = await screen.findByRole("textbox", { name: "Message" })
  await user.type(box, "Look at the README too")
  asked.resolve()

  const dock = await screen.findByRole("region", { name: "Question" })
  await user.click(within(dock).getByRole("radio", { name: "main" }))
  await user.click(within(dock).getByRole("button", { name: "Answer" }))

  await waitFor(() =>
    expect(answers).toEqual([AnswerQuestion.make({ answers: [{ chosen: ["main"], text: null }] })]),
  )
  expect(box.textContent).toBe("Look at the README too")
})

it("keeps the user's words when an answer fails, and sends them on a retry", async () => {
  const answers: Array<RequestAnswer> = []

  const { user } = mount({
    handlers: {
      WatchTranscript: () => Stream.make(askedInEarlierTurn),
      AnswerRequest: ({ answer }) =>
        Effect.suspend(() =>
          answers.push(answer) === 1
            ? Effect.fail(new ThreadError({ message: "The host is away." }))
            : Effect.void,
        ),
    },
  })

  await user.click(await screen.findByRole("radio", { name: "main" }))
  const box = screen.getByRole("textbox", { name: "Or answer in your own words" })
  await user.type(box, "but tag it first{Enter}")
  expect(await screen.findByText("The host is away.")).toBeTruthy()
  expect(box).toHaveProperty("value", "but tag it first")

  await user.type(box, "{Enter}")

  const answer = AnswerQuestion.make({
    answers: [{ chosen: [], text: "main\nbut tag it first" }],
  })

  await waitFor(() => expect(answers).toEqual([answer, answer]))
})

it("keeps a half-written answer in place when the agent asks something it waits on", async () => {
  const asked = Promise.withResolvers<void>()
  const { async: _, ...fields } = asyncQuestion

  const waitedOn = QuestionPart.make({
    ...fields,
    requestId: "ask-waiting",
    questions: fields.questions.map((one) => ({ ...one, question: "Push now?" })),
  })

  const { user } = mount({
    handlers: {
      WatchTranscript: () =>
        Stream.make(askedInEarlierTurn).pipe(
          Stream.concat(
            Stream.fromEffect(
              Effect.as(
                Effect.promise(() => asked.promise),
                TranscriptSnapshot.make({
                  ...askedInEarlierTurn,
                  waiting: [asyncQuestion, waitedOn],
                }),
              ),
            ),
          ),
        ),
    },
  })

  const dock = await screen.findByRole("region", { name: "Question" })
  const box = screen.getByRole("textbox", { name: "Or answer in your own words" })
  await user.type(box, "The release br")
  asked.resolve()

  await within(dock).findByText(/waits for your answer to another question/)
  await user.type(box, "anch")
  expect(box).toHaveProperty("value", "The release branch")

  await user.click(within(dock).getByRole("button", { name: "Hide the question" }))
  expect(await within(dock).findByRole("group", { name: "Push now?" })).toBeTruthy()
})

it("dismisses a Question the agent works on without", async () => {
  const dismissed: Array<unknown> = []

  const { user } = mount({
    handlers: {
      WatchTranscript: () => Stream.make(askedInEarlierTurn),
      DismissQuestion: recording(dismissed),
    },
  })

  await user.click(await screen.findByRole("button", { name: "Dismiss the question" }))
  await waitFor(() => expect(dismissed).toEqual([{ threadId: thread.id, requestId: "ask-async" }]))
})

it("changes a Thread's Permission mode from the composer, offering pi only the modes it has", async () => {
  const changes: Array<{ threadId: string; permissionMode: string }> = []

  const claudeThread = new Thread({
    ...otherThreadFields,
    harness: "claude-code",
    permissionMode: "default",
  })

  const { user } = mount(
    {
      seed: seedThreads([claudeThread]),
      handlers: { ChangePermissionMode: recording(changes) },
    },
    `/threads/${claudeThread.id}`,
  )

  await user.click(await screen.findByRole("combobox", { name: "Permission mode" }))
  await user.click(await screen.findByRole("option", { name: "Auto" }))
  await waitFor(() =>
    expect(changes).toEqual([{ threadId: claudeThread.id, permissionMode: "auto" }]),
  )

  cleanup()
  const { user: piUser } = mount()
  await screen.findByRole("button", { name: "pi: gpt-test" })
  await piUser.click(screen.getByRole("combobox", { name: "Permission mode" }))
  await screen.findByRole("option", { name: "Bypass" })
  expect(screen.queryByRole("option", { name: "Auto" })).toBeNull()
})

const runningTurn = {
  id: "turn-1",
  message: "Build it",
  images: [],
  context: null,
  feedback: [],
  sentAt,
  ended: null,
  parts: [],
}

const replied = (text: string) =>
  seeded(
    ...turnEvents({
      ...runningTurn,
      parts: [TextPart.make({ text })],
      ended: { at: sentAt, ending: TurnDone.make({}) },
    }),
  )

const running = (queued: ReadonlyArray<{ id: string; message: string }> = []) =>
  Stream.make(
    TranscriptSnapshot.make({
      turns: [runningTurn],
      queued: queued.map((message) => ({ ...message, images: [], context: null, feedback: [] })),
      status: null,
    }),
  )

it("shows Stop in Send's place while a Turn runs, and both once there is a message to queue", async () => {
  const { user } = mount({ handlers: { WatchTranscript: () => running() } })

  const composer = await screen.findByRole("textbox", { name: "Message" })
  await screen.findByRole("button", { name: "Stop" })
  expect(screen.queryByRole("button", { name: "Send" })).toBeNull()

  await user.type(composer, "Then add docs")
  expect(await screen.findByRole("button", { name: "Send" })).toBeTruthy()
  expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy()
})

it("queues a message sent with Enter while a Turn runs, and Steers one sent with ⌘Enter", async () => {
  const sent: Array<{ message: string; steer: boolean }> = []

  const { user } = mount({
    handlers: {
      WatchTranscript: () => running(),
      SendMessage: ({ message }) => Effect.sync(() => void sent.push({ message, steer: false })),
      Steer: ({ message }) => Effect.sync(() => void sent.push({ message, steer: true })),
    },
  })

  const composer = await screen.findByRole("textbox", { name: "Message" })
  await waitFor(() => expect(composer.getAttribute("aria-placeholder")).toMatch(/(⌘|Ctrl\+)Enter/))
  await user.type(composer, "Then add docs{Enter}")
  await user.type(composer, "Use tabs")
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", false),
  )
  await user.keyboard("{Meta>}{Enter}{/Meta}")

  await waitFor(() =>
    expect(sent).toEqual([
      { message: "Then add docs", steer: false },
      { message: "Use tabs", steer: true },
    ]),
  )
})

it("lists Queued messages, cancels one, and sends one now once no Turn runs", async () => {
  const cancelled: Array<string> = []
  const sentNow: Array<string> = []
  const queued = [{ id: "queued-1", message: "Then add docs" }]

  const handlers = {
    CancelQueuedMessage: ({ queuedMessageId }: { queuedMessageId: string }) =>
      Effect.sync(() => {
        cancelled.push(queuedMessageId)

        return []
      }),
    SendQueuedMessage: ({ queuedMessageId }: { queuedMessageId: string }) =>
      Effect.sync(() => void sentNow.push(queuedMessageId)),
  }

  const { user } = mount({ handlers: { WatchTranscript: () => running(queued), ...handlers } })

  const list = await screen.findByRole("region", { name: "Queued messages" })
  await user.click(within(list).getByRole("button", { name: "Cancel: Then add docs" }))
  await waitFor(() => expect(cancelled).toEqual(["queued-1"]))

  cleanup()

  const stopped = { ...runningTurn, ended: { at: sentAt, ending: TurnStopped.make({}) } }

  const { user: again } = mount({
    handlers: {
      WatchTranscript: () =>
        Stream.make(
          TranscriptSnapshot.make({
            turns: [stopped],
            queued: queued.map((message) => ({
              ...message,
              images: [],
              context: null,
              feedback: [],
            })),
            status: null,
          }),
        ),
      ...handlers,
    },
  })

  await again.click(await screen.findByRole("button", { name: "Send now: Then add docs" }))
  await waitFor(() => expect(sentNow).toEqual(["queued-1"]))
})

it("stops the running Turn, which then shows it was stopped", async () => {
  const stops: Array<string> = []
  const ended = Deferred.makeUnsafe<void>()

  const { user } = mount({
    handlers: {
      WatchTranscript: () =>
        Stream.concat(
          running(),
          Stream.fromEffect(Deferred.await(ended)).pipe(
            Stream.as(
              TurnEnded.make({
                turnId: runningTurn.id,
                ended: { at: DateTime.add(sentAt, { seconds: 4 }), ending: TurnStopped.make({}) },
              }),
            ),
          ),
        ),
      StopTurn: ({ threadId }) =>
        Effect.sync(() => {
          stops.push(threadId)
          Deferred.doneUnsafe(ended, Exit.void)
        }),
    },
  })

  await user.click(await screen.findByRole("button", { name: "Stop" }))

  await waitFor(() => expect(stops).toEqual([thread.id]))
  expect(await screen.findByText(turnEnding("Stopped after 4s"))).toBeTruthy()
  expect(screen.queryByRole("button", { name: "Stop" })).toBeNull()
})

it("recalls the last message with ↑ in an empty composer", async () => {
  const { user } = mount({
    handlers: { WatchTranscript: () => running([{ id: "queued-1", message: "Then docs" }]) },
  })

  const composer = await screen.findByRole("textbox", { name: "Message" })
  await screen.findByRole("region", { name: "Queued messages" })
  await user.click(composer)
  await user.keyboard("{ArrowUp}")

  expect(composer).toHaveProperty("textContent", "Then docs")
})

it("stashes messages with Ctrl+S, then restores or deletes them", async () => {
  const { user } = mount()
  const composer = await screen.findByRole("textbox", { name: "Message" })

  await user.type(composer, "First idea")
  await user.keyboard("{Control>}s{/Control}")
  expect(composer).toHaveProperty("textContent", "")

  await user.keyboard("{Control>}s{/Control}")
  expect(composer).toHaveProperty("textContent", "First idea")
  expect(screen.queryByRole("button", { name: /Stashed messages/ })).toBeNull()

  await user.keyboard("{Control>}s{/Control}")
  await user.type(composer, "Second idea")
  await user.keyboard("{Control>}s{/Control}{Control>}s{/Control}")

  const menu = await screen.findByRole("menu", { name: "Stashed messages" })
  await user.keyboard("{ArrowDown}{Delete}")
  expect(within(menu).queryByRole("menuitem", { name: "First idea" })).toBeNull()

  await user.keyboard("{Enter}")
  expect(composer).toHaveProperty("textContent", "Second idea")
  expect(screen.queryByRole("button", { name: /Stashed messages/ })).toBeNull()

  await user.keyboard("{Control>}s{/Control}")
  await user.click(screen.getByRole("button", { name: "Stashed messages: 1" }))
  const row = await screen.findByRole("menuitem", { name: "Second idea" })
  await user.click(row.querySelector("[data-delete-stashed]")!)
  await waitFor(() => expect(document.activeElement).toBe(composer))
  expect(screen.queryByRole("button", { name: /Stashed messages/ })).toBeNull()
})

it("restores a message stashed in another Thread, with its images, after what's written", async () => {
  const { user } = mount({ seed: seedThreads([otherThread]) })
  const composer = await screen.findByRole("textbox", { name: "Message" })
  await user.click(composer)
  await pastePixel(user)
  await screen.findByRole("button", { name: "Open attachment 1" })
  await user.type(composer, "Match this")
  await user.keyboard("{Control>}s{/Control}")
  expect(screen.queryByRole("button", { name: "Open attachment 1" })).toBeNull()

  await user.click(await screen.findByRole("link", { name: otherThread.name }))
  await screen.findByRole("heading", { name: otherThread.name })
  const other = await screen.findByRole("textbox", { name: "Message" })
  await user.type(other.firstElementChild!, "Already here")
  await user.click(screen.getByRole("button", { name: "Stashed messages: 1" }))
  await user.click(await screen.findByRole("menuitem", { name: "Match this" }))

  expect([...other.children].map((line) => line.textContent)).toEqual([
    "Already here",
    "Match this",
  ])
  expect(screen.getByRole("button", { name: "Open attachment 1" })).toBeTruthy()
})

it("deletes the word, chip or line break before the cursor with Ctrl+W", async () => {
  const { user } = mount()

  const composer = await screen.findByRole("textbox", { name: "Message" })
  await user.click(composer)
  await user.paste("Fix\nsrc/app.ts [Spacing](glass://to-do/3) now  ")
  const deleteWord = () => user.keyboard("{Control>}w{/Control}")
  const lines = () => [...composer.querySelectorAll("p")].map((line) => line.textContent)
  await waitFor(() => expect(lines()[1]).toContain("Spacing"))

  await deleteWord()
  expect(lines()[1]).toMatch(/Spacing.* $/)
  await deleteWord()
  expect(lines()).toEqual(["Fix", "src/app.ts "])
  await deleteWord()
  expect(lines()).toEqual(["Fix", ""])
  await deleteWord()
  expect(lines()).toEqual(["Fix"])
  await deleteWord()
  expect(composer.textContent).toBe("")
})

it("opens a pasted image large and sends it with the message", async () => {
  const sent: Array<{ message: string; images: ReadonlyArray<unknown> }> = []

  const { user } = mount({
    handlers: {
      SendMessage: ({ message, images }) => Effect.sync(() => void sent.push({ message, images })),
    },
  })

  const composer = await screen.findByRole("textbox", { name: "Message" })
  await user.click(composer)
  await pastePixel(user)
  await user.click(await screen.findByRole("button", { name: "Open attachment 1" }))
  expect(await screen.findByRole("dialog", { name: "Attachment 1" })).toBeTruthy()
  await user.keyboard("{Escape}")
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

  await user.type(composer, "What's this?{Enter}")

  await waitFor(() => expect(sent).toEqual([{ message: "What's this?", images: [pixel] }]))
})

it("shows the Thread's unsent message from before and saves what the user writes", async () => {
  const saved: Array<{ message: string }> = []

  const { user } = mount({
    setup: (client) =>
      client.SaveUnsentMessage({ threadId: thread.id, message: "Half a", images: [] }),
    handlers: { SaveUnsentMessage: recording(saved) },
  })

  const composer = await screen.findByRole("textbox", { name: "Message" })
  await waitFor(() => expect(composer).toHaveProperty("textContent", "Half a"))
  await user.type(composer, " thought")

  await waitFor(() => expect(saved.at(-1)?.message).toBe("Half a thought"))
})

it("saves what the user was still writing when they switch to another Thread", async () => {
  const saved: Array<{ threadId: string; message: string }> = []

  const { user } = mount({
    seed: seedThreads([otherThread]),
    handlers: { SaveUnsentMessage: recording(saved) },
  })

  const composer = await screen.findByRole("textbox", { name: "Message" })
  await user.type(composer.firstElementChild!, "Half a thought")
  await user.click(await screen.findByRole("link", { name: otherThread.name }))

  await waitFor(() =>
    expect(saved.at(-1)).toMatchObject({ threadId: thread.id, message: "Half a thought" }),
  )
})

const inSandboxWith = (reach: SandboxReach) =>
  new Thread({
    ...threadFields,
    place: SandboxPlace.make({ providerId: "fake" }),
    harness: "claude-code",
    permissionMode: "bypassPermissions",
    sandbox: new SandboxStatus({ expiresAt: DateTime.makeUnsafe("2026-10-28T12:00:00Z"), reach }),
  })

it("dims a Sandbox Thread Glass can't reach, and makes one whose Sandbox expired read-only", async () => {
  const reached: Array<string> = []

  const { user } = mount({
    handlers: {
      WatchThreads: () => threadChanges(Stream.make([inSandboxWith("unreachable")])),
      ReachSandbox: ({ threadId }) =>
        Effect.sync(() => {
          reached.push(threadId)
        }),
    },
  })

  const link = await screen.findByRole("link", { description: /Can't reach its Sandbox · Expires/ })
  expect(link.className).toContain("opacity-60")
  expect(
    await screen.findByText(
      /Glass can't reach this Thread's Sandbox. Once it answers, Glass fills in what its agent did./,
    ),
  ).toBeTruthy()
  expect(await screen.findByRole("textbox", { name: "Message" })).toBeTruthy()

  await user.click(screen.getByRole("button", { name: "Try again" }))
  await waitFor(() => expect(reached).toEqual([threadFields.id]))

  cleanup()

  const expired = new Thread({
    ...otherThreadFields,
    place: SandboxPlace.make({ providerId: "fake" }),
    harness: "claude-code",
    permissionMode: "bypassPermissions",
  })

  const gone = Gone.make({
    state: null,
    token: "host-token",
    expiresAt: DateTime.makeUnsafe("2026-10-28T12:00:00Z"),
    reason: "expired",
  })

  mount(
    {
      seed: Effect.andThen(seedThreads([expired]), seedSandboxRecord(expired.id, gone)),
    },
    `/threads/${expired.id}`,
  )

  expect(
    await screen.findByText(
      "This Thread's Sandbox expired, so it can't take messages. Its transcript stays until you settle and remove it.",
    ),
  ).toBeTruthy()
  expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull()
  expect(await screen.findByRole("link", { description: /Sandbox expired/ })).toBeTruthy()
})

const flaky = new ToDo({ id: 1, title: "Fix the flaky test", notes: "", done: false })

const addToDos =
  (...titles: ReadonlyArray<string>) =>
  (client: Client) =>
    Effect.forEach(titles, (title) => client.AddToDo({ title, notes: "", images: [] }), {
      discard: true,
    })

it("mentions an open To-do picked after @, and shows the Mention as its title", async () => {
  const sent: Array<string> = []

  const { user } = mount({
    setup: (client) =>
      addToDos(
        flaky.title,
        "Fix the docs",
        "Write the release notes",
      )(client).pipe(Effect.andThen(client.SetToDoDone({ id: 2, done: true }))),
    seed: seeded(
      ...turnEvents({
        id: "turn-1",
        message: `Earlier: ${toDoMention(flaky)}`,
        context: null,
        sentAt,
        parts: [],
        ended: { at: sentAt, ending: TurnDone.make({}) },
      }),
    ),
    handlers: { SendMessage: sending(sent) },
  })

  const transcript = await screen.findByRole("region", { name: "Transcript" })
  expect(await within(transcript).findByText("Fix the flaky test")).toBeTruthy()
  expect(within(transcript).queryByText(/glass:\/\//)).toBeNull()

  const composer = await screen.findByRole("textbox", { name: "Message" })
  await user.type(composer, "Look at @fix")
  await waitFor(async () =>
    expect(
      within(await screen.findByRole("listbox", { name: "Mentions" }))
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["Fix the flaky test"]),
  )

  await user.keyboard("{Enter}")
  expect(screen.queryByRole("listbox", { name: "Mentions" })).toBeNull()
  await user.type(composer, "now{Enter}")

  await waitFor(() => expect(sent).toEqual([`Look at ${toDoMention(flaky)} now`]))
})

it("searches only after @ and drops the previous file choices as typing continues", async () => {
  const queries: Array<string> = []
  const pending = Deferred.makeUnsafe<void>()

  const { user } = mount({
    handlers: {
      SearchThreadFiles: ({ query }) => {
        queries.push(query)

        return query === "foob"
          ? Deferred.await(pending).pipe(Effect.as(["foobar.ts"]))
          : Effect.succeed(["foo.ts"])
      },
    },
  })

  const composer = await screen.findByRole("textbox", { name: "Message" })
  await user.type(composer, "Open ")
  expect(queries).toEqual([])
  await user.keyboard("@FOO")
  await screen.findByRole("option", { name: "foo.ts" })
  const remove = vi.spyOn(composer, "removeAttribute")
  onTestFinished(() => remove.mockRestore())
  await user.keyboard("b")
  await waitFor(() => expect(queries).toContain("foob"))
  expect(screen.getByText("Searching files…")).toBeTruthy()
  expect(screen.queryByText("foo.ts")).toBeNull()
  Deferred.doneUnsafe(pending, Exit.void)
  await screen.findByRole("option", { name: "foobar.ts" })
  expect(remove).not.toHaveBeenCalledWith("aria-controls")
})

it("offers the Thread's files after its To-dos, those named after what's typed first", async () => {
  const sent: Array<string> = []

  const { user } = mount({
    setup: addToDos(flaky.title),
    handlers: {
      SearchThreadFiles: ({ query }) =>
        Effect.succeed(query === "fix" ? ["src/fix.ts", "fixtures/readme.md"] : []),
      SendMessage: sending(sent),
    },
  })

  const composer = await screen.findByRole("textbox", { name: "Message" })
  await user.type(composer, "Open @fix")
  await waitFor(async () =>
    expect(
      within(await screen.findByRole("listbox", { name: "Mentions" }))
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["Fix the flaky test", "fix.tssrc", "readme.mdfixtures"]),
  )

  await user.keyboard("{ArrowDown}{Enter}")
  await user.type(composer, "{Enter}")

  await waitFor(() => expect(sent).toEqual([`Open ${fileMention("src/fix.ts")}`]))
})

it("offers matching models before files, and mentions the one picked with its harness", async () => {
  const sent: Array<string> = []

  const { user } = mount({
    handlers: {
      SearchThreadFiles: () => Effect.succeed(["gpt.ts"]),
      SendMessage: sending(sent),
    },
  })

  const composer = await screen.findByRole("textbox", { name: "Message" })
  await user.type(composer, "Ask @gpt")
  await waitFor(() =>
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "gpt-testpi",
      "GPT CodexCodex",
      "gpt.ts",
    ]),
  )

  await user.keyboard("{Enter}")
  await user.type(composer, "to review{Enter}")

  await waitFor(() =>
    expect(sent).toEqual(["Ask [gpt-test](glass://model/pi/glass-test%2Fgpt-test) to review"]),
  )
})

it("keeps the To-do choices closed after Escape, so Enter sends the @ as written", async () => {
  const sent: Array<string> = []

  const { user } = mount({ setup: addToDos(flaky.title), handlers: { SendMessage: sending(sent) } })

  const composer = await screen.findByRole("textbox", { name: "Message" })
  await user.type(composer, "Ping @f")
  await screen.findByRole("listbox", { name: "Mentions" })
  fireEvent.keyDown(composer, { key: "Escape", keyCode: 27 })
  expect(screen.queryByRole("listbox", { name: "Mentions" })).toBeNull()
  await user.keyboard("{Enter}")

  await waitFor(() => expect(sent).toEqual(["Ping @f"]))
})

it("offers the commands again for a / typed after an earlier / was dismissed", async () => {
  const { user } = mount({
    handlers: {
      ListThreadCommands: () =>
        Effect.succeed([{ name: "greet", description: "Greets the user by name." }]),
    },
  })

  const composer = await screen.findByRole("textbox", { name: "Message" })
  await user.type(composer, "/")
  await screen.findByRole("listbox", { name: "Commands" })
  await user.keyboard("{Escape}")
  expect(screen.queryByRole("listbox", { name: "Commands" })).toBeNull()
  await user.keyboard("g")
  expect(screen.queryByRole("listbox", { name: "Commands" })).toBeNull()

  await user.keyboard("{Backspace}{Backspace}/")

  expect(await screen.findByRole("listbox", { name: "Commands" })).toBeTruthy()
})

const emptyPicker = async () => {
  const searches: Array<string> = []

  const { user } = mount({
    handlers: {
      SearchThreadFiles: ({ query }) => {
        searches.push(query)

        return Effect.succeed([])
      },
    },
  })

  const composer = await screen.findByRole("textbox", { name: "Message" })
  await user.click(composer)
  const warn = vi.spyOn(console, "warn")
  onTestFinished(() => warn.mockRestore())
  vi.useFakeTimers()
  onTestFinished(() => void vi.useRealTimers())

  const paste = async (text: string) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData("text/plain", text)
    fireEvent.paste(composer, { clipboardData })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000)
    })

    expect(screen.queryByRole("listbox")).toBeNull()
    expect(warn).not.toHaveBeenCalledWith(expect.stringMatching(/trigger-menu.*asked to open/))
  }

  return { composer, paste, searches }
}

it("refuses the menu's request to open for a slash inside a message", async () => {
  const { composer, paste } = await emptyPicker()
  await paste("run /gr")
  expect(composer.textContent).toBe("run /gr")
})

it("keeps empty mention searches quiet even when the result is cached", async () => {
  const { composer, paste, searches } = await emptyPicker()
  await paste("@zz")
  await paste("z")
  await paste(" ")
  await paste("@zz")
  await paste("z")
  expect(composer.textContent).toBe("@zzz @zzz")
  expect(searches).toEqual(["zz", "zzz"])
})

it("offers the harness's commands after a leading /, and only there", async () => {
  const sent: Array<string> = []

  const { user } = mount({
    handlers: {
      ListThreadCommands: () =>
        Effect.succeed([
          { name: "greet", description: "Greets the user by name." },
          { name: "review", description: "Reviews the diff." },
        ]),
      SendMessage: sending(sent),
    },
  })

  const composer = await screen.findByRole("textbox", { name: "Message" })
  await user.type(composer, "/gr")
  await waitFor(async () =>
    expect(
      within(await screen.findByRole("listbox", { name: "Commands" }))
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["/greetGreets the user by name."]),
  )

  await user.keyboard("{Enter}")
  expect(screen.queryByRole("listbox", { name: "Commands" })).toBeNull()
  await user.type(composer, "Ada{Enter}")
  await waitFor(() => expect(sent).toEqual(["/greet Ada"]))

  await user.type(composer, "Run /gr")
  expect(screen.queryByRole("listbox", { name: "Commands" })).toBeNull()
})

const optionsIn = async (label: string) =>
  within(await screen.findByRole("listbox", { name: label }))
    .getAllByRole("option")
    .map((option) => option.textContent)

it("offers skills after a $, or a / inside the message, and names them with a $", async () => {
  const sent: Array<string> = []

  const { user } = mount({
    handlers: {
      ListThreadCommands: () =>
        Effect.succeed([
          { name: "skill:greet", description: "Greets the user by name.", skill: "greet" },
          { name: "grow", description: "Grows the diff." },
        ]),
      SendMessage: sending(sent),
    },
  })

  const composer = await screen.findByRole("textbox", { name: "Message" })

  await user.type(composer, "Please $gr")
  expect(await optionsIn("Skills")).toEqual(["$greetGreets the user by name."])
  await user.keyboard("{Enter}")
  const [sigil, name] = await within(composer).findAllByTitle("Greets the user by name.")
  expect(sigil?.textContent).toBe("$")
  expect(sigil?.classList).toContain("text-transparent")
  expect(name?.textContent).toBe("greet")

  await user.type(composer, "then /gr")
  expect(await optionsIn("Skills")).toEqual(["$greetGreets the user by name."])
  await user.keyboard("{Enter}")
  await user.type(composer, "again{Enter}")

  await waitFor(() => expect(sent).toEqual(["Please $greet then $greet again"]))
})

it("lets an agent read the open commands picker and choose a command by inserting its value", async () => {
  const sent: Array<string> = []

  const { user } = mount({
    handlers: {
      ListThreadCommands: () =>
        Effect.succeed([
          { name: "greet", description: "Greets the user by name." },
          { name: "review", description: "Reviews the diff." },
        ]),
      SendMessage: sending(sent),
    },
  })

  const composer = await screen.findByRole("textbox", { name: "Message" })
  await user.type(composer, "/")
  await screen.findByRole("listbox", { name: "Commands" })
  const agent = createAgent()

  const entry = agent.snapshot().find(({ component }) => component === "trigger-menu")
  expect(entry).toMatchObject({ open: true })
  expect(await agent.query({ within: entry!.ref })).toMatchObject([
    { items: [{ value: "greet" }, { value: "review" }] },
  ])

  const result = await agent.act({
    steps: [{ ref: entry!.ref, action: "insert", args: ["review"] }],
  })

  expect(result.error).toBeUndefined()
  expect(screen.queryByRole("listbox", { name: "Commands" })).toBeNull()

  const literal = await agent.act({
    steps: [{ ref: entry!.ref, action: "insert", args: ["review"] }],
  })

  expect(literal.error).toBeUndefined()
  await user.type(composer, "{Enter}")
  await waitFor(() => expect(sent).toEqual(["/review review"]))
})

it("closes the commands picker once nothing matches, so Enter sends what was typed", async () => {
  const sent: Array<string> = []

  const { user } = mount({
    handlers: {
      ListThreadCommands: () =>
        Effect.succeed([{ name: "greet", description: "Greets the user by name." }]),
      SendMessage: sending(sent),
    },
  })

  const composer = await screen.findByRole("textbox", { name: "Message" })
  await user.type(composer, "/")
  await screen.findByRole("listbox", { name: "Commands" })
  await user.type(composer, "z")
  await waitFor(() => expect(screen.queryByRole("listbox", { name: "Commands" })).toBeNull())
  await user.type(composer, "{Enter}")
  await waitFor(() => expect(sent).toEqual(["/z"]))
})

it("keeps pasted lines and To-do mentions as written", async () => {
  const sent: Array<string> = []

  const pasted = `First\n\nThen ${toDoMention(flaky)} after`

  const { user } = mount({ handlers: { SendMessage: sending(sent) } })

  const composer = await screen.findByRole("textbox", { name: "Message" })
  await user.click(composer)
  await user.paste(pasted)
  expect(within(composer).getByText("Fix the flaky test")).toBeTruthy()
  await user.keyboard("{Enter}")

  await waitFor(() => expect(sent).toEqual([pasted]))
})

it("links the files a Turn named once it ends, and opens HTML in the Artifact view from the Thread's folder", async () => {
  const ended = Deferred.makeUnsafe<void>()
  const asked: Array<ReadonlyArray<string>> = []

  const { user } = mount({
    handlers: {
      FindThreadFiles: ({ paths }) =>
        Effect.sync(() => {
          asked.push(paths)

          return paths.filter((path) => path.endsWith(".html"))
        }),
      WatchTranscript: () =>
        Stream.make(
          TranscriptSnapshot.make({
            turns: [
              {
                ...runningTurn,
                parts: [TextPart.make({ text: "Built `docs/explainer.html` from `notes.md`." })],
              },
            ],
            queued: [],
            status: null,
          }),
        ).pipe(
          Stream.concat(
            Stream.fromEffect(
              Deferred.await(ended).pipe(
                Effect.as(
                  TurnEnded.make({
                    turnId: runningTurn.id,
                    ended: { at: DateTime.add(sentAt, { seconds: 3 }), ending: TurnDone.make({}) },
                  }),
                ),
              ),
            ),
          ),
        ),
    },
  })

  const transcript = await screen.findByRole("region", { name: "Transcript" })
  await within(transcript).findByText("docs/explainer.html")
  expect(within(transcript).queryByRole("button", { name: /docs\/explainer\.html/ })).toBeNull()

  Deferred.doneUnsafe(ended, Exit.void)

  await user.click(await within(transcript).findByRole("button", { name: "docs/explainer.html" }))
  expect(within(transcript).queryByRole("button", { name: "notes.md" })).toBeNull()
  expect(asked).toContainEqual(["docs/explainer.html", "notes.md"])

  await screen.findByRole("dialog")
  const { page, loaded } = attachPage()

  expect(page.getAttribute("partition")).toBe(BROWSER_PARTITION)
  await waitFor(() => expect(loaded).toEqual([threadFileAddress(thread.id, "docs/explainer.html")]))
})

it("lists a Thread's Highlights, opens each where it belongs, and returns to its row on close", async () => {
  const { user } = mount({
    handlers: {
      WatchHighlights: () =>
        Stream.make({
          pinned: [
            {
              title: "Mockup",
              note: "Is the headline too long?",
              target: "mock.html",
              turnId: "turn-1",
            },
            {
              title: "Preview",
              note: "Try it by keyboard.",
              target: "http://localhost:4321/pricing",
              turnId: "turn-1",
            },
          ],
          files: [{ path: "docs/plan.md", turnId: "turn-1" }],
        }).pipe(Stream.concat(Stream.never)),
      GetThreadFile: () => Effect.succeed(TextFile.make({ text: "# The plan" })),
    },
  })

  await user.click(await screen.findByRole("button", { name: "Details" }))
  await user.click(await screen.findByRole("button", { name: "Highlights 3" }))

  const pane = await screen.findByRole("tabpanel", { name: "Highlights" })
  const pinned = within(within(pane).getByRole("region", { name: "Pinned" }))
  expect(pinned.getAllByRole("button").map(({ textContent }) => textContent)).toEqual([
    "MockupIs the headline too long?mock.html",
    "PreviewTry it by keyboard.localhost:4321/pricing",
  ])

  await user.click(within(pane).getByRole("button", { name: /plan\.md/ }))
  const file = await screen.findByRole("tabpanel", { name: "plan.md" })
  expect(await within(file).findByRole("heading", { name: "The plan" })).toBeTruthy()

  await user.click(screen.getByRole("button", { name: "Close plan.md" }))
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /plan\.md/ })),
  )

  await user.click(screen.getByRole("button", { name: /Preview/ }))
  await screen.findByRole("dialog")
  const { loaded } = attachPage()
  await waitFor(() => expect(loaded).toEqual(["http://localhost:4321/pricing"]))
})

it("leaves focus in the Browser pane that the Details card opened", async () => {
  const { user } = mount()
  await user.click(await screen.findByRole("button", { name: "Details" }))
  await user.click(await screen.findByRole("button", { name: "Browser" }))
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Details" })).toBeNull())
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Address" }))
})

it.each([
  { how: "Escape", close: (user: UserEvent) => user.keyboard("{Escape}") },
  {
    how: "opening Changes",
    close: (user: UserEvent) => user.click(screen.getByRole("button", { name: "Changes" })),
  },
])("returns focus to the Details button after $how closes its card", async ({ close }) => {
  const { user } = mount()
  const details = await screen.findByRole("button", { name: "Details" })
  await user.click(details)
  const card = await screen.findByRole("dialog", { name: "Details" })
  await waitFor(() => expect(card.contains(document.activeElement)).toBe(true))
  await close(user)
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Details" })).toBeNull())
  expect(document.activeElement).toBe(details)
})

it("leaves the message box focused when a pin arrives while Highlights is open", async () => {
  const arrives = Deferred.makeUnsafe<void>()
  const first = { title: "Mockup", note: "Too long?", target: "mock.html", turnId: "turn-1" }
  const second = { title: "Findings", note: "Start here.", target: "findings.md", turnId: "turn-1" }

  const { user } = mount({
    handlers: {
      WatchHighlights: () =>
        Stream.make({ pinned: [first], files: [] }).pipe(
          Stream.concat(
            Stream.fromEffect(
              Deferred.await(arrives).pipe(Effect.as({ pinned: [second, first], files: [] })),
            ),
          ),
          Stream.concat(Stream.never),
        ),
    },
  })

  await user.click(await screen.findByRole("button", { name: "Details" }))
  await user.click(await screen.findByRole("button", { name: "Highlights 1" }))
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /Mockup/ })),
  )

  const composer = screen.getByRole("textbox", { name: "Message" })
  await user.click(composer)
  Deferred.doneUnsafe(arrives, Exit.void)
  await screen.findByRole("button", { name: /Findings/ })
  expect(document.activeElement).toBe(composer)
})

it("keeps code readable before it scrolls into view and highlights it on arrival", async () => {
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

  const highlighter = await loadHighlighter("ts")
  const highlight = vi.spyOn(highlighter!, "highlight")
  onTestFinished(() => highlight.mockRestore())
  const code = "const answer = 42"
  mount({ seed: replied("```ts\n" + code + "\n```") })
  const block = (await screen.findByText(code)).closest("pre")!
  expect(highlight).not.toHaveBeenCalled()

  reveal.get(block)!()
  await waitFor(() => expect(highlight).toHaveBeenCalled())
  expect(block.textContent).toBe(code)
})

const fileTurn = (text: string) => {
  const nextEnded = Deferred.makeUnsafe<void>()
  const nextTurn = { ...runningTurn, id: "turn-2" }

  const watch = () =>
    Stream.make(
      TranscriptSnapshot.make({
        turns: [
          {
            ...runningTurn,
            parts: [TextPart.make({ text })],
            ended: { at: sentAt, ending: TurnDone.make({}) },
          },
          nextTurn,
        ],
        queued: [],
        status: null,
      }),
    ).pipe(
      Stream.concat(
        Stream.fromEffect(
          Deferred.await(nextEnded).pipe(
            Effect.as(
              TurnEnded.make({
                turnId: nextTurn.id,
                ended: { at: DateTime.add(sentAt, { seconds: 3 }), ending: TurnDone.make({}) },
              }),
            ),
          ),
        ),
      ),
    )

  return { watch, finish: () => Deferred.doneUnsafe(nextEnded, Exit.void) }
}

it("refreshes an open text file when a Turn ends and reads ordinary Markdown escapes", async () => {
  const turn = fileTurn("See [source](src/hello\\(world\\).ts).")

  const viewport = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("overflow-auto") ? new DOMRect(0, 0, 700, 500) : new DOMRect()
    })

  onTestFinished(() => viewport.mockRestore())
  let contents = "export const original = 1"

  const { user } = mount({
    handlers: {
      FindThreadFiles: ({ paths }) =>
        Effect.succeed(paths.filter((path) => path === "src/hello(world).ts")),
      GetThreadFile: () => Effect.succeed(TextFile.make({ text: contents })),
      WatchTranscript: turn.watch,
    },
  })

  await user.click(await screen.findByRole("button", { name: "source" }))
  const pane = await screen.findByRole("tabpanel", { name: "hello(world).ts" })

  const line = () =>
    pane.querySelector("diffs-container")?.shadowRoot?.querySelector("[data-line]")?.textContent

  await waitFor(() => expect(line()).toBe(contents))
  contents = "export const updated = 2"
  turn.finish()
  await waitFor(() => expect(line()).toBe(contents))
})

it("shows a Turn's Markdown images and links to Windows paths in the Thread's folder, rereading images when a Turn ends", async () => {
  const turn = fileTurn(
    "![The picker](C:\\work\\.verify\\picker.png)\n\nSee [the log](C:\\work\\.verify\\run.log:12).",
  )

  const read: Array<string> = []

  const { user } = mount({
    handlers: {
      FindThreadFiles: ({ paths }) => Effect.succeed(paths),
      GetThreadFile: ({ path }) =>
        Effect.sync(() => {
          read.push(path)

          return path.endsWith(".png")
            ? ImageFile.make({ mediaType: "image/png", data: `shot${read.length}` })
            : TextFile.make({ text: "ran 3 tests" })
        }),
      WatchTranscript: turn.watch,
    },
  })

  const transcript = await screen.findByRole("region", { name: "Transcript" })
  await within(transcript).findByRole("img", { name: "The picker" })

  const shown = () =>
    within(transcript).getByRole("img", { name: "The picker" }).getAttribute("src")

  expect(shown()).toBe("data:image/png;base64,shot1")
  expect(within(transcript).queryByText(/\[blocked\]/)).toBeNull()

  turn.finish()

  await waitFor(() => expect(shown()).toBe("data:image/png;base64,shot2"))

  await user.click(within(transcript).getByRole("button", { name: "The picker" }))

  const viewer = await screen.findByRole("dialog", { name: "The picker" })
  expect(within(viewer).getByRole("img").getAttribute("src")).toBe("data:image/png;base64,shot2")
  expect(screen.queryByRole("complementary", { name: "Side panel" })).toBeNull()

  await user.keyboard("{Escape}")
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

  await user.click(await within(transcript).findByRole("button", { name: "the log" }))

  await screen.findByRole("tabpanel", { name: "run.log" })
  await waitFor(() =>
    expect(read).toEqual([
      "C:\\work\\.verify\\picker.png",
      "C:\\work\\.verify\\picker.png",
      "C:\\work\\.verify\\run.log",
    ]),
  )
})

const pickerShown = () => screen.getByRole("img", { name: "The picker" }).getAttribute("src")

it("rereads an image shown after some work once its own Turn ends, though the reply is laid out anew", async () => {
  const ended = Deferred.makeUnsafe<void>()
  let reads = 0

  mount({
    handlers: {
      GetThreadFile: () =>
        Effect.sync(() => {
          reads += 1

          return ImageFile.make({ mediaType: "image/png", data: `shot${reads}` })
        }),
      WatchTranscript: () =>
        Stream.make(
          TranscriptSnapshot.make({
            turns: [
              {
                ...runningTurn,
                parts: [
                  ThinkingPart.make({ text: "Draw it first." }),
                  TextPart.make({ text: "![The picker](out/picker.png)" }),
                ],
              },
            ],
            queued: [],
            status: null,
          }),
        ).pipe(
          Stream.concat(
            Stream.fromEffect(
              Deferred.await(ended).pipe(
                Effect.as(
                  TurnEnded.make({
                    turnId: runningTurn.id,
                    ended: { at: DateTime.add(sentAt, { seconds: 3 }), ending: TurnDone.make({}) },
                  }),
                ),
              ),
            ),
          ),
        ),
    },
  })

  await screen.findByRole("img", { name: "The picker" })
  expect(pickerShown()).toBe("data:image/png;base64,shot1")

  Deferred.doneUnsafe(ended, Exit.void)

  await waitFor(() => expect(pickerShown()).toBe("data:image/png;base64,shot2"))
  expect(reads).toBe(2)
})

it("opens an image in the Artifact view, and from there in the image viewer", async () => {
  const { user } = mount({
    seed: replied("Screenshot: `.verify/after.png`."),
    handlers: {
      FindThreadFiles: ({ paths }) => Effect.succeed(paths),
      GetThreadFile: () => Effect.succeed(ImageFile.make({ mediaType: "image/png", data: "shot" })),
    },
  })

  await user.click(await screen.findByRole("button", { name: ".verify/after.png" }))

  const view = await screen.findByRole("dialog", { name: "after.png" })
  await user.click(await within(view).findByRole("button", { name: "after.png" }))

  const viewer = await waitFor(() => {
    const top = screen.getAllByRole("dialog", { name: "after.png" }).at(-1)!
    expect(top).not.toBe(view)

    return top
  })

  expect(within(viewer).getByRole("img").getAttribute("src")).toBe("data:image/png;base64,shot")
})

it("opens a local Thread's PDF in its default app and shows its other files in their folder", async () => {
  const openFile = vi.fn<typeof window.glass.openFile>().mockResolvedValue()
  const showInFolder = vi.fn<typeof window.glass.showInFolder>().mockResolvedValue()
  vi.stubGlobal("glass", { openFile, showInFolder })
  onTestFinished(() => void vi.unstubAllGlobals())

  const { user } = mount({
    seed: replied("Printed `demo.pdf` from `run.log`."),
    handlers: {
      FindThreadFiles: ({ paths }) => Effect.succeed(paths),
      GetThreadFile: () => Effect.succeed(TextFile.make({ text: "ran" })),
      LocateThreadFile: ({ path }) => Effect.succeed(`/work/${path}`),
    },
  })

  await user.click(await screen.findByRole("button", { name: "demo.pdf" }))
  await waitFor(() => expect(openFile.mock.calls).toEqual([["/work/demo.pdf"]]))
  expect(screen.queryByRole("tabpanel", { name: "demo.pdf" })).toBeNull()

  await user.click(screen.getByRole("button", { name: "run.log" }))
  const pane = await screen.findByRole("tabpanel", { name: "run.log" })
  await user.click(within(pane).getByRole("button", { name: "Show in folder" }))
  await waitFor(() => expect(showInFolder.mock.calls).toEqual([["/work/run.log"]]))
  expect(openFile).toHaveBeenCalledOnce()
})

it("plays a video in the Artifact view, pausing it on another Artifact and picking up a new recording where the user stopped", async () => {
  vi.stubGlobal("glass", {
    backendEndpoint: async () => ({ url: "ws://127.0.0.1:4000/rpc", token: "secret" }),
  })
  const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockReturnValue()
  onTestFinished(() => {
    vi.unstubAllGlobals()
    pause.mockRestore()
  })

  const turn = fileTurn("Recorded `out/demo run.webm`, or [the recording](<out/demo run.webm>).")

  const { user } = mount({
    handlers: {
      FindThreadFiles: ({ paths }) => Effect.succeed(paths),
      GetThreadFile: () => Effect.succeed(ImageFile.make({ mediaType: "image/png", data: "shot" })),
      WatchTranscript: turn.watch,
      WatchHighlights: () =>
        Stream.make({
          pinned: [],
          files: [
            { path: "out/demo run.webm", turnId: "turn-1" },
            { path: "chart.png", turnId: "turn-1" },
          ],
        }).pipe(Stream.concat(Stream.never)),
    },
  })

  await user.click(await screen.findByRole("button", { name: "the recording" }))

  const view = within(await screen.findByRole("dialog"))
  const video = await view.findByLabelText<HTMLVideoElement>("demo run.webm")
  const first = video.src
  expect(first).toContain(
    `http://127.0.0.1:4000/thread-files/local/${thread.id}/out%2Fdemo%20run.webm?token=secret&`,
  )

  Object.defineProperty(video, "readyState", { value: HTMLMediaElement.HAVE_METADATA })
  fireEvent.play(video)
  video.currentTime = 12
  turn.finish()
  await waitFor(() => expect(view.queryByRole("button", { name: "Stop" })).toBeNull())
  expect(video.src).toBe(first)

  await user.click(view.getByRole("button", { name: "Next" }))
  expect(pause).toHaveBeenCalled()
  fireEvent.pause(video)
  expect(video.src).toBe(first)

  await user.click(view.getByRole("button", { name: "Previous" }))
  await waitFor(() => expect(video.src).toMatch(/#t=12$/))
  expect(video.src.split("#")[0]).not.toBe(first.split("#")[0])

  fireEvent.error(video)
  expect(view.getByText(/Couldn't play this video/)).toBeTruthy()
  expect(view.getByRole("button", { name: "Open in its default app" })).toBeTruthy()
})

it("plays an embedded video in the reply, one at a time, and pauses it to expand it into the Artifact view", async () => {
  vi.stubGlobal("glass", {
    backendEndpoint: async () => ({ url: "ws://127.0.0.1:4000/rpc", token: "secret" }),
  })
  const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockReturnValue()

  onTestFinished(() => {
    vi.unstubAllGlobals()
    pause.mockRestore()
  })

  const { user } = mount({
    handlers: {
      FindThreadFiles: ({ paths }) => Effect.succeed(paths),
      WatchTranscript: fileTurn(
        "![How it works](C:\\work\\.glass\\demo.mp4)\n\n![The old way](out/old.webm)",
      ).watch,
    },
  })

  const transcript = within(await screen.findByRole("region", { name: "Transcript" }))
  const video = await transcript.findByLabelText<HTMLVideoElement>("How it works")
  const other = await transcript.findByLabelText<HTMLVideoElement>("The old way")
  expect(video.src).toContain(
    `/thread-files/local/${thread.id}/${encodeURIComponent("C:\\work\\.glass\\demo.mp4")}?`,
  )

  fireEvent.play(video)
  expect(pause.mock.contexts).toEqual([other])

  await user.click(transcript.getByRole("button", { name: "Expand How it works" }))
  expect(pause.mock.contexts).toEqual([other, video])

  const view = within(await screen.findByRole("dialog"))
  expect(await view.findByLabelText("demo.mp4")).toBeTruthy()
})

it("tries a Sandbox's video again from where it stopped playing", async () => {
  vi.stubGlobal("glass", {
    backendEndpoint: async () => ({ url: "ws://127.0.0.1:4000/rpc", token: "secret" }),
  })
  onTestFinished(() => {
    vi.unstubAllGlobals()
  })

  const { user } = mount({
    handlers: {
      WatchThreads: () => threadChanges(Stream.make([inSandboxWith("reachable")])),
      FindThreadFiles: ({ paths }) => Effect.succeed(paths),
      WatchTranscript: fileTurn("Recorded `demo.webm`.").watch,
    },
  })

  await user.click(await screen.findByRole("button", { name: "demo.webm" }))

  const view = within(await screen.findByRole("dialog"))
  const video = await view.findByLabelText<HTMLVideoElement>("demo.webm")

  Object.defineProperty(video, "readyState", { value: HTMLMediaElement.HAVE_METADATA })
  video.currentTime = 12
  fireEvent.error(video)
  await user.click(view.getByRole("button", { name: "Try again" }))

  expect(view.getByLabelText<HTMLVideoElement>("demo.webm").src).toMatch(/#t=12$/)
})

it("reloads an HTML file in the Artifact view when the next Turn ends, as the agent may have changed it", async () => {
  const turn = fileTurn("Wrote `docs/plan.html`.")

  const { user } = mount({
    handlers: {
      FindThreadFiles: ({ paths }) => Effect.succeed(paths),
      WatchTranscript: turn.watch,
    },
  })

  await user.click(await screen.findByRole("button", { name: "docs/plan.html" }))

  await screen.findByRole("dialog")
  const { navigate, reloads } = attachPage()

  navigate(threadFileAddress(thread.id, "docs/plan.html"))
  expect(reloads()).toBe(0)

  turn.finish()

  await waitFor(() => expect(reloads()).toBe(1))
})

it("drops an unsaved Feedback note's editor when the page loads again, as its part is gone", async () => {
  const { user } = mount({
    seed: replied("Wrote `docs/plan.html`."),
    handlers: { FindThreadFiles: ({ paths }) => Effect.succeed(paths) },
  })

  await user.click(await screen.findByRole("button", { name: "docs/plan.html" }))

  await screen.findByRole("dialog")
  const { navigate, fromPage, toPage } = attachPage()
  navigate(threadFileAddress(thread.id, "docs/plan.html"))
  fromPage({ type: "ready" })
  await waitFor(() => expect(toPage).not.toHaveLength(0))
  fromPage({
    type: "part",
    pick: 1,
    part: PageText.make({ selector: "body > p", heading: null, excerpt: "five per minute" }),
    rect: { top: 10, left: 10, bottom: 30, right: 200 },
  })

  const editor = await screen.findByRole("textbox", {
    name: "Feedback on the selected part of the page",
  })

  await user.type(editor, "Make this ten")

  fromPage({ type: "ready" })

  await waitFor(() =>
    expect(
      screen.queryByRole("textbox", { name: "Feedback on the selected part of the page" }),
    ).toBeNull(),
  )
})

const openInBrowserPane = async (user: ReturnType<typeof userEvent.setup>, address: string) => {
  await user.click(await screen.findByRole("button", { name: "Details" }))
  await user.click(await screen.findByRole("button", { name: "Browser" }))
  await screen.findByRole("tabpanel", { name: "Browser" })
  const page = attachPage()
  await user.type(screen.getByRole("textbox", { name: "Address" }), `${address}{Enter}`)
  await waitFor(() => expect(page.loaded).toEqual([address]))
}

const tabNames = () => screen.getAllByRole("tab").map(({ textContent }) => textContent)

it("keeps each open pane in a tab, as the user left it, until the user closes it", async () => {
  const { user } = mount()

  await openInBrowserPane(user, "http://localhost:3000/settings")
  const page = document.querySelector("webview")

  await user.click(screen.getByRole("button", { name: "New tab" }))
  await screen.findByRole("tabpanel", { name: "New tab" })
  await user.keyboard("d")
  await screen.findByRole("tabpanel", { name: "Changes" })
  expect(tabNames()).toEqual(["Browser", "Changes"])

  await user.keyboard("{Control>}d{/Control}")
  expect(screen.queryByRole("complementary", { name: "Side panel" })).toBeNull()
  await user.keyboard("{Control>}d{/Control}")
  await screen.findByRole("tabpanel", { name: "Changes" })
  expect(tabNames()).toEqual(["Browser", "Changes"])
  expect(document.querySelector("webview")).not.toBe(page)

  const shownAgain = document.querySelector("webview")
  await user.click(screen.getByRole("tab", { name: "Browser" }))
  await screen.findByRole("tabpanel", { name: "Browser" })
  expect(document.querySelector("webview")).toBe(shownAgain)

  await user.click(screen.getByRole("button", { name: "Close Browser" }))
  await screen.findByRole("tabpanel", { name: "Changes" })
  await user.click(screen.getByRole("button", { name: "Close Changes" }))
  expect(screen.queryByRole("complementary", { name: "Side panel" })).toBeNull()
})

it("closes a Thread's Browser pane when the user leaves the Thread", async () => {
  const { user } = mount({ seed: seedThreads([otherThread]) })

  await openInBrowserPane(user, "http://localhost:3000/settings")

  await user.click(await screen.findByRole("link", { name: otherThread.name }))
  await screen.findByRole("heading", { name: otherThread.name })
  await user.click(screen.getByRole("link", { name: thread.name }))
  await screen.findByRole("heading", { name: thread.name })

  expect(screen.queryByRole("tabpanel", { name: "Browser" })).toBeNull()
})

it("leaves a Feedback note on the part of a page in the Artifact view the page reports, and sends it with the next message", async () => {
  const saved: Array<{ note: FeedbackNote }> = []
  const sent: Array<{ message: string; feedback: ReadonlyArray<string> }> = []

  const { user } = mount({
    seed: replied("Wrote `docs/plan.html`."),
    handlers: {
      FindThreadFiles: ({ paths }) => Effect.succeed(paths),
      SaveFeedbackNote: recording(saved),
      SendMessage: ({ message, feedback }) =>
        Effect.sync(() => void sent.push({ message, feedback })),
    },
  })

  await user.click(await screen.findByRole("button", { name: "docs/plan.html" }))

  const view = within(await screen.findByRole("dialog"))
  const { toPage, navigate, fromPage } = attachPage()
  navigate(threadFileAddress(thread.id, "docs/plan.html"))

  const part = PageText.make({
    selector: "body > p",
    heading: null,
    excerpt: "refill of five per minute",
  })

  fromPage({ type: "ready" })
  await waitFor(() => expect(toPage.at(-1)).toEqual({ notes: [], mode: { type: "reading" } }))

  fromPage({ type: "part", pick: 1, part, rect: { top: 10, left: 10, bottom: 30, right: 200 } })

  await user.type(
    await screen.findByRole("textbox", { name: "Feedback on the selected part of the page" }),
    "Make this ten",
  )
  await user.keyboard("{Control>}{Enter}{/Control}")

  const attached = await view.findByRole("region", { name: "Feedback attached to this message" })
  await user.click(within(attached).getByText("1 Feedback note attached to this message"))
  expect(within(attached).getByText("docs/plan.html · “refill of five per minute”")).toBeTruthy()
  expect(within(attached).getByText("Make this ten")).toBeTruthy()

  const { note } = saved[0]!
  await waitFor(() =>
    expect(toPage.at(-1)).toEqual({ notes: [{ id: note.id, part }], mode: { type: "reading" } }),
  )

  fromPage({ type: "open", id: note.id, rect: { top: 10, left: 10, bottom: 30, right: 200 } })
  await screen.findByRole("form", { name: "Edit Feedback note" })
  await waitFor(() =>
    expect(view.getByRole("button", { name: "Send" }).hasAttribute("disabled")).toBe(true),
  )

  await user.click(screen.getByRole("button", { name: "Cancel" }))
  await user.type(view.getByRole("textbox", { name: "Message" }), "{Enter}")

  await waitFor(() => expect(sent).toEqual([{ message: "", feedback: [note.id] }]))
  await waitFor(() => expect(toPage.at(-1)).toEqual({ notes: [], mode: { type: "reading" } }))
})

it("keeps a Feedback note being written while the user pages away and back, and reloads its page only once it closes", async () => {
  const turn = fileTurn("Wrote `docs/plan.html`.")

  const { user } = mount({
    handlers: {
      FindThreadFiles: ({ paths }) => Effect.succeed(paths),
      GetThreadFile: () => Effect.succeed(ImageFile.make({ mediaType: "image/png", data: "shot" })),
      WatchTranscript: turn.watch,
      WatchHighlights: () =>
        Stream.make({
          pinned: [],
          files: [
            { path: "docs/plan.html", turnId: "turn-1" },
            { path: "chart.png", turnId: "turn-1" },
          ],
        }).pipe(Stream.concat(Stream.never)),
    },
  })

  await user.click(await screen.findByRole("button", { name: "docs/plan.html" }))

  const view = within(await screen.findByRole("dialog"))
  const { navigate, fromPage, toPage, reloads } = attachPage()
  navigate(threadFileAddress(thread.id, "docs/plan.html"))
  fromPage({ type: "ready" })
  await waitFor(() => expect(toPage).not.toHaveLength(0))
  fromPage({
    type: "part",
    pick: 1,
    part: PageText.make({ selector: "body > p", heading: null, excerpt: "five per minute" }),
    rect: { top: 10, left: 10, bottom: 30, right: 200 },
  })

  const note = { name: "Feedback on the selected part of the page" }
  await user.type(await view.findByRole("textbox", note), "Make this ten")

  await user.click(await view.findByRole("button", { name: "Next" }))
  expect(view.getByRole("heading", { name: "chart.png" })).toBeTruthy()
  expect(view.queryByRole("textbox", note)).toBeNull()

  expect(view.getByRole("button", { name: "Stop" })).toBeTruthy()
  turn.finish()
  await waitFor(() => expect(view.queryByRole("button", { name: "Stop" })).toBeNull())

  await user.click(view.getByRole("button", { name: "Previous" }))
  expect(view.getByRole<HTMLTextAreaElement>("textbox", note).value).toBe("Make this ten")
  expect(reloads()).toBe(0)

  await user.click(view.getByRole("button", { name: "Cancel" }))
  await waitFor(() => expect(reloads()).toBe(1))
})

it("returns to a link's page when the user clicks it again in the Artifact view, unless they're writing a Feedback note", async () => {
  const address = "http://localhost:3000/"

  const { user } = mount({
    handlers: {
      FindThreadFiles: ({ paths }) => Effect.succeed(paths),
      GetThreadFile: () => Effect.succeed(ImageFile.make({ mediaType: "image/png", data: "shot" })),
      WatchTranscript: fileTurn(
        `Running at [the app](${address}), drawn in [the chart](chart.png).`,
      ).watch,
    },
  })

  await user.click(await screen.findByRole("link", { name: "the app" }))

  const view = within(await screen.findByRole("dialog"))
  const { loaded, navigate, fromPage, toPage } = attachPage()
  await waitFor(() => expect(loaded).toEqual([address]))
  navigate(`${address}settings`)

  await user.click(await view.findByRole("button", { name: "the chart" }))
  await user.click(view.getByRole("link", { name: "the app" }))
  expect(loaded).toEqual([address])

  await user.click(view.getByRole("link", { name: "the app" }))
  await waitFor(() => expect(loaded).toEqual([address, address]))

  navigate(address)
  fromPage({ type: "ready" })
  await waitFor(() => expect(toPage).not.toHaveLength(0))
  fromPage({
    type: "part",
    pick: 1,
    part: PageText.make({ selector: "body > p", heading: null, excerpt: "five per minute" }),
    rect: { top: 10, left: 10, bottom: 30, right: 200 },
  })

  const note = { name: "Feedback on the selected part of the page" }
  await user.type(await view.findByRole("textbox", note), "Make this ten")
  await user.click(view.getByRole("link", { name: "the app" }))
  expect(view.getByRole<HTMLTextAreaElement>("textbox", note).value).toBe("Make this ten")
  expect(loaded).toEqual([address, address])
})

it("compares NamedPathsKey structurally and avoids redundant FindThreadFiles RPCs during streaming", async () => {
  const firstKey = NamedPathsKey.fromPaths(thread.id, ["a.ts", "b.ts"])
  const secondKey = NamedPathsKey.fromPaths(thread.id, ["a.ts", "b.ts"])
  const differentKey = NamedPathsKey.fromPaths(thread.id, ["a.ts", "c.ts"])

  expect(Equal.equals(firstKey, secondKey)).toBe(true)
  expect(Hash.hash(firstKey)).toBe(Hash.hash(secondKey))
  expect(foundFilesAtom(firstKey)).toBe(foundFilesAtom(secondKey))
  expect(Equal.equals(firstKey, differentKey)).toBe(false)

  const chunkOne = Deferred.makeUnsafe<void>()
  const chunkTwo = Deferred.makeUnsafe<void>()
  const finished = Deferred.makeUnsafe<void>()
  const findCalls: Array<ReadonlyArray<string>> = []

  const endedTurn: Turn = {
    id: "turn-ended",
    message: "Check files",
    images: [],
    context: null,
    feedback: [],
    sentAt,
    ended: { at: sentAt, ending: TurnDone.make({}) },
    parts: [TextPart.make({ text: "Looked at `src/app.ts`." })],
  }

  const liveTurn: Turn = {
    ...runningTurn,
    id: "turn-live",
    parts: [TextPart.make({ text: "Streaming " })],
  }

  mount({
    handlers: {
      FindThreadFiles: ({ paths }) =>
        Effect.sync(() => {
          findCalls.push(paths)

          return paths
        }),
      WatchTranscript: () =>
        Stream.make(
          TranscriptSnapshot.make({
            turns: [endedTurn, liveTurn],
            queued: [],
            status: null,
          }),
        ).pipe(
          Stream.concat(
            Stream.fromEffect(
              Deferred.await(chunkOne).pipe(
                Effect.as(PartAppended.make({ turnId: liveTurn.id, index: 0, text: "alpha " })),
              ),
            ),
          ),
          Stream.concat(
            Stream.fromEffect(
              Deferred.await(chunkTwo).pipe(
                Effect.as(
                  PartAppended.make({
                    turnId: liveTurn.id,
                    index: 0,
                    text: "beta `src/next.ts`",
                  }),
                ),
              ),
            ),
          ),
          Stream.concat(
            Stream.fromEffect(
              Deferred.await(finished).pipe(
                Effect.as(
                  TurnEnded.make({
                    turnId: liveTurn.id,
                    ended: { at: DateTime.add(sentAt, { seconds: 5 }), ending: TurnDone.make({}) },
                  }),
                ),
              ),
            ),
          ),
        ),
    },
  })

  const transcript = await screen.findByRole("region", { name: "Transcript" })
  await within(transcript).findByRole("button", { name: "src/app.ts" })
  expect(findCalls).toEqual([["src/app.ts"]])

  Deferred.doneUnsafe(chunkOne, Exit.void)
  await within(transcript).findByText(/Streaming alpha/)

  Deferred.doneUnsafe(chunkTwo, Exit.void)
  await within(transcript).findByText(/beta/)
  expect(findCalls).toEqual([["src/app.ts"]])

  Deferred.doneUnsafe(finished, Exit.void)
  await within(transcript).findByRole("button", { name: "src/next.ts" })
  expect(findCalls).toEqual([["src/app.ts"], ["src/app.ts", "src/next.ts"]])
})

it("keeps non-tool and unaffected PartViews memoized when background tool calls change", () => {
  const callsAtom = Atom.make<ReadonlySet<string>>(new Set<string>())

  const renders = {
    text: 0,
    thinking: 0,
    steer: 0,
    bash1: 0,
    bash2: 0,
  }

  const count = (id: keyof typeof renders) => () => {
    renders[id] += 1
  }

  const textPart = TextPart.make({ text: "Hello from text" })
  const thinkingPart = ThinkingPart.make({ text: "Deep thought" })

  const steerPart = SteerPart.make({
    message: "Stay on track",
    images: [],
    context: null,
  })

  const bash1 = ToolCallPart.make({
    toolCallId: "bash-1",
    name: "Bash",
    inputSummary: "run one",
    input: "echo 1",
    output: "1",
    status: "done",
    parentToolCallId: null,
  })

  const bash2 = ToolCallPart.make({
    toolCallId: "bash-2",
    name: "Bash",
    inputSummary: "run two",
    input: "echo 2",
    output: "2",
    status: "done",
    parentToolCallId: null,
  })

  const nested: ReadonlyArray<never> = []
  const registry = AtomRegistry.make()
  onTestFinished(() => registry.dispose())

  render(
    <RegistryContext value={registry}>
      <BackgroundToolCalls value={callsAtom}>
        <Profiler id="text" onRender={count("text")}>
          <PartView part={textPart} nested={nested} />
        </Profiler>
        <Profiler id="thinking" onRender={count("thinking")}>
          <PartView part={thinkingPart} nested={nested} />
        </Profiler>
        <Profiler id="steer" onRender={count("steer")}>
          <PartView part={steerPart} nested={nested} />
        </Profiler>
        <Profiler id="bash1" onRender={count("bash1")}>
          <PartView part={bash1} nested={nested} />
        </Profiler>
        <Profiler id="bash2" onRender={count("bash2")}>
          <PartView part={bash2} nested={nested} />
        </Profiler>
      </BackgroundToolCalls>
    </RegistryContext>,
  )

  expect(renders).toEqual({ text: 1, thinking: 1, steer: 1, bash1: 1, bash2: 1 })
  expect(screen.queryByText(/in the background/)).toBeNull()

  act(() => {
    registry.set(callsAtom, new Set(["bash-1"]))
  })

  expect(screen.getByText(/· in the background/)).toBeTruthy()
  expect(renders).toEqual({ text: 1, thinking: 1, steer: 1, bash1: 2, bash2: 1 })

  act(() => {
    registry.set(callsAtom, new Set(["bash-1", "bash-2"]))
  })

  expect(renders).toEqual({ text: 1, thinking: 1, steer: 1, bash1: 2, bash2: 2 })

  act(() => {
    registry.set(callsAtom, new Set())
  })

  expect(screen.queryByText(/· in the background/)).toBeNull()
  expect(renders).toEqual({ text: 1, thinking: 1, steer: 1, bash1: 3, bash2: 3 })
})

it("pauses a kept background Thread's WatchTranscript stream and resumes seamlessly with the cached snapshot", async () => {
  const resumed = Deferred.makeUnsafe<void>()
  let opened = 0
  let closed = 0

  const { user } = mount({
    seed: seedThreads([otherThread]),
    handlers: {
      WatchTranscript: ({ threadId }) => {
        if (threadId !== thread.id)
          return Stream.make(
            TranscriptSnapshot.make({
              turns: [],
              queued: [],
              status: null,
            }),
          ).pipe(Stream.concat(Stream.never))

        const visit = ++opened

        const updates =
          visit === 1
            ? Stream.make(
                TranscriptSnapshot.make({
                  turns: [
                    {
                      ...runningTurn,
                      parts: [TextPart.make({ text: "First streaming chunk" })],
                    },
                  ],
                  queued: [],
                  status: null,
                }),
              )
            : Stream.fromEffect(
                Deferred.await(resumed).pipe(
                  Effect.as(
                    TranscriptSnapshot.make({
                      turns: [
                        {
                          ...runningTurn,
                          parts: [TextPart.make({ text: "First streaming chunk and caught up" })],
                        },
                      ],
                      queued: [],
                      status: null,
                    }),
                  ),
                ),
              )

        return updates.pipe(
          Stream.concat(Stream.never),
          Stream.ensuring(
            Effect.sync(() => {
              closed++
            }),
          ),
        )
      },
    },
  })

  await screen.findByText("First streaming chunk")
  expect(opened).toBe(1)
  expect(closed).toBe(0)

  await user.click(await screen.findByRole("link", { name: otherThread.name }))
  await screen.findByRole("heading", { name: otherThread.name })

  await waitFor(() => expect(closed).toBe(1))

  await user.click(screen.getByRole("link", { name: thread.name }))
  await screen.findByRole("heading", { name: thread.name })

  const activeTranscript = screen.getByRole("region", { name: "Transcript" })
  expect(within(activeTranscript).getByText("First streaming chunk")).toBeTruthy()
  await waitFor(() => expect(opened).toBe(2))

  Deferred.doneUnsafe(resumed, Exit.void)
  await within(activeTranscript).findByText("First streaming chunk and caught up")
})

const sideChat = new Thread({
  ...threadFields,
  id: "side-1",
  name: "Why greet twice?",
  branch: null,
  sideChat: { of: thread.id, used: true },
})

const finishedTurn = (id: string, message: string, reply: string) =>
  turnEvents({
    id,
    message,
    context: null,
    sentAt,
    parts: [TextPart.make({ text: reply })],
    ended: { at: sentAt, ending: TurnDone.make({}) },
  })

const openNewTab = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(
    screen.queryByRole("button", { name: "New tab" }) ??
      (await screen.findByRole("button", { name: "Show side panel" })),
  )

  return screen.findByRole("tabpanel", { name: "New tab" })
}

it("offers a side chat only once the Thread has a finished Turn", async () => {
  const { user } = mount()
  const picker = await openNewTab(user)
  const entry = within(picker).getByRole("button", { name: /^Side chat/ })

  expect(entry).toHaveProperty("disabled", true)
  expect(entry.textContent).toContain("Available once the Thread's first Turn ends.")
})

it("opens a side chat beside the Thread, and tells Glass when its tab closes", async () => {
  const closed: Array<{ readonly threadId: string }> = []

  const { user } = mount({
    handlers: { CloseSideChat: recording(closed) },
    seed: seedTranscript(thread.id, finishedTurn("turn-1", "Greet the world", "Greeted.")),
  })

  await screen.findByText("Greeted.")
  await user.click(within(await openNewTab(user)).getByRole("button", { name: /^Side chat/ }))

  const pane = await screen.findByRole("tabpanel", { name: "Side chat" })
  expect(within(pane).getByRole("region", { name: "About this side chat" })).toBeTruthy()
  expect(within(pane).queryByText("Greeted.")).toBeNull()
  const message = within(pane).getByRole("textbox", { name: "Message the side chat" })
  await waitFor(() => expect(document.activeElement).toBe(message))

  await user.click(screen.getByRole("button", { name: "Close Side chat" }))
  await waitFor(() => expect(closed).toHaveLength(1))
  expect(screen.queryByRole("tab", { name: "Side chat" })).toBeNull()
})

it("reopens a closed side chat from the New tab list, and keeps it out of the Threads list", async () => {
  const { user } = mount({
    seed: Effect.andThen(
      seedThreads([sideChat]),
      Effect.andThen(
        seedTranscript(thread.id, finishedTurn("turn-1", "Greet the world", "Greeted.")),
        seedTranscript(sideChat.id, finishedTurn("side-turn", "Why twice?", "Once per name.")),
      ),
    ),
  })

  await screen.findByText("Greeted.")

  const reopen = async () =>
    user.click(
      await within(await openNewTab(user)).findByRole("button", { name: /Why greet twice\?/ }),
    )

  await reopen()
  const pane = await screen.findByRole("tabpanel", { name: sideChat.name })
  expect(await within(pane).findByText("Once per name.")).toBeTruthy()
  expect(
    within(screen.getByRole("navigation", { name: "Threads list" })).queryByText(sideChat.name),
  ).toBeNull()

  await user.click(screen.getByRole("button", { name: `Close ${sideChat.name}` }))
  await reopen()
  expect(await screen.findByRole("tabpanel", { name: sideChat.name })).toBeTruthy()
})

it("opens a side chat's tab beside its Thread from a link to the side chat", async () => {
  mount({ seed: seedThreads([sideChat]) }, `/threads/${sideChat.id}`)

  expect(await screen.findByRole("heading", { name: thread.name })).toBeTruthy()
  expect(await screen.findByRole("tabpanel", { name: sideChat.name })).toBeTruthy()
})

it("tells the user in the Thread when a side chat waits on them out of sight", async () => {
  const { user } = mount({
    seed: seedThreads([sideChat]),
    handlers: {
      WatchThreadStandings: () =>
        Stream.make([
          standingOf(thread, StandingWaiting.make({})),
          standingOf(sideChat, StandingWaiting.make({})),
        ]).pipe(Stream.concat(Stream.never)),
    },
  })

  await user.click(await screen.findByRole("button", { name: "Open side chat" }))
  await screen.findByRole("tabpanel", { name: sideChat.name })
  expect(screen.queryByRole("button", { name: "Open side chat" })).toBeNull()
})
