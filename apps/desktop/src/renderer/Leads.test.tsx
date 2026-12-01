// @vitest-environment happy-dom
import {
  AnswerQuestion,
  InboxThread,
  type Lead,
  LocalCheckout,
  type NewLead,
  PullRequestOpen,
  PullRequestRef,
  QuestionPart,
  type RequestAnswer,
  Thread,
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

const lead = leadOf({ mark: "compass", mandate: "The desktop app: its Areas and Settings." })

const asking = new Thread({
  ...threadFields,
  id: "asking-1",
  name: "agent/schedule-note",
  startedBy: lead.id,
})

const working = new Thread({
  ...threadFields,
  id: "working-1",
  name: "agent/schedule-list",
  startedBy: lead.id,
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
    lead: { mark: "anchor", mandate: "The backend." },
  })

  const finished = new Thread({
    ...threadFields,
    id: "lead-finished",
    name: "Docs",
    lead: { mark: "compass", mandate: "The docs." },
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

it("keeps a Settled Thread under the Lead that started it, apart from the Settled group", async () => {
  const user = mount(
    { ...leadHandlers, WatchSettledThreads: () => Stream.make([working.id, ordinary.id]) },
    "/threads",
  )

  const leads = await screen.findByRole("region", { name: "Leads" })
  await within(leads).findByRole("link", { name: working.name })

  const settled = await screen.findByRole("region", { name: /Settled/ })
  await user.click(within(settled).getByRole("button", { name: /^Settled/ }))
  await within(settled).findByRole("link", { name: ordinary.name })
  expect(within(settled).queryByRole("link", { name: working.name })).toBeNull()
})

it("starts a Lead from its own dialog once it has a name and a Mandate, sending no message", async () => {
  const created: Array<NewLead> = []
  const threads = Effect.runSync(SubscriptionRef.make<ReadonlyArray<Thread>>([lead]))

  const started = new Thread({
    ...threadFields,
    id: "lead-2",
    name: "Greeter",
    lead: { mark: "anchor", mandate: "The greeting and its tests." },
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

  const overview = await screen.findByRole("complementary", { name: "Overview" })
  expect(within(overview).getByRole("region", { name: "Threads" })).toBeTruthy()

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

it("edits a Lead's Mandate, changes its mark, and retires it", async () => {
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

  const overview = await screen.findByRole("complementary", { name: "Overview" })
  const mandate = within(overview).getByRole("region", { name: "Mandate" })
  await user.click(within(mandate).getByRole("button", { name: "Edit" }))
  const text = within(mandate).getByRole("textbox", { name: "Mandate" })
  await user.clear(text)
  await user.type(text, "Only Settings.")
  await user.click(within(mandate).getByRole("button", { name: "Save" }))
  expect(await within(mandate).findByText("Only Settings.")).toBeTruthy()
  expect(screen.getByRole("heading", { name: /Desktop/ }).textContent).toContain("Only Settings.")

  await user.click(screen.getByRole("button", { name: "Change Desktop's mark" }))
  await user.click(await screen.findByRole("button", { name: "Anchor" }))
  await user.click(screen.getByRole("button", { name: "Change Desktop's mark" }))
  expect((await screen.findByRole("button", { name: "Anchor" })).getAttribute("aria-pressed")).toBe(
    "true",
  )
  await user.keyboard("{Escape}")

  await user.click(within(overview).getByRole("button", { name: "Retire Desktop" }))
  await user.click(await screen.findByRole("button", { name: "Retire Lead" }))

  await waitFor(() => expect(screen.queryByRole("link", { name: "Desktop" })).toBeNull())
  expect(retired).toEqual([lead.id])
  expect(window.location.hash).not.toContain(lead.id)
})

it("names its Lead in a started Thread's title, linking to the Lead", async () => {
  const user = mount(leadHandlers, `/threads/${working.id}`)
  const list = await screen.findByRole("navigation", { name: "Threads list" })

  const [inTitle] = (await screen.findAllByRole("link", { name: "Desktop" })).filter(
    (link) => !list.contains(link),
  )

  await user.click(inTitle!)

  await waitFor(() => expect(window.location.hash).toBe(`#/threads/${lead.id}`))
  expect(await screen.findByRole("complementary", { name: "Overview" })).toBeTruthy()
})
