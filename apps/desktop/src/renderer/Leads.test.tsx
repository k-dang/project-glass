// @vitest-environment happy-dom
import {
  AnswerQuestion,
  DecisionAnswered,
  type Event,
  NeedsYouThread,
  LoggedEvent,
  MAX_NOTE_CHARS,
  Note,
  PullRequestSubject,
  MergeConflictClearedEvent,
  PullRequestMerged,
  PullRequestRef,
  QuestionPart,
  type RequestAnswer,
  TextPart,
  ToolCallPart,
  Thread,
  ThreadError,
  ThreadFailedEvent,
  ThreadFinishedEvent,
  ThreadPullRequest,
  ThreadPullRequestMergedEvent,
  StandingBackgrounded,
  StandingIdle,
  StandingWaiting,
  StandingWorking,
  ThreadSubject,
  Update,
  TranscriptSnapshot,
  type Turn,
  TurnDone,
  type TurnPart,
  TurnFailed,
} from "@glass/contracts"
import { screen, waitFor, within } from "@testing-library/react"
import { DateTime, Effect, Stream } from "effect"
import { expect, it } from "vite-plus/test"
import {
  asksUser,
  idle,
  needsYouLeadQuestion,
  standingOf,
  turnEvents,
  settleThreads,
  thread,
  threadFields,
  askedAbout,
} from "../../test/thread"
import { mount } from "../../test/threadApp"
import {
  combined,
  FakeGitHub,
  hold,
  next,
  seedSquadNotes,
  seedThreads,
  seedTranscript,
  type HeldCall,
} from "../../test/testBackend"
import { shownVisualization } from "../../test/visualization"
import { RECENT_TURNS } from "../../../server/test/desktopTests"
import { openWith } from "../../../server/test/openWith"
import { base } from "../../test/pullRequests"
import { linkedCheckout, linkedFolder } from "../../test/checkouts"

const since = DateTime.makeUnsafe("2026-10-26T12:00:00Z")

const lead = new Thread({
  ...threadFields,
  id: "lead-1",
  name: "Desktop",
  lead: { mark: "compass", color: "violet" },
})

const homeless = new Thread({
  ...threadFields,
  id: lead.id,
  name: lead.name,
  lead: lead.lead,
  checkout: null,
  branch: null,
})

const asking = new Thread({
  ...threadFields,
  id: "asking-1",
  name: "agent/schedule-note",
  branch: "agent/schedule-note",
  startedBy: lead.id,
})

const working = new Thread({
  ...threadFields,
  id: "working-1",
  name: "agent/schedule-list",
  branch: "agent/schedule-list",
  startedBy: lead.id,
})

const ordinary = thread

const itsThreads = seedThreads([lead, asking, working])

const seedNotes = (...notes: ReadonlyArray<Note>) => seedSquadNotes(lead.id, notes)

const withCheckout = combined(
  { seed: itsThreads },
  linkedCheckout(threadFields.checkout.repository),
)

const listingPullRequest = Effect.map(FakeGitHub, (github) =>
  github.seedPullRequest({
    owner: "glass-demo",
    repo: "greeter",
    number: 512,
    title: "List every Schedule in Settings",
    headBranch: working.branch!,
    base: base("b0"),
    head: base("h512"),
  }),
)

const question = QuestionPart.make({
  requestId: "ask-1",
  questions: [
    {
      header: null,
      question: "Should the next time move too?",
      detail: null,
      options: [
        { label: "Move it", description: null },
        { label: "Keep it", description: null },
      ],
      multiSelect: false,
      freeText: false,
    },
  ],
  status: "waiting",
  answers: null,
})

const openPage = async (
  user: ReturnType<typeof mount>["user"],
  pane: HTMLElement,
  name: "Pull requests" | "Threads" | "Notes",
) => {
  await user.click(await within(pane).findByRole("tab", { name: new RegExp(`^${name}`) }))
  await within(pane).findByRole("tabpanel", { name: new RegExp(`^${name}`) })

  return pane
}

const waitingOn = (...threads: ReadonlyArray<Thread>) =>
  Stream.make(
    threads.map((waiting) =>
      NeedsYouThread.make({
        thread: waiting,
        requests: [question],
        since,
      }),
    ),
  )

const withListing = (...threads: Thread[]) =>
  Stream.map(waitingOn(...threads), (items) => [
    ...items,
    needsYouLeadQuestion(lead, listing, asksUser("Pick a default time")),
  ])

const agentHost = {
  WatchThreadStandings: () =>
    Stream.make([
      standingOf(lead, idle),
      standingOf(ordinary, idle),
      standingOf(working, StandingWorking.make({})),
      standingOf(asking, StandingWaiting.make({})),
    ]),
  WatchNeedsYou: () => waitingOn(asking),
}

const leadIcon = (leads: HTMLElement, name: string) =>
  within(leads).getByRole("link", { name }).parentElement?.querySelector(":scope > svg") ?? null

it("lists Leads apart, each with its mark, name and Threads waiting on you, its Threads nested and foldable", async () => {
  const { user } = mount({ seed: itsThreads, handlers: agentHost }, "/threads")

  const leads = await screen.findByRole("region", { name: "Leads" })
  expect(
    await within(leads).findByRole("link", {
      name: "Desktop",
      description: "1 waiting on you · 1 working",
    }),
  ).toBeTruthy()
  expect(leadIcon(leads, "Desktop")?.classList).toContain("text-modified")

  const nested = within(leads).getByRole("list", { name: "Threads of Desktop" })
  expect(
    within(nested)
      .getAllByRole("link")
      .map((link) => link.getAttribute("aria-label")),
  ).toEqual([asking.name, working.name])
  expect(
    within(nested).getByRole("link", { name: asking.name, description: /^Waiting on you/ }),
  ).toBeTruthy()
  expect(
    await within(nested).findByRole("link", { name: working.name, description: /^Working/ }),
  ).toBeTruthy()

  const local = screen.getByRole("region", { name: "Local" })
  expect(
    within(local)
      .getAllByRole("link")
      .map((link) => link.getAttribute("aria-label")),
  ).toEqual([ordinary.name])

  await user.click(within(leads).getByRole("button", { name: "Hide Threads of Desktop" }))
  expect(within(leads).queryByRole("list", { name: "Threads of Desktop" })).toBeNull()

  await user.click(within(leads).getByRole("button", { name: "Show Threads of Desktop" }))
  expect(within(leads).getByRole("list", { name: "Threads of Desktop" })).toBeTruthy()
})

it("marks a Lead by its own Thread's state, counting its own Question and the Decisions it asks you as waiting on you", async () => {
  const busy = new Thread({
    ...threadFields,
    id: "lead-working",
    name: "Server",
    lead: { mark: "anchor", color: "teal" },
  })

  const finished = new Thread({
    ...threadFields,
    id: "lead-finished",
    name: "Docs",
    lead: { mark: "compass", color: "violet" },
  })

  mount(
    {
      seed: Effect.all([
        seedThreads([lead, listing, asking, busy, finished]),
        seedTranscript(
          finished.id,
          turnEvents({
            id: "turn-1",
            message: "Write the docs",
            context: null,
            sentAt: since,
            parts: [],
            ended: { at: since, ending: TurnDone.make({}) },
          }),
        ),
      ]),
      handlers: {
        WatchThreadStandings: () =>
          Stream.make([
            standingOf(busy, StandingWorking.make({})),
            standingOf(lead, StandingWaiting.make({})),
            standingOf(asking, StandingWaiting.make({})),
            standingOf(
              finished,
              StandingIdle.make({
                ended: { at: since, ending: TurnDone.make({}) },
                unseen: true,
              }),
            ),
          ]),
        WatchNeedsYou: () => withListing(lead, asking),
      },
    },
    "/threads",
  )

  const leads = await screen.findByRole("region", { name: "Leads" })
  expect(
    await within(leads).findByRole("link", {
      name: "Desktop",
      description: "3 waiting on you",
    }),
  ).toBeTruthy()
  expect(
    await within(leads).findByRole("link", { name: "Server", description: "Working" }),
  ).toBeTruthy()
  expect(leadIcon(leads, "Server")?.classList).toContain("text-info")
  expect(
    await within(leads).findByRole("link", { name: "Docs", description: "Finished" }),
  ).toBeTruthy()
})

it.each([
  ["working", StandingWorking.make({})],
  [
    "failed",
    StandingIdle.make({
      ended: { at: since, ending: TurnFailed.make({ reason: "It broke." }) },
      unseen: true,
    }),
  ],
])("marks a %s Lead as waiting on you while one of its Threads asks", async (_, standing) => {
  mount(
    {
      seed: itsThreads,
      handlers: {
        WatchThreadStandings: () =>
          Stream.make([
            standingOf(lead, standing),
            standingOf(asking, StandingWaiting.make({})),
            standingOf(working, idle),
          ]),
        WatchNeedsYou: () => waitingOn(asking),
      },
    },
    "/threads",
  )

  const leads = await screen.findByRole("region", { name: "Leads" })
  await within(leads).findByRole("link", { name: lead.name, description: /1 waiting on you$/ })
  expect(leadIcon(leads, lead.name)?.classList).toContain("text-modified")
})

it("keeps showing a Lead's Thread whose last Turn failed as Failed once that ending is seen", async () => {
  const failed = StandingIdle.make({
    ended: { at: since, ending: TurnFailed.make({ reason: "It broke." }) },
    unseen: false,
  })

  mount(
    {
      seed: itsThreads,
      handlers: {
        WatchThreadStandings: () =>
          Stream.make([standingOf(lead, idle), standingOf(working, failed)]),
      },
    },
    "/threads",
  )

  const leads = await screen.findByRole("region", { name: "Leads" })

  expect(
    await within(leads).findByRole("link", { name: working.name, description: /^Failed/ }),
  ).toBeTruthy()
})

it("lists a Lead's Settled Thread under Settled with its Lead's mark, and nests it again once brought back", async () => {
  const { user } = mount(
    {
      seed: Effect.all([itsThreads, settleThreads([working.id])]),
      handlers: { WatchNeedsYou: agentHost.WatchNeedsYou },
    },
    "/threads",
  )

  const settled = await screen.findByRole("region", { name: /Settled/ })
  await user.click(within(settled).getByRole("button", { name: /^Settled/ }))
  expect(
    await within(settled).findByRole("link", { name: working.name, description: /^Desktop / }),
  ).toBeTruthy()

  const leads = screen.getByRole("region", { name: "Leads" })
  const nested = within(leads).getByRole("list", { name: "Threads of Desktop" })
  expect(within(nested).queryByRole("link", { name: working.name })).toBeNull()

  await user.click(within(settled).getByRole("button", { name: `Bring back ${working.name}` }))

  expect(await within(nested).findByRole("link", { name: working.name })).toBeTruthy()
})

it("starts a Lead with a name and asks what to look after in the ordinary composer", async () => {
  const creating: Array<HeldCall<"CreateLead">> = []
  const sending: Array<HeldCall<"SendMessage">> = []

  const { user } = mount(
    combined(withCheckout, {
      handlers: { CreateLead: hold(creating), SendMessage: hold(sending) },
    }),
    "/threads",
  )

  await user.click(await screen.findByRole("button", { name: "New Lead" }))
  const dialog = await screen.findByRole("dialog", { name: "New Lead" })
  const start = await within(dialog).findByRole("button", { name: "Start Lead" })

  expect(start).toHaveProperty("disabled", true)
  await user.type(within(dialog).getByRole("textbox", { name: "Lead name" }), "Greeter")
  await waitFor(() => expect(start).toHaveProperty("disabled", false))
  await user.click(start)

  const created = await next(creating)
  expect(created.payload).toMatchObject({
    name: "Greeter",
    lead: { mark: "anchor", color: "teal" },
    checkout: null,
  })
  expect(created.payload).not.toHaveProperty("message")
  expect(created.payload).not.toHaveProperty("mandate")
  created.proceed()

  await screen.findByRole("button", { name: "Change Greeter's mark" })
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "New Lead" })).toBeNull())
  const intro = await screen.findByRole("region", { name: "Meet Greeter" })
  expect(within(intro).getByRole("heading", { name: "Greeter" })).toBeTruthy()
  within(intro).getByText("No repository")
  await within(intro).findByText(/What should I look after/)
  const composer = screen.getByRole("textbox", { name: "Message" })
  expect(composer.getAttribute("aria-placeholder")).toBe("What should Greeter look after?")
  const purpose = "Look after Greeter, our welcome screen."
  await user.type(composer, purpose)
  await user.click(screen.getByRole("button", { name: "Send" }))
  const sent = await next(sending)
  expect(sent.payload).toMatchObject({ message: purpose })
  sent.proceed()
})

it("starts a Lead in a repository once one is chosen", async () => {
  const creating: Array<HeldCall<"CreateLead">> = []

  const { user } = mount(
    combined(withCheckout, { handlers: { CreateLead: hold(creating) } }),
    "/threads",
  )

  await user.click(await screen.findByRole("button", { name: "New Lead" }))
  const dialog = await screen.findByRole("dialog", { name: "New Lead" })
  const chosen = await within(dialog).findByRole("combobox", { name: "Repository" })
  expect(chosen.textContent).toBe("No repository")
  expect(within(dialog).queryByRole("combobox", { name: "Base branch" })).toBeNull()

  await user.click(chosen)
  await user.click(await screen.findByRole("option", { name: "glass-demo/greeter" }))
  await user.type(within(dialog).getByRole("textbox", { name: "Lead name" }), "Greeter")

  const start = within(dialog).getByRole("button", { name: "Start Lead" })
  await waitFor(() => expect(start).toHaveProperty("disabled", false))
  await user.click(start)

  const created = await next(creating)
  expect(created.payload.checkout).toEqual(threadFields.checkout)
  created.proceed()
})

it("says a Lead started in a folder without git works directly in it", async () => {
  const { user } = mount(linkedFolder("notes"), "/threads")

  await user.click(await screen.findByRole("button", { name: "New Lead" }))
  const dialog = await screen.findByRole("dialog", { name: "New Lead" })
  await user.click(await within(dialog).findByRole("combobox", { name: "Repository" }))
  await user.click(await screen.findByRole("option", { name: "notes" }))

  expect(await within(dialog).findByText(/^The agent works directly in this folder/)).toBeTruthy()
})

const numberedTurn = (index: number) =>
  turnEvents({
    id: `turn-${index}`,
    message: `Message ${index}`,
    context: null,
    sentAt: DateTime.add(since, { minutes: index }),
    parts: [],
    ended: { at: DateTime.add(since, { minutes: index }), ending: TurnDone.make({}) },
  })

it("introduces a Lead above its first Turn, once the earlier Turns are loaded", async () => {
  const { user } = mount(
    {
      seed: Effect.andThen(
        itsThreads,
        seedTranscript(
          lead.id,
          Array.from({ length: RECENT_TURNS + 1 }, (_, index) => numberedTurn(index)).flat(),
        ),
      ),
      handlers: agentHost,
    },
    `/threads/${lead.id}`,
  )

  const earlier = await screen.findByRole("button", { name: "Show earlier Turns" })
  expect(screen.queryByRole("region", { name: "Meet Desktop" })).toBeNull()

  await user.click(earlier)
  expect(await screen.findByRole("region", { name: "Meet Desktop" })).toBeTruthy()
})

it("keeps the New Lead dialog open with why a Lead couldn't start, and forgets it once closed", async () => {
  const { user } = mount(
    combined(withCheckout, {
      handlers: {
        CreateLead: () => Effect.fail(new ThreadError({ message: "The checkout is busy." })),
      },
    }),
    "/threads",
  )

  await user.click(await screen.findByRole("button", { name: "New Lead" }))
  const dialog = await screen.findByRole("dialog", { name: "New Lead" })
  const start = await within(dialog).findByRole("button", { name: "Start Lead" })
  await user.type(within(dialog).getByRole("textbox", { name: "Lead name" }), "Greeter")
  await waitFor(() => expect(start).toHaveProperty("disabled", false))
  await user.click(start)

  expect((await within(dialog).findByRole("alert")).textContent).toContain("The checkout is busy.")
  expect(start).toHaveProperty("disabled", false)

  await user.click(within(dialog).getByRole("button", { name: "Cancel" }))
  await user.click(screen.getByRole("button", { name: "New Lead" }))
  const reopened = await screen.findByRole("dialog", { name: "New Lead" })
  expect(within(reopened).queryByRole("alert")).toBeNull()
})

it("opens a Lead beside its pane, answering its Thread's Question above the composer and opening a PR in a tab beside the Lead", async () => {
  const answers: Array<{ threadId: string; answer: RequestAnswer }> = []

  const { user } = mount(
    {
      seed: Effect.andThen(listingPullRequest, itsThreads),
      setup: (client) => client.FollowRepository({ input: "glass-demo/greeter" }),
      handlers: {
        ...agentHost,
        AnswerRequest: ({ threadId, answer }) =>
          Effect.sync(() => void answers.push({ threadId, answer })),
      },
    },
    `/threads/${lead.id}`,
  )

  const pane = await screen.findByRole("tabpanel", { name: "Lead" })

  const needsYou = await screen.findByRole("region", { name: "Lead requests" })
  const card = within(needsYou).getByRole("region", { name: "The agent asks" })
  await user.click(within(card).getByRole("radio", { name: "Keep it" }))
  await user.click(within(card).getByRole("button", { name: "Answer" }))

  await waitFor(() =>
    expect(answers).toEqual([
      {
        threadId: asking.id,
        answer: AnswerQuestion.make({ answers: [{ chosen: ["Keep it"], text: null }] }),
      },
    ]),
  )

  const openListing = async () =>
    user.click(
      await screen.findByRole("link", {
        name: /^#512 List every Schedule in Settings, Thread still working$/,
      }),
    )

  await openPage(user, pane, "Pull requests")
  await openListing()
  const preview = await screen.findByRole("tabpanel", { name: "#512" })
  expect(await within(preview).findByText("List every Schedule in Settings")).toBeTruthy()
  expect(window.location.hash).toBe(`#/threads/${lead.id}`)

  await user.click(screen.getByRole("tab", { name: "Lead" }))
  expect(await screen.findByRole("tab", { name: /^Pull requests/, selected: true })).toBeTruthy()

  await openListing()
  expect(await screen.findByRole("tab", { name: "#512", selected: true })).toBe(
    screen.getByRole("tab", { name: "#512" }),
  )
})

it("names the repository of each PR of a Lead without one", async () => {
  const { user } = mount(
    {
      seed: Effect.andThen(listingPullRequest, seedThreads([homeless, asking, working])),
      setup: (client) => client.FollowRepository({ input: "glass-demo/greeter" }),
      handlers: agentHost,
    },
    `/threads/${lead.id}`,
  )

  const pane = await screen.findByRole("tabpanel", { name: "Lead" })
  const pullRequests = await openPage(user, pane, "Pull requests")
  expect(
    await within(pullRequests).findByRole("link", {
      name: /^greeter#512 List every Schedule in Settings, /,
    }),
  ).toBeTruthy()
  expect(
    screen.getByRole("link", { name: working.name, description: /PR greeter#512,/ }),
  ).toBeTruthy()
})

it("leaves a Lead's branch and Changes out of its Details", async () => {
  const { user } = mount({ seed: itsThreads }, `/threads/${lead.id}`)

  await user.click(await screen.findByRole("button", { name: "Details" }))
  const details = within(await screen.findByRole("dialog", { name: "Details" }))

  expect(details.getByText("glass-demo/greeter")).toBeTruthy()
  expect(details.getByRole("button", { name: "Browser" })).toBeTruthy()
  expect(details.queryByText("from main")).toBeNull()
  expect(details.queryByRole("button", { name: /^Changes/ })).toBeNull()
})

const pickerCloses = () =>
  waitFor(() => expect(screen.queryByRole("group", { name: "Marks" })).toBeNull())

it("changes a Lead's color with the picker open, then closes it on a mark, even the current one", async () => {
  const { user } = mount({ seed: seedThreads([lead]) }, `/threads/${lead.id}`)

  const openPicker = async () =>
    user.click(await screen.findByRole("button", { name: "Change Desktop's mark" }))

  await openPicker()
  await user.click(await screen.findByRole("button", { name: "Rose" }))
  expect(await screen.findByRole("button", { name: "Rose", pressed: true })).toBeTruthy()
  await user.click(screen.getByRole("button", { name: "Anchor" }))
  await pickerCloses()

  await openPicker()
  expect(await screen.findByRole("button", { name: "Rose", pressed: true })).toBeTruthy()
  await user.click(await screen.findByRole("button", { name: "Anchor", pressed: true }))
  await pickerCloses()
})

it("names its Lead in a started Thread's title, linking to it", async () => {
  const { user } = mount({ seed: itsThreads, handlers: agentHost }, `/threads/${working.id}`)

  const heading = await screen.findByRole("heading", { name: working.name })
  await user.click(await within(heading.parentElement!).findByRole("link", { name: "Desktop" }))

  await waitFor(() => expect(window.location.hash).toBe(`#/threads/${lead.id}`))
  expect(await screen.findByRole("tabpanel", { name: "Lead" })).toBeTruthy()
})

const daysAgo = (days: number) => DateTime.subtract(DateTime.nowUnsafe(), { days })

const listing = askedAbout(working, {
  ...asksUser("Pick a default time"),
  askedAt: daysAgo(1),
})

it.each([
  {
    does: "shows only the failure beside a reply",
    reply: "Check the timezone first.",
    finishes: 0,
  },
  {
    does: "shows the finishes told with a failure when the Lead is silent",
    reply: "",
    finishes: 3,
  },
])("$does", async ({ reply, finishes }) => {
  const event = ThreadFinishedEvent.make({
    threadId: working.id,
    name: "agent/temporary",
    endedAt: since,
    lastMessage: "Kept the next run on Monday.\n\nThe fixture uses UTC.",
  })

  const { user } = mount(
    {
      seed: Effect.andThen(
        itsThreads,
        seedTranscript(
          lead.id,
          turnEvents({
            id: "update",
            message: "",
            sentAt: since,
            ended: { at: since, ending: TurnDone.make({}) },
            parts: [TextPart.make({ text: reply })],
            context: Update.make({
              subscriptions: [
                {
                  subscriptionId: "sub",
                  subject: ThreadSubject.make({ threadId: working.id }),
                  note: "",
                  events: [
                    new LoggedEvent({ id: 1, source: "glass", occurredAt: since, event }),
                    new LoggedEvent({
                      id: 3,
                      source: "glass",
                      occurredAt: since,
                      event: ThreadFinishedEvent.make({
                        threadId: working.id,
                        name: working.name,
                        endedAt: since,
                        lastMessage:
                          "Left the draft uncommitted.\n\n![The draft](.glass/draft.png)",
                      }),
                    }),
                    new LoggedEvent({
                      id: 4,
                      source: "glass",
                      occurredAt: since,
                      event: ThreadFailedEvent.make({
                        threadId: working.id,
                        name: working.name,
                        endedAt: since,
                        reason: "The login expired.",
                      }),
                    }),
                    new LoggedEvent({
                      id: 2,
                      source: "glass",
                      occurredAt: since,
                      event: ThreadFinishedEvent.make({
                        threadId: working.id,
                        name: working.name,
                        endedAt: since,
                      }),
                    }),
                  ],
                },
              ],
            }),
          }),
        ),
      ),
    },
    `/threads/${lead.id}`,
  )

  const update = within(await screen.findByRole("list", { name: "Update from Glass" }))
  expect(update.queryAllByText(/finished/)).toHaveLength(finishes)

  expect(screen.queryAllByText("Check the timezone first.")).toHaveLength(finishes === 0 ? 1 : 0)

  await user.click(update.getByRole("button", { name: "failed · The login expired." }))
  expect(await update.findByText("The login expired.", { selector: "p" })).toBeTruthy()
})

it("folds a finish the Lead had nothing to say about over its agent's last message, under the renamed Thread", async () => {
  const event = ThreadFinishedEvent.make({
    threadId: working.id,
    name: "agent/temporary",
    endedAt: since,
    lastMessage: "Kept the next run on Monday.\n\nThe fixture uses UTC.",
  })

  const { user } = mount(
    { seed: Effect.andThen(itsThreads, seedTranscript(lead.id, toldTurn("told", event))) },
    `/threads/${lead.id}`,
  )

  const fold = await screen.findByRole("button", { name: "1 background update" })
  expect(screen.queryByText(/Kept the next run/)).toBeNull()

  await user.click(fold)
  await user.click(
    await screen.findByRole("button", { name: new RegExp(`${working.name} finished$`) }),
  )
  const update = within(await screen.findByRole("list", { name: "Update from Glass" }))
  expect(update.getByRole("link", { name: working.name })).toBeTruthy()

  await user.click(update.getByRole("button", { name: "finished · Kept the next run on Monday." }))
  expect(await update.findByText("The fixture uses UTC.")).toBeTruthy()
})

it("shows a Lead's last Update about a PR even when it holds only routine news", async () => {
  const pullRequest = new PullRequestRef({ owner: "glass-demo", repo: "greeter", number: 7 })

  mount(
    {
      seed: Effect.andThen(
        itsThreads,
        seedTranscript(
          lead.id,
          turnEvents({
            id: "last",
            message: "",
            sentAt: since,
            ended: { at: since, ending: TurnDone.make({}) },
            parts: [],
            context: Update.make({
              subscriptions: [
                {
                  subscriptionId: "own",
                  subject: PullRequestSubject.make({ pullRequest }),
                  note: "",
                  events: [
                    new LoggedEvent({
                      id: 1,
                      source: "github",
                      occurredAt: since,
                      event: MergeConflictClearedEvent.make({ pullRequest }),
                    }),
                  ],
                  gaveUp: true,
                },
              ],
            }),
          }),
        ),
      ),
    },
    `/threads/${lead.id}`,
  )

  const update = within(await screen.findByRole("list", { name: "Update from Glass" }))

  expect(update.getAllByRole("listitem").map(({ textContent }) => textContent)).toEqual([
    "glass-demo/greeter#7 · merge conflict cleared",
    "glass-demo/greeter#7 · stopped following after too many Updates in a row",
  ])
})

it("says in the transcript why a Lead started working again after a cut-off Turn", async () => {
  mount(
    {
      seed: Effect.andThen(
        itsThreads,
        seedTranscript(
          lead.id,
          turnEvents({
            id: "woken",
            message: "",
            sentAt: since,
            ended: { at: since, ending: TurnDone.make({}) },
            parts: [],
            context: Update.make({
              subscriptions: [],
              cutOff: { inARow: 1, messages: [{ text: "Ship the parser", sender: null }] },
            }),
          }),
        ),
      ),
    },
    `/threads/${lead.id}`,
  )

  const update = within(await screen.findByRole("list", { name: "Update from Glass" }))
  expect(update.getByText(/A Turn was cut off, so Glass woke the Lead/)).toBeTruthy()
})

const toldTurn = (id: string, event: Event, parts: ReadonlyArray<TurnPart> = []) =>
  turnEvents({
    id,
    message: "",
    sentAt: since,
    ended: { at: since, ending: TurnDone.make({}) },
    parts,
    context: Update.make({
      subscriptions: [
        {
          subscriptionId: "sub",
          subject: ThreadSubject.make({ threadId: working.id }),
          note: "",
          events: [new LoggedEvent({ id: 1, source: "glass", occurredAt: since, event })],
        },
      ],
    }),
  })

it("folds adjacent routine Lead turns, keeping merges and substantive replies visible", async () => {
  const finished = ThreadFinishedEvent.make({
    threadId: working.id,
    name: working.name,
    endedAt: since,
  })

  const merged = ThreadPullRequestMergedEvent.make({
    threadId: working.id,
    name: working.name,
    mergedAt: since,
    pullRequest: new PullRequestRef({ owner: "glass-demo", repo: "greeter", number: 512 }),
  })

  const events = [finished, merged, finished, finished].flatMap((event, i) =>
    toldTurn("turn-" + i, event, i === 2 ? [TextPart.make({ text: "No action needed." })] : []),
  )

  const { user } = mount(
    { seed: Effect.andThen(itsThreads, seedTranscript(lead.id, events)) },
    `/threads/${lead.id}`,
  )

  const first = await screen.findByRole("button", { name: "2 background updates · #512 merged" })
  expect(screen.getByText("No action needed.")).toBeTruthy()
  expect(screen.getByRole("button", { name: "1 background update" })).toBeTruthy()

  await user.click(first)
  expect(await screen.findByText(/glass-demo\/greeter#512 merged/)).toBeTruthy()
})

it("keeps every saved Turn visible when its Update holds no Events", async () => {
  const events = ["Kept the Thread open.", null].flatMap((text, i) =>
    turnEvents({
      id: "turn-" + i,
      message: "",
      sentAt: since,
      ended: { at: since, ending: TurnDone.make({}) },
      parts: text === null ? [] : [TextPart.make({ text })],
      context: Update.make({ subscriptions: [] }),
    }),
  )

  mount(
    { seed: Effect.andThen(itsThreads, seedTranscript(lead.id, events)) },
    `/threads/${lead.id}`,
  )

  expect(await screen.findByText("Kept the Thread open.")).toBeTruthy()
  expect(screen.getByRole("button", { name: "1 background update" })).toBeTruthy()
})

it.each([
  { does: "folds a reply that only acknowledges a merge", calls: [], folded: true },
  {
    does: "shows a Visualization with the reply to a merge",
    calls: [shownVisualization],
    folded: false,
  },
  {
    does: "shows the reply to a merge the Lead acted on",
    calls: [
      ToolCallPart.make({
        toolCallId: "call",
        name: "create_thread",
        inputSummary: "",
        input: "{}",
        output: "",
        status: "done",
        parentToolCallId: null,
      }),
    ],
    folded: false,
  },
])("$does", async ({ calls, folded }) => {
  const event = ThreadPullRequestMergedEvent.make({
    threadId: working.id,
    name: working.name,
    mergedAt: since,
    pullRequest: new PullRequestRef({ owner: "glass-demo", repo: "greeter", number: 512 }),
  })

  const events = toldTurn("merged", event, [
    ...calls,
    TextPart.make({ text: "That completes the work." }),
  ])

  const { user } = mount(
    { seed: Effect.andThen(itsThreads, seedTranscript(lead.id, events)) },
    `/threads/${lead.id}`,
  )

  if (folded) {
    await user.click(
      await screen.findByRole("button", { name: "1 background update · #512 merged" }),
    )
    await user.click(await screen.findByRole("button", { name: /#512 merged · Desktop replied$/ }))
  }

  expect(await screen.findByText("That completes the work.")).toBeTruthy()
  expect(screen.queryAllByRole("button", { name: /background update/ })).toHaveLength(
    folded ? 1 : 0,
  )
  expect(screen.queryAllByTitle("Latency by week")).toHaveLength(
    calls.includes(shownVisualization) ? 1 : 0,
  )
})

it("folds what the Lead does with your answers with the Updates beside them", async () => {
  const answered = (
    id: string,
    message: string,
    context: typeof DecisionAnswered.Type,
    parts: ReadonlyArray<TurnPart> = [],
  ) =>
    turnEvents({
      id,
      message,
      context,
      sentAt: since,
      ended: { at: since, ending: TurnDone.make({}) },
      parts,
    })

  const started = ToolCallPart.make({
    toolCallId: "call",
    name: "create_thread",
    inputSummary: "",
    input: "{}",
    output: "",
    status: "done",
    parentToolCallId: null,
  })

  const events = [
    ...answered(
      "folder",
      "- Which folder? docs/",
      DecisionAnswered.make({ asked: "Which folder?", isPlan: false, answer: "docs/" }),
      [started, TextPart.make({ text: "You picked docs." })],
    ),
    ...toldTurn(
      "told",
      ThreadFinishedEvent.make({ threadId: working.id, name: working.name, endedAt: since }),
    ),
    ...answered(
      "plan",
      "I approve the plan in the Doc docs-plan:\n- How often? Weekly\n  On Mondays",
      DecisionAnswered.make({ asked: "How often?", isPlan: true }),
    ),
    ...answered(
      "several",
      'For "Forecast card":\n- Which layout? Columns\n- Which unit? Celsius (the default)',
      DecisionAnswered.make({ asked: "Which layout?", isPlan: false }),
    ),
  ]

  const { user } = mount(
    { seed: Effect.andThen(itsThreads, seedTranscript(lead.id, events)) },
    `/threads/${lead.id}`,
  )

  await user.click(await screen.findByRole("button", { name: "4 background updates" }))
  expect(screen.queryByText("You picked docs.")).toBeNull()
  expect(
    await screen.findByRole("button", {
      name: /You approved the plan: How often\? Weekly On Mondays$/,
    }),
  ).toBeTruthy()
  expect(
    screen.getByRole("button", {
      name: /You answered: Which layout\? Columns · Which unit\? Celsius \(the default\)$/,
    }),
  ).toBeTruthy()

  await user.click(
    screen.getByRole("button", {
      name: /Which folder\? → docs\/ · Desktop started a Thread$/,
    }),
  )
  expect(await screen.findByText("- Which folder? docs/")).toBeTruthy()
  expect(screen.getByText("You picked docs.")).toBeTruthy()
})

it("shows what the Lead is doing with your answer as one working line", async () => {
  const turn: Turn = {
    id: "folder",
    message: "- Which folder? docs/",
    images: [],
    feedback: [],
    context: DecisionAnswered.make({ asked: "Which folder?", isPlan: false, answer: "docs/" }),
    sentAt: since,
    ended: null,
    parts: [TextPart.make({ text: "You picked docs." })],
  }

  mount(
    {
      seed: itsThreads,
      handlers: {
        WatchTranscript: () =>
          Stream.concat(
            Stream.make(TranscriptSnapshot.make({ turns: [turn], queued: [], status: null })),
            Stream.never,
          ),
      },
    },
    `/threads/${lead.id}`,
  )

  const transcript = within(await screen.findByRole("region", { name: "Transcript" }))
  expect(
    await transcript.findByRole("button", { name: /^Working .*Which folder\? → docs\/$/ }),
  ).toBeTruthy()
  expect(transcript.queryByText("- Which folder? docs/")).toBeNull()
  expect(transcript.queryByText("Working", { ignore: ".sr-only" })).toBeNull()
})

it("keeps an unfinished answer while paging through a Lead’s requests and routes it to the asking Thread", async () => {
  const replies: string[] = []
  const messages: string[] = []

  const { user } = mount(
    {
      seed: itsThreads,
      handlers: {
        WatchNeedsYou: () =>
          Stream.map(waitingOn(asking), (items) => [
            ...items,
            needsYouLeadQuestion(
              lead,
              listing,
              asksUser("Choose the default time", ["Morning", "Evening"]),
            ),
          ]),
        AnswerLeadQuestion: ({ threadId, message }) =>
          Effect.sync(() => void messages.push(`${threadId} ${message}`)),
        AnswerRequest: ({ threadId }) => Effect.sync(() => void replies.push(threadId)),
      },
    },
    `/threads/${lead.id}`,
  )

  const dock = within(await screen.findByRole("region", { name: "Lead requests" }))
  await user.click(dock.getByRole("radio", { name: "Keep it" }))
  await user.click(dock.getByRole("button", { name: "Next request" }))
  await user.click(dock.getByRole("radio", { name: "Morning" }))
  await user.click(dock.getByRole("button", { name: "Answer" }))
  await waitFor(() =>
    expect(messages).toEqual([
      `${working.id} For "${working.name}":\n- Choose the default time Morning`,
    ]),
  )
  await user.click(dock.getByRole("button", { name: "Previous request" }))
  await user.click(dock.getByRole("button", { name: "Answer" }))
  await waitFor(() => expect(replies).toEqual([asking.id]))
})

const rowsOf = (group: HTMLElement) =>
  within(within(group).getByRole("list"))
    .getAllByRole("button")
    .map((row) => row.textContent)

it("lands on the Lead's Threads, bringing up a request in the card above the composer", async () => {
  const { user } = mount(
    {
      seed: seedThreads([lead, listing, asking]),
      handlers: { ...agentHost, WatchNeedsYou: () => withListing(asking) },
    },
    `/threads/${lead.id}`,
  )

  const pane = await screen.findByRole("tabpanel", { name: "Lead" })
  const needsYou = await within(pane).findByRole("region", { name: "Needs you" })
  await waitFor(() =>
    expect(rowsOf(needsYou)).toEqual([
      `${asking.name}Question`,
      `${working.name}Pick a default time`,
    ]),
  )
  expect(within(pane).queryByRole("region", { name: "In progress" })).toBeNull()
  expect(
    within(pane)
      .getAllByRole("tab")
      .map((tab) => tab.textContent.trim()),
  ).toEqual(["Threads 2", "Pull requests", "Notes"])

  const card = await screen.findByRole("region", { name: "Lead requests" })
  await user.click(within(card).getByRole("button", { name: /^Needs you/ }))
  await user.click(within(needsYou).getByRole("button", { name: /Pick a default time/ }))
  expect(within(card).getByRole("button", { name: "Needs you", expanded: true })).toBeTruthy()
  expect(within(card).getByText("2/2")).toBeTruthy()
  expect(within(card).getByRole("link", { name: working.name })).toBeTruthy()
})

const pullRequestOf = (
  threadId: string,
  number: number,
  title: string,
  state: ThreadPullRequest["state"],
) =>
  new ThreadPullRequest({
    threadId,
    ref: greeter(number),
    url: `https://github.com/glass-demo/greeter/pull/${number}`,
    title,
    state,
  })

it("lists a Lead's PRs with what GitHub says of each, open ones first, and its Threads by their own status, asking nothing of you", async () => {
  const pullRequests = [
    pullRequestOf(asking.id, 510, "Drop the old list", PullRequestMerged.make({ mergedAt: since })),
    pullRequestOf(asking.id, 511, "Rename a Schedule", openWith("passing")),
    pullRequestOf(asking.id, 514, "Sort the list", openWith("unavailable")),
    pullRequestOf(asking.id, 513, "Widen the list", openWith("running")),
    pullRequestOf(working.id, 512, "List every Schedule", openWith("passing")),
  ]

  const { user } = mount(
    {
      seed: itsThreads,
      handlers: {
        WatchThreadStandings: () =>
          Stream.make([
            standingOf(lead, idle),
            standingOf(asking, idle),
            standingOf(working, StandingWorking.make({})),
          ]),
        WatchThreadPullRequests: () => Stream.make(pullRequests),
        WatchNeedsYou: () => Stream.make([]),
      },
    },
    `/threads/${lead.id}`,
  )

  const pane = await screen.findByRole("tabpanel", { name: "Lead" })
  const inProgress = within(await within(pane).findByRole("region", { name: "In progress" }))
  await inProgress.findByRole("link", { name: /^agent\/schedule-note PR open/ })
  expect(inProgress.getByRole("link", { name: /^agent\/schedule-list Working/ })).toBeTruthy()

  expect(within(pane).queryByRole("region", { name: "Needs you" })).toBeNull()
  expect(screen.queryByRole("region", { name: "Lead requests" })).toBeNull()
  expect(screen.queryByText(/waiting on you/)).toBeNull()

  const leads = screen.getByRole("region", { name: "Leads" })
  expect(
    within(leads).getByRole("link", {
      name: lead.name,
      description: "1 working · 4 open PRs",
    }),
  ).toBeTruthy()
  expect(leadIcon(leads, lead.name)).toBeNull()

  await openPage(user, pane, "Pull requests")
  const page = await within(pane).findByRole("list", { name: "Pull requests" })
  expect(
    within(page)
      .getAllByRole("link")
      .map((link) => link.getAttribute("aria-label")),
  ).toEqual([
    "#514 Sort the list, Open",
    "#513 Widen the list, Checks running",
    "#512 List every Schedule, Thread still working",
    "#511 Rename a Schedule, Checks passing",
    "#510 Drop the old list, Merged",
  ])
})

it("lists a Thread still running in the background as Working even when its last Turn failed", async () => {
  const running = StandingBackgrounded.make({
    ended: { at: since, ending: TurnFailed.make({ reason: "It broke." }) },
    unseen: true,
  })

  mount(
    {
      seed: seedThreads([lead, working]),
      handlers: {
        WatchThreadStandings: () => Stream.make([standingOf(working, running)]),
        WatchNeedsYou: () => Stream.make([]),
      },
    },
    `/threads/${lead.id}`,
  )

  const pane = await screen.findByRole("tabpanel", { name: "Lead" })
  const group = await within(pane).findByRole("region", { name: "In progress" })
  expect(within(group).getByRole("link", { name: /schedule-list.*Working/ })).toBeTruthy()
})

it("folds a Lead's In progress list independently and keeps its count visible", async () => {
  const idleThread = (id: string) =>
    new Thread({ ...threadFields, id, name: `agent/${id}`, startedBy: lead.id })

  const going = idleThread("going")
  const putAway = idleThread("put-away")

  const { user } = mount(
    {
      seed: Effect.all([seedThreads([lead, going, putAway]), settleThreads([putAway.id])]),
      handlers: { WatchNeedsYou: () => Stream.make([]) },
    },
    `/threads/${lead.id}`,
  )

  const pane = await screen.findByRole("tabpanel", { name: "Lead" })
  const group = async (name: string) => within(await within(pane).findByRole("region", { name }))

  const linksIn = async (name: string) =>
    (await group(name)).getAllByRole("link").map((link) => link.textContent)

  expect(await linksIn("In progress")).toEqual([expect.stringContaining(`${going.name}Finished`)])
  const progress = await group("In progress")

  const header = (expanded: boolean) =>
    progress.getByRole("button", { name: "In progress 1", expanded })

  header(true).focus()
  await user.keyboard("{Enter}")
  expect(header(false)).toBe(document.activeElement)
  expect(progress.queryByRole("list")).toBeNull()
  expect(await linksIn("Settled")).toEqual([expect.stringContaining(`${putAway.name}Finished`)])

  await user.keyboard(" ")
  expect(header(true)).toBe(document.activeElement)
  expect(await linksIn("In progress")).toEqual([expect.stringContaining(`${going.name}Finished`)])
})

it("remembers folded sections separately for each Lead", async () => {
  const other = new Thread({ ...threadFields, id: "lead-2", name: "Server", lead: lead.lead })

  const task = new Thread({
    ...threadFields,
    id: "server-task",
    name: "Server task",
    startedBy: other.id,
  })

  const { user } = mount(
    {
      seed: seedThreads([lead, asking, working, other, task]),
      handlers: { WatchNeedsYou: () => Stream.make([]) },
    },
    `/threads/${lead.id}`,
  )

  const leads = within(await screen.findByRole("region", { name: "Leads" }))
  const pane = await screen.findByRole("tabpanel", { name: "Lead" })

  await user.click(await screen.findByRole("button", { name: "In progress 2", expanded: true }))
  await openPage(user, pane, "Pull requests")
  await user.click(leads.getByRole("link", { name: other.name }))
  const otherHeader = await screen.findByRole("button", { name: "In progress 1" })
  expect(otherHeader.getAttribute("aria-expanded")).toBe("true")

  await user.click(leads.getByRole("link", { name: lead.name }))
  await screen.findByRole("tab", { name: /^Pull requests/, selected: true })
  await openPage(user, await screen.findByRole("tabpanel", { name: "Lead" }), "Threads")
  const original = await screen.findByRole("button", { name: "In progress 2" })
  expect(original.getAttribute("aria-expanded")).toBe("false")
})

it("keeps focus on a tab pressed with the keyboard", async () => {
  const { user } = mount({ seed: itsThreads, handlers: agentHost }, `/threads/${lead.id}`)
  const pane = await screen.findByRole("tabpanel", { name: "Lead" })

  within(pane)
    .getByRole("tab", { name: /^Threads/, selected: true })
    .focus()
  await user.keyboard("{ArrowRight}{Enter}")
  expect(within(pane).getByRole("tab", { name: /^Pull requests/, selected: true })).toBe(
    document.activeElement,
  )
})

it("links the Threads a Lead's message mentions", async () => {
  const { user } = mount(
    {
      seed: Effect.all([
        seedThreads([lead, listing, asking]),
        seedTranscript(
          lead.id,
          turnEvents({
            id: "turn-1",
            message: "Plan the Schedules work",
            context: null,
            sentAt: since,
            parts: [
              TextPart.make({
                text: `Started [the list Thread](glass://thread/${working.id}).`,
              }),
            ],
            ended: { at: since, ending: TurnDone.make({}) },
          }),
        ),
      ]),
      handlers: agentHost,
    },
    `/threads/${lead.id}`,
  )

  await user.click(await screen.findByRole("link", { name: "the list Thread" }))
  await waitFor(() => expect(window.location.hash).toBe(`#/threads/${working.id}`))
})

const greeter = (number: number) =>
  new PullRequestRef({ owner: "glass-demo", repo: "greeter", number })

const noteOf = (name: string, text: string, changedBy: string | null) =>
  new Note({ name, text, changedBy, changedAt: since, version: 1 })

const notesPage = async (user: ReturnType<typeof mount>["user"], count: number) => {
  const pane = await screen.findByRole("tabpanel", { name: "Lead" })
  await within(pane).findByRole("tab", { name: `Notes ${count}` })

  return openPage(user, pane, "Notes")
}

const openNote = async (
  user: ReturnType<typeof mount>["user"],
  pane: HTMLElement,
  name: string,
) => {
  await user.click(within(pane).getByRole("button", { name: new RegExp(`^${name}`) }))
  const note = within(pane).getByRole("region", { name })
  await user.click(within(note).getByRole("button", { name: "Edit" }))

  return note
}

it("lists a Squad's Notes, the Mandate and the Rules first with who last changed each, and saves the user's edits", async () => {
  const { user } = mount(
    {
      seed: Effect.all([
        itsThreads,
        seedNotes(
          noteOf("schedule-list.md", "The list reads Schedules from one stream.", working.id),
          noteOf("Rules", "Use the glossary's words.", lead.id),
          noteOf("Mandate", "The desktop app: its Areas and Settings.", null),
        ),
      ]),
    },
    `/threads/${lead.id}`,
  )

  const pane = await notesPage(user, 3)
  const listed = within(pane).getByRole("list", { name: "Notes" })

  const rows = () =>
    within(listed)
      .getAllByRole("button")
      .map((row) => {
        const [name, changed] = Array.from(row.children, (child) => child.textContent ?? "")

        return [name, changed?.split(" · ")[0]]
      })

  expect(rows()).toEqual([
    ["Mandate", "you"],
    ["Rules", "Desktop"],
    ["schedule-list.md", working.name],
  ])

  const rules = await openNote(user, pane, "Rules")
  await user.type(within(rules).getByRole("textbox", { name: "Text of Rules" }), " Keep PRs small.")
  await user.click(within(rules).getByRole("button", { name: "Save" }))
  expect(await within(rules).findByText("Use the glossary's words. Keep PRs small.")).toBeTruthy()
  await waitFor(() => expect(rows()[1]).toEqual(["Rules", "you"]))

  const mandate = await openNote(user, pane, "Mandate")
  const text = within(mandate).getByRole("textbox", { name: "Text of Mandate" })
  await user.clear(text)
  expect(within(mandate).getByRole("button", { name: "Save" })).toHaveProperty("disabled", true)
  await user.type(text, "Only Settings.")
  await user.click(within(mandate).getByRole("button", { name: "Save" }))

  expect(await within(mandate).findByText("Only Settings.", { selector: "p" })).toBeTruthy()
})

it("shows a Squad's Notes as Markdown with their line breaks and <placeholders>, opens their links, and edits a Note as text", async () => {
  const written = `## Scope\nThe desktop app.\nNot the server, nor feat/<slug>.\n\nSee [the list](glass://thread/${working.id}).`

  const { user } = mount(
    {
      seed: Effect.all([itsThreads, seedNotes(noteOf("Mandate", written, null))]),
    },
    `/threads/${lead.id}`,
  )

  const pane = await notesPage(user, 1)
  const mandate = within(pane).getByRole("region", { name: "Mandate" })
  expect(within(mandate).getByRole("heading", { name: "Scope" })).toBeTruthy()
  expect(
    within(mandate)
      .getByText(/Not the server, nor feat\/<slug>\./)
      .querySelectorAll("br"),
  ).toHaveLength(1)

  await user.click(within(mandate).getByRole("button", { name: "Edit" }))
  expect(within(mandate).getByRole("textbox")).toHaveProperty("value", written)

  await user.click(within(mandate).getByRole("button", { name: "Cancel" }))
  await user.click(within(mandate).getByRole("link", { name: "the list" }))
  await waitFor(() => expect(window.location.hash).toBe(`#/threads/${working.id}`))
})

it("suggests a fresh check for the Rules, adds it to the draft, and suggests it again once the user removes it", async () => {
  const { user } = mount(
    {
      seed: Effect.all([
        itsThreads,
        seedNotes(
          noteOf("Mandate", "The desktop app.", null),
          noteOf("Rules", "Use the glossary's words.", lead.id),
        ),
      ]),
    },
    `/threads/${lead.id}`,
  )

  const pane = await notesPage(user, 2)
  const pill = { name: "Fresh check before PRs" }
  expect(within(pane).queryByRole("button", pill)).toBeNull()

  await user.click(within(pane).getByRole("button", { name: /^Rules/ }))
  const rules = within(pane).getByRole("region", { name: "Rules" })
  const draft = () => within(rules).getByRole("textbox", { name: "Text of Rules" })

  await user.click(within(rules).getByRole("button", pill))
  expect(draft()).toHaveProperty(
    "value",
    expect.stringMatching(
      /^Use the glossary's words\.\n\nBefore you open a PR that changes behavior, /,
    ),
  )
  expect(document.activeElement).toBe(draft())
  await user.click(within(rules).getByRole("button", { name: "Cancel" }))
  expect(within(rules).getByText("Use the glossary's words.")).toBeTruthy()

  await user.click(within(rules).getByRole("button", pill))
  await user.type(draft(), " Docs count as small.")
  await user.click(within(rules).getByRole("button", { name: "Save" }))
  expect(await within(rules).findByText(/Docs count as small\.$/)).toBeTruthy()
  expect(within(rules).queryByRole("button", pill)).toBeNull()

  await user.click(within(rules).getByRole("button", { name: "Edit" }))
  await user.clear(draft())
  await user.click(within(rules).getByRole("button", { name: "Save" }))
  expect(await within(rules).findByRole("button", pill)).toBeTruthy()
})

it("keeps a refused save's reason on the Note it was for", async () => {
  const { user } = mount(
    {
      seed: Effect.all([
        itsThreads,
        seedNotes(
          noteOf("Mandate", "The desktop app.", null),
          noteOf("Rules", "Use the glossary's words.", null),
        ),
      ]),
    },
    `/threads/${lead.id}`,
  )

  const pane = await notesPage(user, 2)
  const rules = await openNote(user, pane, "Rules")
  const text = within(rules).getByRole("textbox", { name: "Text of Rules" })
  await user.clear(text)
  await user.paste("x".repeat(MAX_NOTE_CHARS + 1))
  await user.click(within(rules).getByRole("button", { name: "Save" }))
  expect((await within(rules).findByRole("alert")).textContent).toContain("20,000 characters")

  const mandate = await openNote(user, pane, "Mandate")
  expect(within(mandate).queryByRole("alert")).toBeNull()
})

it("shows when a Note changed under the user's draft, and saves the draft only once they keep it over the change", async () => {
  const { user, call } = mount(
    {
      seed: Effect.all([
        itsThreads,
        seedNotes(
          noteOf("Mandate", "The desktop app.", null),
          noteOf("Rules", "Use the glossary's words.", null),
        ),
      ]),
    },
    `/threads/${lead.id}`,
  )

  const pane = await notesPage(user, 2)
  const rules = await openNote(user, pane, "Rules")
  await user.type(within(rules).getByRole("textbox", { name: "Text of Rules" }), " Keep PRs small.")

  await call((client) =>
    client.WriteNote({
      threadId: lead.id,
      name: "Rules",
      text: "Never push to main.",
      version: 1,
    }),
  )

  const changed = await within(rules).findByRole("note")
  expect(changed.textContent).toContain("Rules changed while you were editing it, by you.")
  expect(changed.textContent).toContain("Never push to main.")

  await user.click(within(rules).getByRole("button", { name: "Save" }))
  expect((await within(rules).findByRole("alert")).textContent).toContain(
    "Rules changed while you were editing it. Review the change, then keep your draft over it to save again.",
  )

  await user.click(within(rules).getByRole("button", { name: "Keep my draft over it" }))
  expect(within(rules).queryByRole("note")).toBeNull()
  expect(within(rules).queryByRole("alert")).toBeNull()
  await user.click(within(rules).getByRole("button", { name: "Save" }))

  expect(await within(rules).findByText("Use the glossary's words. Keep PRs small.")).toBeTruthy()
})

const withAPlan = {
  seed: Effect.all([
    itsThreads,
    seedNotes(
      noteOf("Mandate", "The desktop app.", null),
      noteOf("Rules", "Use the glossary's words.", null),
      noteOf("plan.md", "Ship the list.", lead.id),
    ),
  ]),
}

it("deletes a Note once the user confirms, and offers it for neither the Mandate nor the Rules", async () => {
  const { user } = mount(withAPlan, `/threads/${lead.id}`)
  const pane = await notesPage(user, 3)
  const remove = { name: "Delete" }

  for (const name of ["Mandate", "Rules"]) {
    await user.click(within(pane).getByRole("button", { name: new RegExp(`^${name}`) }))
    const note = within(pane).getByRole("region", { name })
    expect(within(note).queryByRole("button", remove)).toBeNull()
  }

  await user.click(within(pane).getByRole("button", { name: /^plan\.md/ }))
  await user.click(within(pane).getByRole("button", remove))
  const dialog = await screen.findByRole("alertdialog", { name: "Delete plan.md?" })
  await user.click(within(dialog).getByRole("button", { name: "Delete Note" }))

  await waitFor(() => expect(within(pane).queryByText("plan.md")).toBeNull())
  expect(within(pane).queryByRole("region", { name: "plan.md" })).toBeNull()
})

it("keeps the user's draft when its Note is deleted, and adds the Note again on Save", async () => {
  const { user, call } = mount(withAPlan, `/threads/${lead.id}`)
  const pane = await notesPage(user, 3)
  const plan = await openNote(user, pane, "plan.md")
  await user.type(within(plan).getByRole("textbox"), " Then Settings.")

  await call((client) => client.DeleteNote({ threadId: lead.id, name: "plan.md", version: 1 }))

  expect((await within(plan).findByRole("note")).textContent).toContain(
    "plan.md was deleted while you were editing it.",
  )
  await user.click(within(plan).getByRole("button", { name: "Save" }))

  const added = await within(pane).findByRole("button", { name: /^plan\.md/ })
  expect(added).toBeTruthy()
  expect(await within(pane).findByText("Ship the list. Then Settings.")).toBeTruthy()
})

it("counts a side chat that waits on you with the Lead that started its Thread", async () => {
  const sideChat = new Thread({
    ...threadFields,
    id: "side-1",
    name: "Why move it?",
    branch: null,
    sideChat: { of: working.id, used: true },
  })

  mount(
    {
      seed: seedThreads([lead, asking, working, sideChat]),
      handlers: { ...agentHost, WatchNeedsYou: () => waitingOn(asking, sideChat) },
    },
    "/threads",
  )

  const leads = await screen.findByRole("region", { name: "Leads" })
  expect(
    await within(leads).findByRole("link", { name: "Desktop", description: /^2 waiting on you/ }),
  ).toBeTruthy()
})
