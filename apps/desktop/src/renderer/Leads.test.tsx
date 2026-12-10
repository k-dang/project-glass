// @vitest-environment happy-dom
import {
  AnswerQuestion,
  InboxThread,
  Issue,
  IssueDone,
  IssueInProgress,
  IssueNeedsYou,
  type IssueStanding,
  type Lead,
  LocalCheckout,
  type NewLead,
  Note,
  NoteChanged,
  NoteRefused,
  PullRequestOpen,
  PullRequestRef,
  QuestionPart,
  type RequestAnswer,
  TextPart,
  Thread,
  ThreadError,
  ThreadPullRequest,
  TranscriptSnapshot,
  TurnDone,
  WaitingRequests,
} from "@glass/contracts"
import { screen, waitFor, within } from "@testing-library/react"
import { DateTime, Effect, Stream, SubscriptionRef } from "effect"
import { expect, it } from "vite-plus/test"
import { threadFields } from "../../test/thread"
import { mount } from "../../test/threadApp"

const since = DateTime.makeUnsafe("2026-10-26T12:00:00Z")

const leadOf = (changed: Lead) =>
  new Thread({ ...threadFields, id: "lead-1", name: "Desktop", lead: changed })

const lead = leadOf({ mark: "compass" })

const asking = new Thread({
  ...threadFields,
  id: "asking-1",
  name: "agent/schedule-note",
  startedBy: lead.id,
  issue: 2,
})

const working = new Thread({
  ...threadFields,
  id: "working-1",
  name: "agent/schedule-list",
  startedBy: lead.id,
  issue: 1,
})

const ordinary = new Thread({ ...threadFields, id: "ordinary-1", name: "agent/flaky-drag" })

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

const pullRequest = new ThreadPullRequest({
  threadId: working.id,
  ref: new PullRequestRef({ owner: "glass-demo", repo: "greeter", number: 512 }),
  url: "https://github.com/glass-demo/greeter/pull/512",
  title: "List every Schedule in Settings",
  state: PullRequestOpen.make({ checks: "passing" }),
})

const leadHandlers = {
  WatchThreads: () => Stream.make([lead, asking, working, ordinary]),
  WatchWorkingThreads: () => Stream.make([working.id]),
  WatchThreadPullRequests: () => Stream.make([pullRequest]),
  WatchTranscript: () =>
    Stream.make(TranscriptSnapshot.make({ turns: [], queued: [], status: null })),
  WatchInbox: () =>
    Stream.make([
      InboxThread.make({
        thread: asking,
        reasons: [WaitingRequests.make({ requests: [question] })],
        since,
      }),
    ]),
}

it("lists Leads apart, each with its mark, name and Threads waiting on you, its Threads nested and foldable", async () => {
  const user = mount(leadHandlers, "/threads")

  const leads = await screen.findByRole("region", { name: "Leads" })
  expect(
    within(leads).getByRole("link", { name: "Desktop", description: "1 waiting on you" }),
  ).toBeTruthy()

  const nested = within(leads).getByRole("list", { name: "Threads of Desktop" })
  expect(
    within(nested)
      .getAllByRole("link")
      .map((link) => link.getAttribute("aria-label")),
  ).toEqual([asking.name, working.name])
  expect(
    within(nested).getByRole("link", { name: asking.name, description: "Waiting on you" }),
  ).toBeTruthy()
  expect(
    within(nested).getByRole("link", { name: working.name, description: "Working" }),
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

it("marks a Lead by its own Thread's state, counting its own Question as waiting on you", async () => {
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
      ...leadHandlers,
      WatchThreads: () => Stream.make([lead, asking, busy, finished]),
      WatchWorkingThreads: () => Stream.make([busy.id]),
      WatchUnseenTurns: () =>
        Stream.make([{ threadId: finished.id, ended: { at: since, ending: TurnDone.make({}) } }]),
      WatchInbox: () =>
        Stream.make(
          [lead, asking].map((thread) =>
            InboxThread.make({
              thread,
              reasons: [WaitingRequests.make({ requests: [question] })],
              since,
            }),
          ),
        ),
    },
    "/threads",
  )

  const leads = await screen.findByRole("region", { name: "Leads" })
  expect(
    await within(leads).findByRole("link", {
      name: "Desktop",
      description: "Waiting on you 2 waiting on you",
    }),
  ).toBeTruthy()
  expect(
    await within(leads).findByRole("link", { name: "Server", description: "Working" }),
  ).toBeTruthy()
  expect(
    await within(leads).findByRole("link", { name: "Docs", description: "Finished" }),
  ).toBeTruthy()
})

it("lists a Lead's Settled Thread under Settled with its Lead's mark, and nests it again once brought back", async () => {
  const settledIds = Effect.runSync(SubscriptionRef.make<ReadonlyArray<string>>([working.id]))
  const broughtBack: Array<string> = []

  const user = mount(
    {
      ...leadHandlers,
      WatchSettledThreads: () => SubscriptionRef.changes(settledIds),
      BringBackThread: ({ threadId }) =>
        Effect.sync(() => void broughtBack.push(threadId)).pipe(
          Effect.andThen(
            SubscriptionRef.update(settledIds, (ids) => ids.filter((id) => id !== threadId)),
          ),
        ),
    },
    "/threads",
  )

  const leads = await screen.findByRole("region", { name: "Leads" })
  const nested = await within(leads).findByRole("list", { name: "Threads of Desktop" })
  expect(within(nested).queryByRole("link", { name: working.name })).toBeNull()

  const settled = await screen.findByRole("region", { name: /Settled/ })
  await user.click(within(settled).getByRole("button", { name: /^Settled/ }))
  expect(
    await within(settled).findByRole("link", { name: working.name, description: /^Desktop / }),
  ).toBeTruthy()

  await user.click(within(settled).getByRole("button", { name: `Bring back ${working.name}` }))

  expect(await within(nested).findByRole("link", { name: working.name })).toBeTruthy()
  expect(broughtBack).toEqual([working.id])
})

it("starts a Lead from its own dialog once it has a name and a Mandate, sending no message", async () => {
  const created: Array<NewLead> = []
  const threads = Effect.runSync(SubscriptionRef.make<ReadonlyArray<Thread>>([lead]))

  const started = new Thread({
    ...threadFields,
    id: "lead-2",
    name: "Greeter",
    lead: { mark: "anchor" },
  })

  const user = mount(
    {
      ...leadHandlers,
      WatchThreads: () => SubscriptionRef.changes(threads),
      ListLocalCheckouts: () =>
        Effect.succeed([
          new LocalCheckout({ repository: threadFields.repository, path: "/src/greeter" }),
        ]),
      GetNewThreadDefaultBranch: () => Effect.succeed("main"),
      ListNewThreadBranches: () => Effect.succeed(["main"]),
      CreateLead: (input) =>
        Effect.sync(() => created.push(input)).pipe(
          Effect.andThen(SubscriptionRef.update(threads, (all) => [...all, started])),
          Effect.as(started),
        ),
    },
    "/threads",
  )

  await user.click(await screen.findByRole("button", { name: "New Lead" }))
  const dialog = await screen.findByRole("dialog", { name: "New Lead" })
  const start = await within(dialog).findByRole("button", { name: "Start Lead" })

  await user.type(within(dialog).getByRole("textbox", { name: "Lead name" }), "Greeter")
  expect(start).toHaveProperty("disabled", true)

  await user.type(
    within(dialog).getByRole("textbox", { name: "Mandate" }),
    "The greeting and its tests.",
  )
  await waitFor(() => expect(start).toHaveProperty("disabled", false))
  await user.click(start)

  await screen.findByRole("button", { name: "Change Greeter's mark" })
  expect(screen.queryByRole("dialog", { name: "New Lead" })).toBeNull()
  expect(created).toMatchObject([
    { name: "Greeter", mark: "anchor", mandate: "The greeting and its tests.", baseBranch: "main" },
  ])
  expect(created[0]).not.toHaveProperty("message")
})

it("keeps the New Lead dialog open with why a Lead couldn't start, and forgets it once closed", async () => {
  const user = mount(
    {
      ...leadHandlers,
      ListLocalCheckouts: () =>
        Effect.succeed([
          new LocalCheckout({ repository: threadFields.repository, path: "/src/greeter" }),
        ]),
      GetNewThreadDefaultBranch: () => Effect.succeed("main"),
      ListNewThreadBranches: () => Effect.succeed(["main"]),
      CreateLead: () => Effect.fail(new ThreadError({ message: "The checkout is busy." })),
    },
    "/threads",
  )

  await user.click(await screen.findByRole("button", { name: "New Lead" }))
  const dialog = await screen.findByRole("dialog", { name: "New Lead" })
  const start = await within(dialog).findByRole("button", { name: "Start Lead" })
  await user.type(within(dialog).getByRole("textbox", { name: "Lead name" }), "Greeter")
  await user.type(within(dialog).getByRole("textbox", { name: "Mandate" }), "The greeting.")
  await waitFor(() => expect(start).toHaveProperty("disabled", false))
  await user.click(start)

  expect((await within(dialog).findByRole("alert")).textContent).toContain("The checkout is busy.")
  expect(start).toHaveProperty("disabled", false)

  await user.click(within(dialog).getByRole("button", { name: "Cancel" }))
  await user.click(screen.getByRole("button", { name: "New Lead" }))
  const reopened = await screen.findByRole("dialog", { name: "New Lead" })
  expect(within(reopened).queryByRole("alert")).toBeNull()
})

it("opens a Lead beside its Overview, answering its Thread's Question there and opening a PR in the PR workspace", async () => {
  const answers: Array<{ threadId: string; answer: RequestAnswer }> = []

  const user = mount(
    {
      ...leadHandlers,
      AnswerRequest: ({ threadId, answer }) =>
        Effect.sync(() => void answers.push({ threadId, answer })),
    },
    `/threads/${lead.id}`,
  )

  const overview = await screen.findByRole("complementary", { name: "Lead pane" })

  const needsYou = within(overview).getByRole("region", { name: "Needs you" })
  const card = within(needsYou).getByRole("region", { name: "The Thread asks" })
  await user.click(within(card).getByRole("radio", { name: "Keep it" }))
  await user.click(within(card).getByRole("button", { name: "Answer" }))

  expect(answers).toEqual([
    {
      threadId: asking.id,
      answer: AnswerQuestion.make({ answers: [{ chosen: ["Keep it"], text: null }] }),
    },
  ])

  const pullRequests = within(overview).getByRole("region", { name: "Pull requests" })
  await user.click(within(pullRequests).getByRole("link", { name: `#512 ${pullRequest.title}` }))
  await waitFor(() => expect(window.location.hash).toBe("#/reviews/glass-demo/greeter/512"))
})

it("changes a Lead's mark, and retires it", async () => {
  const threads = Effect.runSync(SubscriptionRef.make<ReadonlyArray<Thread>>([lead, ordinary]))
  const retired: Array<string> = []

  const change = (threadId: string, changed: Lead) =>
    SubscriptionRef.updateAndGet(threads, (current) =>
      current.map((thread) => (thread.id === threadId ? leadOf(changed) : thread)),
    ).pipe(Effect.map((current) => current.find(({ id }) => id === threadId)!))

  const user = mount(
    {
      WatchThreads: () => SubscriptionRef.changes(threads),
      WatchTranscript: () =>
        Stream.make(TranscriptSnapshot.make({ turns: [], queued: [], status: null })),
      ChangeLead: ({ threadId, lead: changed }) => change(threadId, changed),
      RemoveThread: ({ threadId }) =>
        Effect.sync(() => void retired.push(threadId)).pipe(
          Effect.andThen(
            SubscriptionRef.update(threads, (current) =>
              current.filter(({ id }) => id !== threadId),
            ),
          ),
        ),
    },
    `/threads/${lead.id}`,
  )

  const pane = await screen.findByRole("complementary", { name: "Lead pane" })

  await user.click(screen.getByRole("button", { name: "Change Desktop's mark" }))
  await user.click(await screen.findByRole("button", { name: "Anchor" }))
  await user.click(screen.getByRole("button", { name: "Change Desktop's mark" }))
  expect((await screen.findByRole("button", { name: "Anchor" })).getAttribute("aria-pressed")).toBe(
    "true",
  )
  await user.keyboard("{Escape}")

  await user.click(within(pane).getByRole("button", { name: "Retire Desktop" }))
  await user.click(await screen.findByRole("button", { name: "Retire Lead" }))

  await waitFor(() => expect(screen.queryByRole("link", { name: "Desktop" })).toBeNull())
  expect(retired).toEqual([lead.id])
  expect(window.location.hash).not.toContain(lead.id)
})

it("names a Lead's repository in its title", async () => {
  mount(leadHandlers, `/threads/${lead.id}`)

  expect((await screen.findByRole("heading", { level: 1, name: /Desktop/ })).textContent).toContain(
    "glass-demo/greeter",
  )
})

it("names its Lead in a started Thread's title, linking to the Lead", async () => {
  const user = mount(leadHandlers, `/threads/${working.id}`)
  const list = await screen.findByRole("navigation", { name: "Threads list" })

  const [inTitle] = (await screen.findAllByRole("link", { name: "Desktop" })).filter(
    (link) => !list.contains(link),
  )

  await user.click(inTitle!)

  await waitFor(() => expect(window.location.hash).toBe(`#/threads/${lead.id}`))
  expect(await screen.findByRole("complementary", { name: "Lead pane" })).toBeTruthy()
})

const issueOf = (number: number, title: string, standing: IssueStanding, daysAgo: number) =>
  new Issue({
    leadId: lead.id,
    number,
    title,
    description: `${title}, as the user asked.`,
    standing,
    changedAt: DateTime.subtract(DateTime.nowUnsafe(), { days: daysAgo }),
  })

const listing = issueOf(1, "List every Schedule", IssueNeedsYou.make({ what: "merge #512" }), 1)

const editing = issueOf(2, "Edit a Schedule's note", IssueInProgress.make({}), 0)

const restarting = issueOf(3, "Keep Schedules across a restart", IssueDone.make({}), 2)

const naming = issueOf(4, "Name the Schedules", IssueDone.make({}), 30)

const issueNames = (articles: ReadonlyArray<HTMLElement>) =>
  articles.map((article) => article.getAttribute("aria-label"))

it("groups a Lead's Overview by Issue, leaving out empty groups and saying what an Issue needs from you", async () => {
  mount(
    { ...leadHandlers, WatchIssues: () => Stream.make([naming, listing, restarting]) },
    `/threads/${lead.id}`,
  )

  const pane = await screen.findByRole("complementary", { name: "Lead pane" })
  const needsYou = await within(pane).findByRole("region", { name: "Needs you" })
  const listed = within(needsYou).getByRole("article", { name: "Issue 1: List every Schedule" })
  expect(within(listed).getByText(/merge #512/)).toBeTruthy()
  expect(within(listed).getByRole("link", { name: `${working.name}, Working` })).toBeTruthy()
  expect(within(needsYou).getByRole("region", { name: "The Thread asks" })).toBeTruthy()

  expect(within(pane).getByRole("region", { name: "Pull requests" })).toBeTruthy()
  expect(
    issueNames(within(within(pane).getByRole("region", { name: "Done" })).getAllByRole("article")),
  ).toEqual(["Issue 3: Keep Schedules across a restart"])
  expect(within(pane).queryByRole("region", { name: "In progress" })).toBeNull()
})

it("lists every Issue in a Lead's Issues tab, newest change first, each with its description and Threads", async () => {
  const user = mount(
    { ...leadHandlers, WatchIssues: () => Stream.make([naming, listing, editing, restarting]) },
    `/threads/${lead.id}`,
  )

  const pane = await screen.findByRole("complementary", { name: "Lead pane" })
  await user.click(within(pane).getByRole("tab", { name: "Issues" }))

  const issues = await within(pane).findAllByRole("article")
  expect(issueNames(issues)).toEqual([
    "Issue 2: Edit a Schedule's note",
    "Issue 1: List every Schedule",
    "Issue 3: Keep Schedules across a restart",
    "Issue 4: Name the Schedules",
  ])
  expect(within(issues[0]!).getByText(editing.description)).toBeTruthy()
  expect(
    within(issues[0]!).getByRole("link", { name: `${asking.name}, Waiting on you` }),
  ).toBeTruthy()
})

it("counts a Lead's Issues that need you with its Threads waiting on a Question", async () => {
  mount({ ...leadHandlers, WatchIssues: () => Stream.make([listing, editing]) }, "/threads")

  const leads = await screen.findByRole("region", { name: "Leads" })
  expect(
    await within(leads).findByRole("link", { name: "Desktop", description: "2 waiting on you" }),
  ).toBeTruthy()
})

it("names the Issue a started Thread works on in its title", async () => {
  mount({ ...leadHandlers, WatchIssues: () => Stream.make([listing]) }, `/threads/${working.id}`)

  expect(
    await screen.findByRole("link", { name: "Desktop · Issue 1: List every Schedule" }),
  ).toBeTruthy()
})

it("links the Issues and Threads a Lead's message mentions", async () => {
  const sentAt = DateTime.makeUnsafe("2026-10-26T12:00:00Z")

  const mentioning = TranscriptSnapshot.make({
    turns: [
      {
        id: "turn-1",
        message: "Plan the Schedules work",
        images: [],
        context: null,
        feedback: [],
        sentAt,
        parts: [
          TextPart.make({
            text: "Filed [Issue 2](glass://issue/2) and started [the list Thread](glass://thread/working-1).",
          }),
        ],
        ended: { at: sentAt, ending: TurnDone.make({}) },
      },
    ],
    queued: [],
    status: null,
  })

  const user = mount(
    {
      ...leadHandlers,
      WatchIssues: () => Stream.make([listing, editing]),
      WatchTranscript: ({ threadId }) =>
        Stream.make(
          threadId === lead.id
            ? mentioning
            : TranscriptSnapshot.make({ turns: [], queued: [], status: null }),
        ),
    },
    `/threads/${lead.id}`,
  )

  await user.click(await screen.findByRole("button", { name: "Close the Lead pane" }))
  await user.click(await screen.findByRole("button", { name: "Issue 2" }))

  const pane = await screen.findByRole("complementary", { name: "Lead pane" })
  expect(
    await within(pane).findByRole("article", {
      name: "Issue 2: Edit a Schedule's note",
      current: true,
    }),
  ).toBeTruthy()

  await user.click(screen.getByRole("link", { name: "the list Thread" }))
  await waitFor(() => expect(window.location.hash).toBe(`#/threads/${working.id}`))
})

it("keeps a Lead's Settled Thread under its Issue in the Overview's Done group and the Issues tab", async () => {
  const listed = issueOf(1, "List every Schedule", IssueDone.make({}), 1)

  const user = mount(
    {
      ...leadHandlers,
      WatchIssues: () => Stream.make([listed]),
      WatchSettledThreads: () => Stream.make([working.id]),
    },
    `/threads/${lead.id}`,
  )

  const pane = await screen.findByRole("complementary", { name: "Lead pane" })
  const done = await within(pane).findByRole("region", { name: "Done" })
  expect(within(done).getByRole("link", { name: `${working.name}, Working` })).toBeTruthy()

  await user.click(within(pane).getByRole("tab", { name: "Issues" }))
  const issue = await within(pane).findByRole("article", { name: "Issue 1: List every Schedule" })
  expect(within(issue).getByRole("link", { name: `${working.name}, Working` })).toBeTruthy()
})

const noteOf = (name: string, text: string, changedBy: string | null, version = 1) =>
  new Note({ name, text, changedBy, changedAt: since, version })

it("lists a Lead's Notes, the Mandate and the Rules first with who last changed each, and saves the user's edits", async () => {
  const notes = Effect.runSync(
    SubscriptionRef.make<ReadonlyArray<Note>>([
      noteOf("Mandate", "The desktop app: its Areas and Settings.", null),
      noteOf("Rules", "Use the glossary's words.", lead.id),
      noteOf("schedule-list.md", "The list reads Schedules from one stream.", working.id),
    ]),
  )

  const written: Array<{ readonly name: string; readonly text: string }> = []

  const user = mount(
    {
      ...leadHandlers,
      WatchNotes: () => SubscriptionRef.changes(notes),
      WriteNote: ({ name, text, version }) =>
        Effect.sync(() => written.push({ name, text })).pipe(
          Effect.andThen(
            SubscriptionRef.updateAndGet(notes, (current) =>
              current.map((note) =>
                note.name === name ? noteOf(name, text, null, (version ?? 0) + 1) : note,
              ),
            ),
          ),
          Effect.map((current) => current.find((note) => note.name === name)!),
        ),
    },
    `/threads/${lead.id}`,
  )

  const pane = await screen.findByRole("complementary", { name: "Lead pane" })
  await user.click(within(pane).getByRole("tab", { name: "Notes 3" }))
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

  await user.click(within(listed).getByRole("button", { name: /^Rules/ }))
  const rules = within(pane).getByRole("region", { name: "Rules" })
  await user.click(within(rules).getByRole("button", { name: "Edit" }))
  await user.type(within(rules).getByRole("textbox", { name: "Text of Rules" }), " Keep PRs small.")
  await user.click(within(rules).getByRole("button", { name: "Save" }))
  expect(await within(rules).findByText("Use the glossary's words. Keep PRs small.")).toBeTruthy()
  expect(rows()[1]).toEqual(["Rules", "you"])

  await user.click(within(listed).getByRole("button", { name: /^Mandate/ }))
  const mandate = within(pane).getByRole("region", { name: "Mandate" })
  await user.click(within(mandate).getByRole("button", { name: "Edit" }))
  const text = within(mandate).getByRole("textbox", { name: "Text of Mandate" })
  await user.clear(text)
  expect(within(mandate).getByRole("button", { name: "Save" })).toHaveProperty("disabled", true)
  await user.type(text, "Only Settings.")
  await user.click(within(mandate).getByRole("button", { name: "Save" }))

  await waitFor(() =>
    expect(screen.getByRole("heading", { level: 1, name: /Desktop/ }).textContent).toContain(
      "Only Settings.",
    ),
  )
  expect(written).toEqual([
    { name: "Rules", text: "Use the glossary's words. Keep PRs small." },
    { name: "Mandate", text: "Only Settings." },
  ])
})

it("keeps a refused save's reason on the Note it was for", async () => {
  const user = mount(
    {
      ...leadHandlers,
      WatchNotes: () =>
        Stream.make([
          noteOf("Mandate", "The desktop app.", null),
          noteOf("Rules", "Use the glossary's words.", null),
        ]),
      WriteNote: () =>
        Effect.fail(new NoteRefused({ message: "A Note holds at most 20,000 characters." })),
    },
    `/threads/${lead.id}`,
  )

  const pane = await screen.findByRole("complementary", { name: "Lead pane" })
  await user.click(within(pane).getByRole("tab", { name: "Notes 2" }))
  await user.click(within(pane).getByRole("button", { name: /^Rules/ }))
  const rules = within(pane).getByRole("region", { name: "Rules" })
  await user.click(within(rules).getByRole("button", { name: "Edit" }))
  await user.click(within(rules).getByRole("button", { name: "Save" }))
  expect((await within(rules).findByRole("alert")).textContent).toContain("20,000 characters")

  await user.click(within(pane).getByRole("button", { name: /^Mandate/ }))
  const mandate = within(pane).getByRole("region", { name: "Mandate" })
  await user.click(within(mandate).getByRole("button", { name: "Edit" }))
  expect(within(mandate).queryByRole("alert")).toBeNull()
})

it("shows when a Note changed under the user's draft, and saves the draft only once they keep it over the change", async () => {
  const notes = Effect.runSync(
    SubscriptionRef.make<ReadonlyArray<Note>>([
      noteOf("Mandate", "The desktop app.", null),
      noteOf("Rules", "Use the glossary's words.", null),
    ]),
  )

  const written: Array<number | null> = []

  const user = mount(
    {
      ...leadHandlers,
      WatchNotes: () => SubscriptionRef.changes(notes),
      WriteNote: ({ name, text, version }) =>
        Effect.gen(function* () {
          written.push(version)
          const current = (yield* SubscriptionRef.get(notes)).find((note) => note.name === name)!

          if (current.version !== version) return yield* new NoteChanged({ name })

          const saved = noteOf(name, text, null, current.version + 1)
          yield* SubscriptionRef.update(notes, (all) =>
            all.map((note) => (note.name === name ? saved : note)),
          )

          return saved
        }),
    },
    `/threads/${lead.id}`,
  )

  const pane = await screen.findByRole("complementary", { name: "Lead pane" })
  await user.click(within(pane).getByRole("tab", { name: "Notes 2" }))
  await user.click(within(pane).getByRole("button", { name: /^Rules/ }))
  const rules = within(pane).getByRole("region", { name: "Rules" })
  await user.click(within(rules).getByRole("button", { name: "Edit" }))
  await user.type(within(rules).getByRole("textbox", { name: "Text of Rules" }), " Keep PRs small.")

  Effect.runSync(
    SubscriptionRef.update(notes, (all) =>
      all.map((note) =>
        note.name === "Rules" ? noteOf("Rules", "Never push to main.", working.id, 2) : note,
      ),
    ),
  )

  const changed = await within(rules).findByRole("note")
  expect(changed.textContent).toContain(
    `Rules changed while you were editing it, by ${working.name}.`,
  )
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
  expect(written).toEqual([1, 2])
})
