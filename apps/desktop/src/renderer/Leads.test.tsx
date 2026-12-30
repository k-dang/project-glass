// @vitest-environment happy-dom
import {
  AnswerQuestion,
  type Event,
  NeedsYouThread,
  Issue,
  IssueDone,
  IssueInProgress,
  IssueStalled,
  IssueStanding,
  LoggedEvent,
  MAX_NOTE_CHARS,
  Note,
  PullRequestSubject,
  MergeConflictClearedEvent,
  PullRequestMerged,
  PullRequestRef,
  QuestionPart,
  Report,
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
  TurnDone,
  type TurnPart,
  TurnFailed,
  ThreadReport,
} from "@glass/contracts"
import { screen, waitFor, within } from "@testing-library/react"
import { DateTime, Effect, Stream } from "effect"
import { expect, it, vi } from "vite-plus/test"
import {
  asksUser,
  idle,
  needsYouIssue,
  standingOf,
  turnEvents,
  settleThreads,
  thread,
  threadFields,
} from "../../test/thread"
import { mount } from "../../test/threadApp"
import {
  combined,
  FakeGitHub,
  hold,
  next,
  seedIssues,
  seedLeadNotes,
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
  issue: 2,
})

const working = new Thread({
  ...threadFields,
  id: "working-1",
  name: "agent/schedule-list",
  branch: "agent/schedule-list",
  startedBy: lead.id,
  issue: 1,
})

const ordinary = thread

const leadThreads = seedThreads([lead, asking, working])

const seedNotes = (...notes: ReadonlyArray<Note>) => seedLeadNotes(lead.id, notes)

const withCheckout = combined(
  { seed: leadThreads },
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
  name: "Issues" | "Pull requests" | "Threads" | "Notes",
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
    needsYouIssue(lead, listing, asksUser(lead, "Pick a default time")),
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

it("lists Leads apart, each with its mark, name and Threads waiting on you, its Threads nested and foldable", async () => {
  const { user } = mount({ seed: leadThreads, handlers: agentHost }, "/threads")

  const leads = await screen.findByRole("region", { name: "Leads" })
  expect(
    await within(leads).findByRole("link", {
      name: "Desktop",
      description: "1 waiting on you · 1 working",
    }),
  ).toBeTruthy()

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

it("marks a Lead by its own Thread's state, counting its own Question and its Issues that need you as waiting on you", async () => {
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
        seedThreads([lead, asking, busy, finished]),
        seedIssues([listing, editing]),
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
  expect(
    await within(leads).findByRole("link", { name: "Docs", description: "Finished" }),
  ).toBeTruthy()
})

it("keeps showing a Lead's Thread whose last Turn failed as Failed once that ending is seen", async () => {
  const failed = StandingIdle.make({
    ended: { at: since, ending: TurnFailed.make({ reason: "It broke." }) },
    unseen: false,
  })

  mount(
    {
      seed: leadThreads,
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
      seed: Effect.all([leadThreads, settleThreads([working.id])]),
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
        leadThreads,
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
      seed: Effect.andThen(listingPullRequest, leadThreads),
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
  const { user } = mount({ seed: leadThreads }, `/threads/${lead.id}`)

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

it("names its Lead and the Issue in a started Thread's title, linking to the Lead", async () => {
  const { user } = mount(
    { seed: Effect.all([leadThreads, seedIssues([listing])]), handlers: agentHost },
    `/threads/${working.id}`,
  )

  await user.click(
    await screen.findByRole("link", { name: "Desktop · Issue 1: List every Schedule" }),
  )

  await waitFor(() => expect(window.location.hash).toBe(`#/threads/${lead.id}`))
  expect(await screen.findByRole("tabpanel", { name: "Lead" })).toBeTruthy()
})

const issueOf = (
  number: number,
  title: string,
  standing: IssueStanding,
  daysAgo: number,
  pullRequests: ReadonlyArray<PullRequestRef> = [],
  description = `${title}, as the user asked.`,
) =>
  new Issue({
    leadId: lead.id,
    number,
    title,
    description,
    standing,
    pullRequests,
    changedAt: DateTime.subtract(DateTime.nowUnsafe(), { days: daysAgo }),
  })

const listing = issueOf(1, "List every Schedule", asksUser(lead, "Pick a default time"), 1)

const editing = issueOf(2, "Edit a Schedule's note", IssueInProgress.make({}), 0)

const restarting = issueOf(3, "Keep Schedules across a restart", IssueDone.make({}), 2)

const naming = issueOf(4, "Name the Schedules", IssueDone.make({}), 30)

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
  const report = new Report({
    changed: "Kept the next run on Monday.",
    checked: [],
    unchecked: [{ claim: "Daylight saving time", why: "The fixture uses UTC." }],
    commit: "abc1234",
    writtenAt: since,
  })

  const event = ThreadFinishedEvent.make({
    threadId: working.id,
    name: "agent/temporary",
    endedAt: since,
    report: ThreadReport.make({ report, outdated: true }),
  })

  const { user } = mount(
    {
      seed: Effect.andThen(
        leadThreads,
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

it("folds a finish the Lead had nothing to say about, with its Report under the renamed Thread", async () => {
  const report = new Report({
    changed: "Kept the next run on Monday.",
    checked: [],
    unchecked: [{ claim: "Daylight saving time", why: "The fixture uses UTC." }],
    commit: "abc1234",
    writtenAt: since,
  })

  const event = ThreadFinishedEvent.make({
    threadId: working.id,
    name: "agent/temporary",
    endedAt: since,
    report: ThreadReport.make({ report, outdated: true }),
  })

  const { user } = mount(
    { seed: Effect.andThen(leadThreads, seedTranscript(lead.id, toldTurn("told", event))) },
    `/threads/${lead.id}`,
  )

  const fold = await screen.findByRole("button", { name: "1 background update" })
  expect(screen.queryByText(/Kept the next run/)).toBeNull()

  await user.click(fold)
  const update = within(await screen.findByRole("list", { name: "Update from Glass" }))
  expect(update.getByRole("link", { name: `${working.name} · Issue 1` })).toBeTruthy()

  await user.click(update.getByRole("button", { name: "finished · Kept the next run on Monday." }))
  expect(await update.findByText("The fixture uses UTC.")).toBeTruthy()
  expect(update.getByText(/^Outdated/)).toBeTruthy()
})

it("shows a Lead's last Update about a PR even when it holds only routine news", async () => {
  const pullRequest = new PullRequestRef({ owner: "glass-demo", repo: "greeter", number: 7 })

  mount(
    {
      seed: Effect.andThen(
        leadThreads,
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
        leadThreads,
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
    { seed: Effect.andThen(leadThreads, seedTranscript(lead.id, events)) },
    `/threads/${lead.id}`,
  )

  const first = await screen.findByRole("button", { name: "2 background updates · #512 merged" })
  expect(screen.getByText("No action needed.")).toBeTruthy()
  expect(screen.getByRole("button", { name: "1 background update" })).toBeTruthy()

  await user.click(first)
  expect(await screen.findByText(/glass-demo\/greeter#512 merged/)).toBeTruthy()
})

const finishedWithoutReport = ThreadFinishedEvent.make({
  threadId: working.id,
  name: working.name,
  endedAt: since,
  lastMessage: "No, they share the idea.",
})

it("folds a finish without a Report over its agent's last message", async () => {
  const { user } = mount(
    {
      seed: Effect.andThen(
        leadThreads,
        seedTranscript(lead.id, toldTurn("asked", finishedWithoutReport)),
      ),
    },
    `/threads/${lead.id}`,
  )

  const fold = await screen.findByRole("button", { name: "1 background update" })
  expect(screen.queryByText(/No, they share the idea/)).toBeNull()

  await user.click(fold)
  expect(await screen.findByText(/No, they share the idea/)).toBeTruthy()
})

it("keeps every saved Turn visible when its Update holds no Events", async () => {
  const events = ["Kept the Issue open.", null].flatMap((text, i) =>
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
    { seed: Effect.andThen(leadThreads, seedTranscript(lead.id, events)) },
    `/threads/${lead.id}`,
  )

  expect(await screen.findByText("Kept the Issue open.")).toBeTruthy()
  expect(screen.getByRole("button", { name: "Background updates" })).toBeTruthy()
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
    { seed: Effect.andThen(leadThreads, seedTranscript(lead.id, events)) },
    `/threads/${lead.id}`,
  )

  if (folded)
    await user.click(
      await screen.findByRole("button", { name: "1 background update · #512 merged" }),
    )

  expect(await screen.findByText("That completes the work.")).toBeTruthy()
  expect(screen.queryAllByRole("button", { name: /background update/ })).toHaveLength(
    folded ? 1 : 0,
  )
  expect(screen.queryAllByTitle("Latency by week")).toHaveLength(
    calls.includes(shownVisualization) ? 1 : 0,
  )
})

it("keeps an unfinished answer while paging through a Lead’s requests and routes it to the asking Thread", async () => {
  const replies: string[] = []
  const messages: string[] = []

  const { user } = mount(
    {
      seed: leadThreads,
      handlers: {
        WatchNeedsYou: () =>
          Stream.map(waitingOn(asking), (items) => [
            ...items,
            needsYouIssue(
              lead,
              listing,
              asksUser(lead, "Choose the default time", ["Morning", "Evening"]),
            ),
          ]),
        AnswerIssue: ({ leadId, message }) =>
          Effect.sync(() => void messages.push(leadId + " " + message)),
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
    expect(messages).toEqual([lead.id + " For Issue 1:\n- Choose the default time Morning"]),
  )
  await user.click(dock.getByRole("button", { name: "Previous request" }))
  await user.click(dock.getByRole("button", { name: "Answer" }))
  await waitFor(() => expect(replies).toEqual([asking.id]))
})

const rowsOf = (group: HTMLElement) =>
  within(group)
    .getAllByRole("button")
    .map((row) => row.textContent)

it("shows only live work on the Lead pane's Home, bringing up a request in the card above the composer", async () => {
  const { user } = mount(
    {
      seed: Effect.all([leadThreads, seedIssues([listing, editing, restarting])]),
      handlers: { ...agentHost, WatchNeedsYou: () => withListing(asking) },
    },
    `/threads/${lead.id}`,
  )

  const pane = await screen.findByRole("tabpanel", { name: "Lead" })
  const needsYou = await within(pane).findByRole("region", { name: "Needs you" })
  await waitFor(() =>
    expect(rowsOf(needsYou)).toEqual([
      `${asking.name}Question · ${editing.title}`,
      `${listing.title}Pick a default time · Issue 1`,
    ]),
  )

  const running = await within(pane).findByRole("region", { name: "Working" })
  expect(
    within(running)
      .getAllByRole("link")
      .map((link) => link.textContent),
  ).toEqual([`${working.name}${listing.title}`])
  expect(within(pane).queryByText(restarting.title)).toBeNull()
  expect(
    within(pane)
      .getAllByRole("tab")
      .map((tab) => tab.getAttribute("aria-label") ?? tab.textContent.trim()),
  ).toEqual(["Home", "Issues 2", "Pull requests", "Threads 1", "Notes"])

  const card = await screen.findByRole("region", { name: "Lead requests" })
  await user.click(within(card).getByRole("button", { name: /^Needs you/ }))
  await user.click(within(needsYou).getByRole("button", { name: /Pick a default time/ }))
  expect(within(card).getByRole("button", { name: "Needs you", expanded: true })).toBeTruthy()
  expect(within(card).getByText("2/2")).toBeTruthy()
  expect(within(card).getByRole("button", { name: `Issue 1 · ${listing.title}` })).toBeTruthy()
})

it("lists a Stalled Issue on its Lead after what needs an answer, and asks the Lead again", async () => {
  const messages: string[] = []

  const { user } = mount(
    {
      seed: Effect.all([leadThreads, seedIssues([listing, editing])]),
      handlers: {
        WatchThreadStandings: () =>
          Stream.make([lead, asking, working].map((one) => standingOf(one, idle))),
        WatchNeedsYou: () =>
          Stream.map(withListing(), (items) => [
            needsYouIssue(lead, editing, IssueStalled.make({})),
            ...items,
          ]),
        AnswerIssue: ({ leadId, message }) =>
          Effect.sync(() => void messages.push(`${leadId} ${message}`)),
      },
    },
    `/threads/${lead.id}`,
  )

  const leads = await screen.findByRole("region", { name: "Leads" })
  expect(
    await within(leads).findByRole("link", {
      name: "Desktop",
      description: "1 waiting on you · 1 stalled",
    }),
  ).toBeTruthy()

  const pane = await screen.findByRole("tabpanel", { name: "Lead" })
  expect(rowsOf(await within(pane).findByRole("region", { name: "Needs you" }))).toEqual([
    `${listing.title}Pick a default time · Issue 1`,
    `${editing.title}Stalled · Issue 2`,
  ])
  await openPage(user, pane, "Issues")
  expect(rowsOf(within(pane).getByRole("region", { name: "Stalled" }))).toEqual([
    expect.stringMatching(/^Edit a Schedule's noteIssue 2/),
  ])

  const dock = within(await screen.findByRole("region", { name: "Lead requests" }))
  await user.click(dock.getByRole("button", { name: "Next request" }))
  expect(dock.getByText(/Nothing is working on this Issue/)).toBeTruthy()
  await user.click(dock.getByRole("button", { name: "Ask again" }))
  await waitFor(() =>
    expect(messages).toEqual([`${lead.id} Please revisit Issue 2 and update where it stands.`]),
  )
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

const readyAt = (issue: number, number: number, head: string) =>
  issueOf(
    issue,
    `Work on #${number}`,
    IssueInProgress.make({
      ready: { pullRequest: greeter(number), head, mergeFinishesIssue: false },
    }),
    0,
  )

it("lists a Lead's open PRs on Home, ready ones first, asking nothing of you", async () => {
  const pullRequests = [
    pullRequestOf(asking.id, 510, "Drop the old list", PullRequestMerged.make({ mergedAt: since })),
    pullRequestOf(asking.id, 511, "Rename a Schedule", openWith("passing", "h511")),
    pullRequestOf(asking.id, 514, "Sort the list", openWith("passing", "h514-pushed")),
    pullRequestOf(asking.id, 513, "Widen the list", openWith("running")),
    pullRequestOf(working.id, 512, "List every Schedule", openWith("passing")),
  ]

  const { user } = mount(
    {
      seed: Effect.all([
        leadThreads,
        seedIssues([readyAt(1, 511, "h511"), readyAt(2, 514, "h514")]),
      ]),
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
  const group = await within(pane).findByRole("region", { name: "Pull requests" })

  const rows = () =>
    within(group)
      .getAllByRole("link")
      .map((link) => link.getAttribute("aria-label"))

  await waitFor(() =>
    expect(rows()).toEqual([
      "#511 Rename a Schedule, Ready for you",
      "#514 Sort the list, Lead hasn't checked it",
      "#513 Widen the list, Checks running",
      "#512 List every Schedule, Thread still working",
    ]),
  )

  expect(within(pane).queryByRole("region", { name: "Needs you" })).toBeNull()
  expect(screen.queryByRole("region", { name: "Lead requests" })).toBeNull()
  expect(screen.queryByText(/waiting on you/)).toBeNull()

  const leads = screen.getByRole("region", { name: "Leads" })
  expect(
    within(leads).getByRole("link", {
      name: lead.name,
      description: "1 ready · 1 working",
    }),
  ).toBeTruthy()

  await openPage(user, pane, "Pull requests")
  const page = await within(pane).findByRole("list", { name: "Pull requests" })
  expect(
    within(page)
      .getAllByRole("link")
      .map((link) => link.getAttribute("aria-label")),
  ).toEqual([
    "#511 Rename a Schedule, Ready for you",
    "#514 Sort the list, Lead hasn't checked it",
    "#513 Widen the list, Checks running",
    "#512 List every Schedule, Thread still working",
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
      seed: leadThreads,
      handlers: { WatchThreadStandings: () => Stream.make([standingOf(working, running)]) },
    },
    `/threads/${lead.id}`,
  )

  const pane = await screen.findByRole("tabpanel", { name: "Lead" })
  const group = await within(pane).findByRole("region", { name: "Working" })
  expect(within(group).getByRole("link", { name: new RegExp(working.name) })).toBeTruthy()
})

const waiting = (number: number, title: string, waitsFor: number) =>
  issueOf(number, title, IssueInProgress.make({ waitsFor }), 0)

it("says which Issue another one waits for, until that one is Done", async () => {
  const { user } = mount(
    {
      seed: Effect.all([
        leadThreads,
        seedIssues([
          waiting(1, "Announce Schedules", editing.number),
          waiting(5, "Show restarts", restarting.number),
          editing,
          restarting,
        ]),
      ]),
      handlers: { WatchNeedsYou: () => Stream.make([]) },
    },
    `/threads/${lead.id}`,
  )

  const pane = await screen.findByRole("tabpanel", { name: "Lead" })
  await openPage(user, pane, "Issues")
  const announce = await within(pane).findByRole("button", { name: /^Announce Schedules/ })
  expect(announce.textContent).toContain(`Waiting for Issue ${editing.number}`)
  expect(within(pane).getByRole("button", { name: /^Show restarts/ }).textContent).not.toContain(
    "Waiting",
  )

  await user.click(announce)
  await user.click(await within(pane).findByRole("button", { name: `Issue ${editing.number}` }))
  expect(
    await within(pane).findByRole("article", { name: `Issue ${editing.number}: ${editing.title}` }),
  ).toBeTruthy()
})

it("groups every Issue on the Issues page, counting one whose Thread asks as needing you, and opens one with a way back", async () => {
  const { user } = mount(
    {
      seed: Effect.all([
        listingPullRequest,
        leadThreads,
        seedIssues([
          naming,
          issueOf(1, "List every Schedule", IssueInProgress.make({}), 1),
          editing,
          restarting,
        ]),
      ]),
      setup: (client) => client.FollowRepository({ input: "glass-demo/greeter" }),
      handlers: agentHost,
    },
    `/threads/${lead.id}`,
  )

  const pane = await screen.findByRole("tabpanel", { name: "Lead" })
  await openPage(user, pane, "Issues")
  await within(pane).findByRole("button", { name: /Issue 1.*#512/ })

  const group = (name: string) => rowsOf(within(pane).getByRole("region", { name }))
  await waitFor(() =>
    expect(group("Needs you")).toEqual([
      expect.stringMatching(/^Edit a Schedule.s noteIssue 21 Thread asks/),
    ]),
  )
  expect(group("In progress")).toEqual(["List every ScheduleIssue 1#5121d"])
  expect(group("Done")).toEqual([
    "Keep Schedules across a restartIssue 32d",
    expect.stringMatching(/^Name the SchedulesIssue 4/),
  ])

  await user.click(within(pane).getByRole("button", { name: /Issue 1/ }))

  const issue = within(
    await within(pane).findByRole("article", { name: "Issue 1: List every Schedule" }),
  )

  expect(issue.getByText("List every Schedule, as the user asked.")).toBeTruthy()
  expect(
    issue.getByRole("link", {
      name: /^#512 List every Schedule in Settings, Thread still working$/,
    }),
  ).toBeTruthy()
  expect(await issue.findByRole("link", { name: `${working.name}, Working` })).toBeTruthy()

  await user.click(within(pane).getByRole("button", { name: "All Issues" }))
  await user.click(within(pane).getByRole("button", { name: /Issue 1/ }))
  expect(within(pane).getByText(/Issue 1 · 1d/)).toBeTruthy()
})

it("returns to the Issues list from the Issues tab, and keeps focus on a tab pressed with the keyboard", async () => {
  const { user } = mount(
    { seed: Effect.all([leadThreads, seedIssues([listing, restarting])]), handlers: agentHost },
    `/threads/${lead.id}`,
  )

  const pane = await screen.findByRole("tabpanel", { name: "Lead" })
  await openPage(user, pane, "Issues")
  await user.click(await within(pane).findByRole("button", { name: /Issue 1/ }))
  expect(within(pane).getByRole("article", { name: /^Issue 1/ })).toBeTruthy()

  within(pane)
    .getByRole("tab", { name: /^Issues/, selected: true })
    .focus()
  await user.keyboard("{Enter}")
  expect(within(pane).queryByRole("article")).toBeNull()
  expect(within(pane).getByRole("region", { name: "Done" })).toBeTruthy()

  await user.keyboard("{ArrowRight}{Enter}")
  expect(within(pane).getByRole("tab", { name: /^Pull requests/, selected: true })).toBe(
    document.activeElement,
  )
})

it("links the Issues and Threads a Lead's message mentions", async () => {
  const { user } = mount(
    {
      seed: Effect.all([
        leadThreads,
        seedIssues([listing, editing]),
        seedTranscript(
          lead.id,
          turnEvents({
            id: "turn-1",
            message: "Plan the Schedules work",
            context: null,
            sentAt: since,
            parts: [
              TextPart.make({
                text: `Filed [Issue 2](glass://issue/2) and started [the list Thread](glass://thread/${working.id}).`,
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

  await user.click(await screen.findByRole("button", { name: "Close Lead" }))
  await user.click(await screen.findByRole("button", { name: "Issue 2" }))

  const pane = await screen.findByRole("tabpanel", { name: "Lead" })

  const linked = await within(pane).findByRole("article", {
    name: "Issue 2: Edit a Schedule's note",
  })

  expect(within(linked).getByText(editing.description)).toBeTruthy()

  const scrolled = vi.spyOn(Element.prototype, "scrollIntoView")
  await user.click(screen.getByRole("button", { name: "Issue 2" }))
  const title = within(linked).getByRole("heading", { name: editing.title })
  expect(
    scrolled.mock.contexts.some((element) => element instanceof Element && element.contains(title)),
  ).toBe(true)

  await user.click(screen.getByRole("link", { name: "the list Thread" }))
  await waitFor(() => expect(window.location.hash).toBe(`#/threads/${working.id}`))
})

const greeter = (number: number) =>
  new PullRequestRef({ owner: "glass-demo", repo: "greeter", number })

const twoPullRequests = issueOf(1, "List every Schedule", IssueDone.make({}), 1, [
  greeter(512),
  greeter(513),
])

it("keeps the PRs of an Issue whose Threads are gone, on its page and among the Lead's Pull requests", async () => {
  const { user } = mount(
    { seed: Effect.all([seedThreads([lead]), seedIssues([twoPullRequests])]), handlers: agentHost },
    `/threads/${lead.id}`,
  )

  const pane = await screen.findByRole("tabpanel", { name: "Lead" })

  const links = () =>
    within(pane)
      .getAllByRole("link")
      .map((link) => [link.getAttribute("aria-label"), link.getAttribute("href")])

  const kept = [
    ["#513 List every Schedule", "https://github.com/glass-demo/greeter/pull/513"],
    ["#512 List every Schedule", "https://github.com/glass-demo/greeter/pull/512"],
  ]

  await openPage(user, pane, "Pull requests")
  expect(links()).toEqual(kept)

  await openPage(user, pane, "Issues")
  await user.click(await within(pane).findByRole("button", { name: /Issue 1/ }))
  expect(links()).toEqual(kept)
})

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

it("lists a Lead's Notes, the Mandate and the Rules first with who last changed each, and saves the user's edits", async () => {
  const { user } = mount(
    {
      seed: Effect.all([
        leadThreads,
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

it("shows a Lead's Notes and Issue descriptions as Markdown with their line breaks and <placeholders>, opens their links, and edits a Note as text", async () => {
  const written =
    "## Scope\nThe desktop app.\nNot the server, nor feat/<slug>.\n\nSee [the goal](glass://issue/2)."

  const { user } = mount(
    {
      seed: Effect.all([
        leadThreads,
        seedNotes(noteOf("Mandate", written, null)),
        seedIssues([
          issueOf(
            2,
            "Edit a note",
            IssueInProgress.make({}),
            0,
            [],
            "## Goal\n[Setup](docs/setup.md)",
          ),
        ]),
      ]),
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
  await user.click(within(mandate).getByRole("button", { name: "the goal" }))
  expect(await within(pane).findByRole("heading", { name: "Goal" })).toBeTruthy()
  expect(within(pane).getByText("Setup (docs/setup.md)")).toBeTruthy()
})

it("suggests a fresh check for the Rules, adds it to the draft, and suggests it again once the user removes it", async () => {
  const { user } = mount(
    {
      seed: Effect.all([
        leadThreads,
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
        leadThreads,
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
        leadThreads,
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
