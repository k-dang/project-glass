// @vitest-environment happy-dom
import {
  AnswerQuestion,
  InboxThread,
  InboxIssue,
  Issue,
  IssueDone,
  IssueInProgress,
  IssueNeedsYou,
  IssueStanding,
  LoggedEvent,
  MAX_NOTE_CHARS,
  Note,
  PullRequestRef,
  Revision,
  QuestionPart,
  Report,
  ReportWritten,
  type RequestAnswer,
  TextPart,
  ToolCallPart,
  Thread,
  ThreadError,
  ThreadFinishedEvent,
  ThreadPullRequestMergedEvent,
  NoReport,
  StandingIdle,
  StandingWaiting,
  StandingWorking,
  type ThreadStanding,
  ThreadSubject,
  Update,
  TurnDone,
  TurnFailed,
  WaitingRequests,
} from "@glass/contracts"
import { screen, waitFor, within } from "@testing-library/react"
import { DateTime, Effect, Stream } from "effect"
import { expect, it, vi } from "vite-plus/test"
import { turnEvents, settleThreads, thread, threadFields } from "../../test/thread"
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
import { RECENT_TURNS } from "../../../server/test/desktopTests"
import { base } from "../../test/pullRequests"
import { linkedCheckout } from "../../test/checkouts"

const since = DateTime.makeUnsafe("2026-10-26T12:00:00Z")

const lead = new Thread({
  ...threadFields,
  id: "lead-1",
  name: "Desktop",
  lead: { mark: "compass" },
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

const waitingOn = (...threads: ReadonlyArray<Thread>) =>
  Stream.make(
    threads.map((waiting) =>
      InboxThread.make({
        thread: waiting,
        reasons: [WaitingRequests.make({ requests: [question] })],
        since,
      }),
    ),
  )

const withListing = (...threads: Thread[]) =>
  Stream.map(waitingOn(...threads), (items) => [
    ...items,
    InboxIssue.make({
      lead: { id: lead.id, name: lead.name, mark: "compass" },
      number: 1,
      title: listing.title,
      description: listing.description,
      reason: IssueNeedsYou.make({ what: "merge #512" }),
      merge: null,
      since,
    }),
  ])

const standingOf = (of: Thread, standing: ThreadStanding) => ({ threadId: of.id, standing })

const agentHost = {
  WatchThreadStandings: () =>
    Stream.make([
      standingOf(working, StandingWorking.make({})),
      standingOf(asking, StandingWaiting.make({})),
    ]),
  WatchInbox: () => waitingOn(asking),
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
    lead: { mark: "anchor" },
  })

  const finished = new Thread({
    ...threadFields,
    id: "lead-finished",
    name: "Docs",
    lead: { mark: "compass" },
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
        WatchInbox: () => withListing(lead, asking),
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
      handlers: { WatchThreadStandings: () => Stream.make([standingOf(working, failed)]) },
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
      handlers: { WatchInbox: agentHost.WatchInbox },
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
  expect(created.payload).toMatchObject({ name: "Greeter", mark: "anchor", checkout: null })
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

it("opens a Lead beside its Overview, answering its Thread's Question above the composer and opening a PR in the PR workspace", async () => {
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

  const overview = await screen.findByRole("complementary", { name: "Lead pane" })

  const needsYou = await screen.findByRole("region", { name: "Lead requests" })
  const card = within(needsYou).getByRole("region", { name: "The Thread asks" })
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

  const pullRequests = await within(overview).findByRole("region", { name: "Pull requests" })
  await user.click(
    await within(pullRequests).findByRole("link", { name: "#512 List every Schedule in Settings" }),
  )
  await waitFor(() => expect(window.location.hash).toBe("#/reviews/glass-demo/greeter/512"))
})

it("names the repository of each PR of a Lead without one", async () => {
  mount(
    {
      seed: Effect.andThen(listingPullRequest, seedThreads([homeless, asking, working])),
      setup: (client) => client.FollowRepository({ input: "glass-demo/greeter" }),
      handlers: agentHost,
    },
    `/threads/${lead.id}`,
  )

  const overview = await screen.findByRole("complementary", { name: "Lead pane" })
  const pullRequests = await within(overview).findByRole("region", { name: "Pull requests" })
  expect(
    await within(pullRequests).findByRole("link", {
      name: "greeter#512 List every Schedule in Settings",
    }),
  ).toBeTruthy()
  expect(
    screen.getByRole("link", { name: working.name, description: /PR greeter#512,/ }),
  ).toBeTruthy()
})

it("changes a Lead's mark, and retires it", async () => {
  const { user } = mount({ seed: seedThreads([lead]) }, `/threads/${lead.id}`)

  const pane = await screen.findByRole("complementary", { name: "Lead pane" })

  await user.click(screen.getByRole("button", { name: "Change Desktop's mark" }))
  await user.click(await screen.findByRole("button", { name: "Anchor" }))
  await user.click(screen.getByRole("button", { name: "Change Desktop's mark" }))
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Anchor" }).getAttribute("aria-pressed")).toBe(
      "true",
    ),
  )
  await user.keyboard("{Escape}")

  await user.click(within(pane).getByRole("button", { name: "Retire Desktop" }))
  await user.click(await screen.findByRole("button", { name: "Retire Lead" }))

  await waitFor(() => expect(screen.queryByRole("link", { name: "Desktop" })).toBeNull())
  await waitFor(() => expect(window.location.hash).not.toContain(lead.id))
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
  expect(await screen.findByRole("complementary", { name: "Lead pane" })).toBeTruthy()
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

const listing = issueOf(1, "List every Schedule", IssueNeedsYou.make({ what: "merge #512" }), 1)

const editing = issueOf(2, "Edit a Schedule's note", IssueInProgress.make({}), 0)

const restarting = issueOf(3, "Keep Schedules across a restart", IssueDone.make({}), 2)

const naming = issueOf(4, "Name the Schedules", IssueDone.make({}), 30)

const issueNames = (articles: ReadonlyArray<HTMLElement>) =>
  articles.map((article) => article.getAttribute("aria-label"))

it("attributes a Report snapshot to the renamed Thread and opens its evidence in the Lead", async () => {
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
    report: ReportWritten.make({ report, outdated: true }),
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
            parts: [TextPart.make({ text: "Check the timezone first." })],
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
                        report: NoReport.make({}),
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
  expect(screen.getByText("Check the timezone first.")).toBeTruthy()
  expect(update.queryByText(report.changed)).toBeNull()
  expect(screen.getByRole("button", { name: /1 background update/ })).toBeTruthy()
  expect(update.queryByText(/finished/)).toBeNull()
  await user.click(update.getByRole("button", { name: /Report.*schedule-list.*Issue 1.*Outdated/ }))
  expect(await update.findByRole("link", { name: working.name + " · Issue 1" })).toBeTruthy()
  expect(update.getByText(report.changed)).toBeTruthy()
  expect(update.getByText("The fixture uses UTC.")).toBeTruthy()
  await user.click(update.getByRole("button", { name: /No Report/ }))
  expect(await update.findByText("The agent changed files without writing one.")).toBeTruthy()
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
            ended: { at: since, ending: TurnDone.make({ quiet: true }) },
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
    turnEvents({
      id: "turn-" + i,
      message: "",
      sentAt: since,
      ended: { at: since, ending: TurnDone.make(i === 2 ? {} : { quiet: true }) },
      parts: i === 2 ? [TextPart.make({ text: "No action needed." })] : [],
      context: Update.make({
        subscriptions: [
          {
            subscriptionId: "sub",
            subject: ThreadSubject.make({ threadId: working.id }),
            note: "",
            events: [new LoggedEvent({ id: i + 1, source: "glass", occurredAt: since, event })],
          },
        ],
      }),
    }),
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

it.each([
  { does: "folds a reply that only acknowledges a merge", calls: [], folded: true },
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

  const events = turnEvents({
    id: "merged",
    message: "",
    sentAt: since,
    ended: { at: since, ending: TurnDone.make({}) },
    parts: [...calls, TextPart.make({ text: "That completes the work." })],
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

  const { user } = mount(
    { seed: Effect.andThen(leadThreads, seedTranscript(lead.id, events)) },
    `/threads/${lead.id}`,
  )

  const updates = await screen.findByRole("button", { name: /1 background update · #512 merged/ })
  expect(screen.queryByText("That completes the work.") === null).toBe(folded)

  await user.click(updates)
  expect(await screen.findByText("That completes the work.")).toBeTruthy()
})

it("keeps an unfinished answer while paging through a Lead’s requests and routes it to the asking Thread", async () => {
  const replies: string[] = []
  const messages: string[] = []

  const { user } = mount(
    {
      seed: leadThreads,
      handlers: {
        WatchInbox: () =>
          Stream.map(waitingOn(asking), (items) => [
            ...items,
            InboxIssue.make({
              lead: { id: lead.id, name: lead.name, mark: "compass" },
              number: 1,
              title: listing.title,
              description: listing.description,
              reason: IssueNeedsYou.make({
                what: "Choose the default time",
                choices: ["Morning", "Evening"],
              }),
              since,
              merge: null,
            }),
          ]),
        SendMessage: ({ threadId, message }) =>
          Effect.sync(() => void messages.push(threadId + " " + message)),
        AnswerRequest: ({ threadId }) => Effect.sync(() => void replies.push(threadId)),
      },
    },
    `/threads/${lead.id}`,
  )

  const dock = within(await screen.findByRole("region", { name: "Lead requests" }))
  await user.click(dock.getByRole("radio", { name: "Keep it" }))
  await user.click(dock.getByRole("button", { name: "Next request" }))
  await user.click(dock.getByRole("button", { name: "Morning" }))
  await waitFor(() => expect(messages).toEqual([lead.id + " For Issue 1, I choose Morning"]))
  await user.click(dock.getByRole("button", { name: "Previous request" }))
  await user.click(dock.getByRole("button", { name: "Answer" }))
  await waitFor(() => expect(replies).toEqual([asking.id]))
})

it("groups a Lead's Overview by Issue, leaving out empty groups and saying what an Issue needs from you", async () => {
  mount(
    {
      seed: Effect.all([
        listingPullRequest,
        leadThreads,
        seedIssues([naming, listing, restarting]),
      ]),
      setup: (client) => client.FollowRepository({ input: "glass-demo/greeter" }),
      handlers: { ...agentHost, WatchInbox: () => withListing(asking) },
    },
    `/threads/${lead.id}`,
  )

  const pane = await screen.findByRole("complementary", { name: "Lead pane" })
  const needsYou = await within(pane).findByRole("region", { name: "Needs you" })
  const listed = await within(needsYou).findByRole("article", { name: /^Issue 1:/ })
  expect(within(listed).getByText(/merge #512/)).toBeTruthy()
  expect(await within(listed).findByRole("link", { name: `${working.name}, Working` })).toBeTruthy()
  expect(
    within(needsYou).getByRole("link", { name: `${asking.name}, Waiting on you` }),
  ).toBeTruthy()

  expect(await within(pane).findByRole("region", { name: "Pull requests" })).toBeTruthy()
  expect(
    issueNames(within(within(pane).getByRole("region", { name: "Done" })).getAllByRole("article")),
  ).toEqual(["Issue 3: Keep Schedules across a restart"])
  expect(within(pane).queryByRole("region", { name: "In progress" })).toBeNull()
})

const merging = issueOf(
  1,
  "List every Schedule",
  IssueNeedsYou.make({
    what: "merge #512",
    merge: {
      pullRequest: new PullRequestRef({ owner: "glass-demo", repo: "greeter", number: 512 }),
      revision: new Revision({ base: "b0", head: "h1" }),
    },
  }),
  1,
)

it("shows an Issue as in progress while the Inbox hides its merge request", async () => {
  const { user } = mount(
    { seed: Effect.all([leadThreads, seedIssues([merging])]), handlers: agentHost },
    `/threads/${lead.id}`,
  )

  const pane = await screen.findByRole("complementary", { name: "Lead pane" })
  const inProgress = await within(pane).findByRole("region", { name: "In progress" })
  expect(within(inProgress).getByRole("article", { name: /^Issue 1:/ })).toBeTruthy()
  expect(within(pane).queryByText(/merge #512/)).toBeNull()

  await user.click(within(pane).getByRole("tab", { name: "Issues" }))
  expect(await within(pane).findByRole("article", { name: /^Issue 1:/ })).toBeTruthy()
  expect(within(pane).queryByText(/merge #512/)).toBeNull()
})

it("keeps an Issue's merge request in the Lead pane until the Inbox arrives", async () => {
  const { user } = mount(
    {
      seed: Effect.all([leadThreads, seedIssues([merging])]),
      handlers: { ...agentHost, WatchInbox: () => Stream.never },
    },
    `/threads/${lead.id}`,
  )

  const pane = await screen.findByRole("complementary", { name: "Lead pane" })
  await user.click(within(pane).getByRole("tab", { name: "Issues" }))
  expect(await within(pane).findByText(/merge #512/)).toBeTruthy()
})

it("lists every Issue in a Lead's Issues tab, newest change first, each unfolding to its description and Threads", async () => {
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

  const pane = await screen.findByRole("complementary", { name: "Lead pane" })
  await user.click(within(pane).getByRole("tab", { name: "Issues" }))

  await waitFor(() =>
    expect(issueNames(within(pane).getAllByRole("article"))).toEqual([
      "Issue 2: Edit a Schedule's note",
      "Issue 1: List every Schedule",
      "Issue 3: Keep Schedules across a restart",
      "Issue 4: Name the Schedules",
    ]),
  )
  const [edited] = within(pane).getAllByRole("article")
  const row = within(edited!).getByRole("button", { name: /Issue 2/ })
  expect(within(edited!).queryByText(editing.description)).toBeNull()
  expect(within(edited!).queryByRole("link")).toBeNull()
  expect(await within(pane).findByRole("button", { name: /Issue 1.*#512$/ })).toBeTruthy()

  await user.click(row)
  expect(within(edited!).getByText(editing.description)).toBeTruthy()
  expect(
    await within(edited!).findByRole("link", { name: `${asking.name}, Waiting on you` }),
  ).toBeTruthy()

  await user.click(row)
  expect(within(edited!).queryByText(editing.description)).toBeNull()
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

  await user.click(await screen.findByRole("button", { name: "Close the Lead pane" }))
  await user.click(await screen.findByRole("button", { name: "Issue 2" }))

  const pane = await screen.findByRole("complementary", { name: "Lead pane" })

  const linked = await within(pane).findByRole("article", {
    name: "Issue 2: Edit a Schedule's note",
    current: true,
  })

  expect(within(linked).getByText(editing.description)).toBeTruthy()

  await user.click(within(linked).getByRole("button", { name: /Issue 2/ }))
  expect(within(linked).queryByText(editing.description)).toBeNull()
  await user.click(screen.getByRole("button", { name: "Issue 2" }))
  expect(within(linked).getByText(editing.description)).toBeTruthy()

  const scrolled = vi.spyOn(linked, "scrollIntoView")
  await user.click(screen.getByRole("button", { name: "Issue 2" }))
  expect(scrolled).toHaveBeenCalledOnce()

  await user.click(screen.getByRole("link", { name: "the list Thread" }))
  await waitFor(() => expect(window.location.hash).toBe(`#/threads/${working.id}`))
})

const greeter = (number: number) =>
  new PullRequestRef({ owner: "glass-demo", repo: "greeter", number })

const twoPullRequests = issueOf(1, "List every Schedule", IssueDone.make({}), 1, [
  greeter(512),
  greeter(513),
])

it("shows a Done Issue as one line whose PRs open their reviews and whose title opens it in the Issues tab", async () => {
  const { user } = mount(
    {
      seed: Effect.all([leadThreads, seedIssues([twoPullRequests]), settleThreads([working.id])]),
      handlers: agentHost,
    },
    `/threads/${lead.id}`,
  )

  const pane = await screen.findByRole("complementary", { name: "Lead pane" })
  const done = within(await within(pane).findByRole("region", { name: "Done" }))
  expect(done.getByRole("article").textContent).toBe("List every Schedule#512#5131d")
  expect(
    done.getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")]),
  ).toEqual([
    ["#512", "/#/reviews/glass-demo/greeter/512"],
    ["#513", "/#/reviews/glass-demo/greeter/513"],
  ])
  expect(done.queryByRole("button", { name: "All done Issues" })).toBeNull()

  await user.click(done.getByRole("button", { name: "List every Schedule" }))

  const issue = within(
    await within(pane).findByRole("article", {
      name: "Issue 1: List every Schedule",
      current: true,
    }),
  )

  expect(issue.getByRole("button", { name: /Issue 1.*#512, #513$/ })).toBeTruthy()
  expect(issue.getByRole("link", { name: `${working.name}, Working` })).toBeTruthy()
})

it("keeps the Overview's Done group, with its link to the Issues tab, when every Done Issue is older", async () => {
  mount(
    { seed: Effect.all([leadThreads, seedIssues([naming])]), handlers: agentHost },
    `/threads/${lead.id}`,
  )

  const pane = await screen.findByRole("complementary", { name: "Lead pane" })
  const done = within(await within(pane).findByRole("region", { name: "Done" }))
  expect(done.queryByRole("article")).toBeNull()
  expect(done.getByRole("button", { name: "All done Issues" })).toBeTruthy()
})

it("links to the Issues tab from the Overview's Done group when older Done Issues are left out", async () => {
  const { user } = mount(
    { seed: Effect.all([leadThreads, seedIssues([naming, restarting])]), handlers: agentHost },
    `/threads/${lead.id}`,
  )

  const pane = await screen.findByRole("complementary", { name: "Lead pane" })
  const done = within(await within(pane).findByRole("region", { name: "Done" }))
  expect(issueNames(done.getAllByRole("article"))).toEqual([
    "Issue 3: Keep Schedules across a restart",
  ])

  await user.click(done.getByRole("button", { name: "All done Issues" }))
  expect(
    await within(pane).findByRole("article", { name: "Issue 4: Name the Schedules" }),
  ).toBeTruthy()
})

const noteOf = (name: string, text: string, changedBy: string | null) =>
  new Note({ name, text, changedBy, changedAt: since, version: 1 })

const notesTab = async (user: ReturnType<typeof mount>["user"], count: number) => {
  const pane = await screen.findByRole("complementary", { name: "Lead pane" })
  await user.click(await within(pane).findByRole("tab", { name: `Notes ${count}` }))

  return pane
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

  const pane = await notesTab(user, 3)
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

it("previews a Lead's Notes and Issue descriptions as Markdown, and edits a previewed Note as text", async () => {
  const { user } = mount(
    {
      seed: Effect.all([
        leadThreads,
        seedNotes(noteOf("Mandate", "## Scope", null)),
        seedIssues([issueOf(2, "Edit a note", IssueInProgress.make({}), 0, [], "## Goal")]),
      ]),
    },
    `/threads/${lead.id}`,
  )

  const pane = await notesTab(user, 1)
  const mandate = within(pane).getByRole("region", { name: "Mandate" })
  expect(within(mandate).getByText("## Scope")).toBeTruthy()

  await user.click(within(mandate).getByRole("button", { name: "Preview" }))
  expect(await within(mandate).findByRole("heading", { name: "Scope" })).toBeTruthy()

  await user.click(within(mandate).getByRole("button", { name: "Edit" }))
  expect(within(mandate).getByRole("textbox")).toHaveProperty("value", "## Scope")

  await user.click(within(pane).getByRole("tab", { name: "Issues" }))
  await user.click(await within(pane).findByRole("button", { name: /Issue 2/ }))
  expect(await within(pane).findByRole("heading", { name: "Goal" })).toBeTruthy()

  await user.click(within(pane).getByRole("button", { name: "Preview" }))
  expect(within(pane).getByText("## Goal")).toBeTruthy()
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

  const pane = await notesTab(user, 2)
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

  const pane = await notesTab(user, 2)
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

  const pane = await notesTab(user, 2)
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
