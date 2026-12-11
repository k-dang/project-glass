// @vitest-environment happy-dom
import {
  AllowRequest,
  AskUserAnswered,
  AskUserResult,
  CheckInApproved,
  CheckInResult,
  emptyTranscript,
  FollowedRepository,
  type InboxItems,
  InboxThread,
  Issue,
  IssueNeedsYou,
  IssueStanding,
  LineNote,
  PermissionRequestPart,
  PullRequestRef,
  Report,
  Revision,
  TextPart,
  Thread,
  TranscriptSnapshot,
  type Turn,
  TurnDone,
  WaitingRequests,
} from "@glass/contracts"
import { cleanup, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { Cause, DateTime, Deferred, Effect, Exit, Predicate, Stream, SubscriptionRef } from "effect"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, expect, it, vi } from "vite-plus/test"
import {
  seedClone,
  askToConnect,
  askUser,
  checkIn,
  signIn,
} from "../../../server/test/desktopTests"
import { turnEvents, thread, threadFields } from "../../test/thread"
import { mount } from "../../test/threadApp"
import {
  combined,
  FakeGitHub,
  GlassHome,
  type Handlers,
  hold,
  next,
  run,
  seedAgentReview,
  seedIssues,
  seedPullRequestJob,
  seedReport,
  seedThreadHead,
  seedThreads,
  seedTranscript,
  type TestBackend,
  VIEWER,
  type HeldCall,
} from "../../test/testBackend"
import { base } from "../../test/pullRequests"
import { shownAlert } from "../../test/alerts"

afterEach(() => {
  vi.unstubAllGlobals()
})

const ago = (parts: Partial<DateTime.DateTime.PartsForMath>) =>
  DateTime.subtract(DateTime.nowUnsafe(), parts)

const iso = (at: DateTime.Utc) => DateTime.formatIso(at)

const articleOf = (name: string) => {
  const article = screen.getByRole("heading", { name }).closest("article")

  if (article === null) throw new Error(`No article for ${name}`)

  return article
}

const laterThread = new Thread({ ...threadFields, id: "agent-2", name: "agent/quiet-lynx" })

const bashRequest = PermissionRequestPart.make({
  requestId: "bash-1",
  toolName: "Bash",
  inputSummary: "pnpm test",
  input: '{ "command": "pnpm test" }',
  status: "waiting",
  reason: null,
})

const laterRequest = PermissionRequestPart.make({ ...bashRequest, requestId: "bash-2" })

const seeded = (threads: ReadonlyArray<Thread>) =>
  seedThreads(threads.filter(({ id }) => id !== thread.id))

const waitingOn = (
  asker: Thread,
  request: typeof PermissionRequestPart.Type,
  since: DateTime.Utc,
) =>
  InboxThread.make({
    thread: asker,
    reasons: [WaitingRequests.make({ requests: [request] })],
    since,
  })

const runningTurn = (request: typeof PermissionRequestPart.Type): Turn => ({
  id: "turn-1",
  message: "Run the tests",
  images: [],
  context: null,
  feedback: [],
  sentAt: ago({ days: 2 }),
  parts: [request],
  ended: null,
})

const finishedTurn = (
  finisher: Thread,
  endedAt: DateTime.Utc,
  replies: ReadonlyArray<string> = ["Fixed and tested."],
): TestBackend => ({
  seed: Effect.andThen(
    seeded([finisher]),
    seedTranscript(
      finisher.id,
      replies.flatMap((reply, index) =>
        turnEvents({
          id: `${finisher.id}-turn-${index}`,
          message: `Message ${index}`,
          context: null,
          sentAt: ago({ days: 2 }),
          parts: [TextPart.make({ text: reply })],
          ended: {
            at: index === replies.length - 1 ? endedAt : ago({ minutes: 9 }),
            ending: TurnDone.make({}),
          },
        }),
      ),
    ),
  ),
})

const glassRef = (number: number) =>
  new PullRequestRef({ owner: "octo-org", repo: "glass", number })

interface QueuedReview {
  readonly number: number
  readonly title: string
  readonly isDraft: boolean
  readonly updatedAt: DateTime.Utc
  readonly writtenAt: DateTime.Utc
}

const retryReview: QueuedReview = {
  number: 42,
  title: "Retry flaky upload",
  isDraft: false,
  updatedAt: ago({ hours: 5 }),
  writtenAt: ago({ hours: 3 }),
}

const draftReview: QueuedReview = {
  number: 8,
  title: "Sketch the empty state",
  isDraft: true,
  updatedAt: ago({ hours: 1 }),
  writtenAt: ago({ minutes: 12 }),
}

const ensureReview: QueuedReview = {
  number: 9,
  title: "Ensure retries back off",
  isDraft: false,
  updatedAt: ago({ hours: 2 }),
  writtenAt: ago({ hours: 2 }),
}

const finishedReviews = (...reviews: ReadonlyArray<QueuedReview>): TestBackend => ({
  seed: Effect.forEach(
    reviews,
    ({ number, title, isDraft, updatedAt, writtenAt }) =>
      Effect.andThen(
        Effect.map(FakeGitHub, (github) =>
          github.seedPullRequest({
            owner: "octo-org",
            repo: "glass",
            number,
            title,
            author: "hubot",
            isDraft,
            updatedAt: iso(updatedAt),
            base: base("b0"),
            head: base(`h${number}`),
          }),
        ),
        Effect.andThen(
          seedAgentReview(glassRef(number), {
            revision: new Revision({ base: "b0", head: `h${number}` }),
            writtenAt,
            markdown:
              "**The retry loses the upload's checksum.** It retries the whole upload on a 503.",
            hotspots: [],
            lowAttention: [],
            threadId: "review-agent",
          }),
          seedPullRequestJob("agent-review", glassRef(number), { status: "finished" }),
        ),
      ),
    { discard: true },
  ),
  setup: (client) =>
    client.AddToQueue({ references: reviews.map(({ number }) => glassRef(number)) }),
})

const following: TestBackend = {
  setup: (client) =>
    Effect.andThen(client.FollowRepository({ input: "octo-org/glass" }), client.ListPullRequests()),
}

const readyToMerge = ({ number, title, head }: { number: number; title: string; head: string }) =>
  Effect.map(FakeGitHub, (github) =>
    github
      .seedPullRequest({
        owner: "octo-org",
        repo: "glass",
        number,
        title,
        author: VIEWER.login,
        headBranch: `agent/${number}`,
        checks: "SUCCESS",
        mergeable: "MERGEABLE",
        mergeStateStatus: "CLEAN",
        updatedAt: iso(ago({ hours: 1 })),
        base: base("b0"),
        head: base(head),
      })
      .addReview({ author: "mona", state: "APPROVED" }),
  )

const trimTheLog: TestBackend = combined(following, {
  seed: readyToMerge({ number: 52, title: "Trim the log", head: "h52" }),
})

const desktopLead = new Thread({
  ...threadFields,
  id: "lead-1",
  name: "Desktop",
  lead: { mark: "compass" },
})

const serverLead = new Thread({
  ...threadFields,
  id: "lead-2",
  name: "Server",
  lead: { mark: "anchor" },
})

const editingThread = new Thread({
  ...threadFields,
  id: "editing-1",
  name: "agent/schedule-note",
  startedBy: desktopLead.id,
  issue: 2,
})

const filed = (
  lead: Thread,
  number: number,
  title: string,
  standing: IssueStanding,
  changedAt: DateTime.Utc,
) =>
  new Issue({
    leadId: lead.id,
    number,
    title,
    description: `${title}, as the user asked.`,
    standing,
    changedAt,
  })

const editingIssue = filed(
  desktopLead,
  2,
  "Edit a Schedule's note",
  IssueNeedsYou.make({ what: "Ready for review" }),
  ago({ hours: 3 }),
)

const restartIssue = filed(
  serverLead,
  1,
  "Keep Schedules across a restart",
  IssueNeedsYou.make({ what: "merge #8357" }),
  ago({ hours: 1 }),
)

const leading = (
  issues: ReadonlyArray<Issue>,
  workers: ReadonlyArray<Thread> = [],
): TestBackend => ({
  seed: Effect.andThen(seedThreads([desktopLead, serverLead, ...workers]), seedIssues(issues)),
})

const askedRevision = new Revision({ base: "b0", head: "a1b2c3d4e5" })

const askingToMerge = (head: string, workers: ReadonlyArray<Thread> = []): TestBackend =>
  combined(
    leading(
      [
        filed(
          serverLead,
          restartIssue.number,
          restartIssue.title,
          IssueNeedsYou.make({
            what: "merge #8357",
            merge: { pullRequest: glassRef(8357), revision: askedRevision },
          }),
          restartIssue.changedAt,
        ),
      ],
      workers,
    ),
    following,
    { seed: readyToMerge({ number: 8357, title: "Keep Schedules across a restart", head }) },
  )

const reported = (
  reporter: Thread,
  head: { readonly commit: string; readonly changed: boolean },
  report: Report | null,
): TestBackend => ({
  seed: Effect.andThen(
    seedThreadHead(reporter.id, head),
    report === null ? Effect.void : seedReport(reporter.id, report),
  ),
})

const greetingReport = (unchecked: Report["unchecked"]) =>
  new Report({
    changed: "The greeting names the user.",
    checked: [{ claim: "It greets Ada by name.", how: "Ran the greeter." }],
    unchecked,
    commit: "a1b2c3d4e5",
    writtenAt: ago({ minutes: 3 }),
  })

const asksToConnect: TestBackend = {
  setup: (client) => askToConnect(client),
}

const changedFolder = (name: string) =>
  Effect.map(GlassHome, ({ directory }) => {
    const { checkout } = seedClone(join(directory, "check-ins", name), "octo-org", "retry")
    writeFileSync(join(checkout, "greet.ts"), "const B = 1\n")

    return checkout
  })

it("keeps a loading Inbox from reading as empty", async () => {
  const { user } = mount({ handlers: { WatchInbox: () => Stream.never } }, "/")

  await screen.findByRole("main", { name: "Dashboard" })
  expect(screen.queryByRole("link", { name: "Inbox", description: /waiting/ })).toBeNull()

  await user.click(screen.getByRole("link", { name: "Inbox" }))

  expect(await screen.findByText("Loading…")).toBeTruthy()
  expect(screen.queryByText("Nothing needs you right now.")).toBeNull()
  expect(screen.getByRole("heading", { name: "Inbox" }).textContent).not.toContain("0")
})

it("shows a failed Inbox as a failure, not as empty", async () => {
  const { user } = mount(
    { handlers: { WatchInbox: () => Stream.failCause(Cause.die("Inbox dropped")) } },
    "/",
  )

  await screen.findByRole("main", { name: "Dashboard" })

  await user.click(screen.getByRole("link", { name: "Inbox" }))

  expect(await screen.findByRole("alert", shownAlert)).toBeTruthy()
  expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy()
  expect(screen.queryByText("Nothing needs you right now.")).toBeNull()
  expect(screen.queryByRole("heading", { name: "Inbox 0" })).toBeNull()
})

it("works a finished Thread from the Inbox: reads its latest reply, replies, or marks it done", async () => {
  const sent: Array<string> = []

  const { user } = mount(
    combined(
      finishedTurn(thread, ago({ minutes: 2 }), ["It's in greet.ts.", "Fixed and tested."]),
      finishedTurn(laterThread, ago({ minutes: 1 })),
      { handlers: { SendMessage: ({ message }) => Effect.sync(() => void sent.push(message)) } },
    ),
    "/inbox",
  )

  await screen.findByRole("heading", { name: thread.name })
  const detail = articleOf(thread.name)
  expect(await within(detail).findByText("Fixed and tested.")).toBeTruthy()
  expect(within(detail).queryByText("It's in greet.ts.")).toBeNull()

  await user.click(within(detail).getByRole("button", { name: "Show earlier Turns" }))
  expect(within(detail).getByText("It's in greet.ts.")).toBeTruthy()

  await user.type(within(detail).getByRole("textbox", { name: "Reply" }), "Open a PR{Enter}")
  await waitFor(() => expect(sent).toEqual(["Open a PR"]))

  await user.click(within(detail).getByRole("button", { name: "Done" }))
  expect(await screen.findByRole("heading", { name: laterThread.name })).toBeTruthy()
  expect(screen.queryByRole("option", { name: /agent\/swift-otter/ })).toBeNull()

  await user.keyboard("e")
  expect(await screen.findAllByText("Nothing needs you right now.")).not.toHaveLength(0)
})

it("answers a permission in the detail pane or with a, selecting the next item when that one leaves", async () => {
  const answers: Array<Parameters<Handlers["AnswerRequest"]>[0]> = []

  const inbox = Effect.runSync(
    SubscriptionRef.make<InboxItems>([
      waitingOn(thread, bashRequest, ago({ days: 2 })),
      waitingOn(laterThread, laterRequest, ago({ hours: 1 })),
    ]),
  )

  const turns = new Map([
    [thread.id, [runningTurn(bashRequest)]],
    [laterThread.id, [runningTurn(laterRequest)]],
  ])

  const { user } = mount(
    {
      seed: seeded([laterThread]),
      handlers: {
        WatchInbox: () => SubscriptionRef.changes(inbox),
        WatchTranscript: ({ threadId }) =>
          Stream.make(
            TranscriptSnapshot.make({
              ...emptyTranscript,
              turns: turns.get(threadId) ?? [],
            }),
          ),
        AnswerRequest: (payload) =>
          Effect.sync(() => void answers.push(payload)).pipe(
            Effect.andThen(
              SubscriptionRef.update(inbox, (items) =>
                items.filter(
                  (item) =>
                    !(Predicate.isTagged(item, "Thread") && item.thread.id === payload.threadId),
                ),
              ),
            ),
          ),
      },
    },
    "/inbox",
  )

  await screen.findByRole("heading", { name: thread.name })
  await user.click(await within(articleOf(thread.name)).findByRole("button", { name: "Allow" }))

  const laterRow = await screen.findByRole("option", { name: /agent\/quiet-lynx/ })
  expect(await screen.findByRole("heading", { name: "agent/quiet-lynx" })).toBeTruthy()
  expect(screen.queryByRole("option", { name: /agent\/swift-otter/ })).toBeNull()
  expect(laterRow.getAttribute("aria-selected")).toBe("true")

  await user.keyboard("a")
  await waitFor(() =>
    expect(answers).toEqual([
      { threadId: thread.id, requestId: "bash-1", answer: AllowRequest.make({}) },
      { threadId: laterThread.id, requestId: "bash-2", answer: AllowRequest.make({}) },
    ]),
  )
})

it("approves an Outside agent request in Stopped on you", async () => {
  const { user, call } = mount({}, "/inbox")
  const asked = await call((client) => askToConnect(client))

  const stopped = await screen.findByRole("region", { name: "Stopped on you" })
  expect(within(stopped).getByRole("option", { name: /Claude Code wants to connect/ })).toBeTruthy()
  expect(within(stopped).getByText("Sends the approval to 127.0.0.1:53682")).toBeTruthy()

  await user.click(
    within(articleOf("Claude Code wants to connect")).getByRole("button", { name: "Approve" }),
  )

  expect(await screen.findAllByText("Nothing needs you right now.")).not.toHaveLength(0)
  expect((await run(asked.decision)).status).toBe(302)
})

it("opens a Check-in's changes on their own page and approves them, with the notes left on them", async () => {
  const answered = Deferred.makeUnsafe<CheckInResult>()

  const { user } = mount(
    {
      setup: (client) =>
        Effect.gen(function* () {
          const asked = yield* checkIn(
            client,
            yield* signIn(client),
            yield* changedFolder("retry"),
            "Retry three times\nThe backoff is in greet.ts.",
          )

          yield* Deferred.completeWith(answered, asked.answered)
          const changes = yield* client.GetCheckInChanges({ checkInId: asked.id })

          yield* client.SaveCheckInNote({
            checkInId: asked.id,
            note: new LineNote({
              id: "note-1",
              path: "greet.ts",
              side: "new",
              start: 1,
              end: 1,
              code: "const B = 1",
              changesId: changes.id,
              text: "Rename B",
            }),
          })
        }),
    },
    "/inbox",
  )

  const stopped = await screen.findByRole("region", { name: "Stopped on you" })
  expect(within(stopped).getByRole("option", { name: /Retry three times/ })).toBeTruthy()

  const pane = within(articleOf("Retry three times"))
  expect(pane.getByText("The backoff is in greet.ts.")).toBeTruthy()
  await user.click(pane.getByRole("link", { name: "Read the changes" }))

  const page = within(await screen.findByRole("main", { name: "Check-in" }))
  expect(await page.findByText(/since main/)).toBeTruthy()
  expect(await page.findByText(/1 Feedback note goes back with your answer/)).toBeTruthy()

  await user.type(page.getByRole("textbox", { name: "Message to the agent" }), "Ship it")
  await user.click(page.getByRole("button", { name: "Approve" }))

  expect(await screen.findByRole("main", { name: "Inbox" })).toBeTruthy()
  expect(await run(Deferred.await(answered))).toEqual(
    CheckInApproved.make({
      message: "Ship it",
      notes: [
        {
          path: "greet.ts",
          side: "new",
          start: 1,
          end: 1,
          code: "const B = 1",
          text: "Rename B",
          outdated: false,
        },
      ],
    }),
  )
})

it("brings Glass to the front on a new Check-in's page, but leaves waiting ones in the Inbox", async () => {
  const bringToFront = vi.fn<() => Promise<void>>(() => Promise.resolve())
  vi.stubGlobal("glass", { bringToFront })
  const later = Deferred.makeUnsafe<void>()

  mount(
    {
      setup: (client) =>
        Effect.gen(function* () {
          const signedIn = yield* signIn(client)
          yield* checkIn(client, signedIn, yield* changedFolder("retry"), "Retry three times")
          const backoff = yield* changedFolder("backoff")

          yield* Deferred.await(later).pipe(
            Effect.andThen(checkIn(client, signedIn, backoff, "Back off longer")),
            Effect.forkDetach,
          )
        }),
    },
    "/inbox",
  )

  const stopped = await screen.findByRole("region", { name: "Stopped on you" })
  expect(within(stopped).getByRole("option", { name: /Retry three times/ })).toBeTruthy()
  expect(bringToFront).not.toHaveBeenCalled()

  Deferred.doneUnsafe(later, Exit.void)

  const page = within(await screen.findByRole("main", { name: "Check-in" }))
  expect(await page.findByText("Back off longer")).toBeTruthy()
  expect(bringToFront).toHaveBeenCalledTimes(1)
})

it("starts the next outside question with an empty answer", async () => {
  const shipping = Deferred.makeUnsafe<AskUserResult>()
  const merging = Deferred.makeUnsafe<AskUserResult>()

  const { user } = mount(
    {
      setup: (client) =>
        Effect.gen(function* () {
          const signedIn = yield* signIn(client)

          yield* Deferred.completeWith(
            shipping,
            yield* askUser(client, signedIn, "Ship the retry change?"),
          )
          yield* Deferred.completeWith(
            merging,
            yield* askUser(client, signedIn, "Merge it today?", ["Merge today", "Wait for CI"]),
          )
        }),
    },
    "/inbox",
  )

  await screen.findByRole("heading", { name: "Ship the retry change?" })
  await user.type(
    within(articleOf("Ship the retry change?")).getByRole("textbox", { name: "Your answer" }),
    "release/2026-11",
  )
  await user.click(
    within(articleOf("Ship the retry change?")).getByRole("button", { name: "Send" }),
  )

  await screen.findByRole("heading", { name: "Merge it today?" })
  const pane = within(articleOf("Merge it today?"))
  expect(pane.getByRole("textbox", { name: "Or type an answer" })).toHaveProperty("value", "")
  await user.click(pane.getByRole("radio", { name: "Wait for CI" }))
  await user.click(pane.getByRole("button", { name: "Send" }))

  expect(await run(Effect.all([Deferred.await(shipping), Deferred.await(merging)]))).toEqual([
    AskUserAnswered.make({ answer: "release/2026-11", by: "text" }),
    AskUserAnswered.make({ answer: "Wait for CI", by: "choice" }),
  ])
})

it("goes Back from an opened item to the Inbox with that item still selected", async () => {
  const { user } = mount(
    combined(finishedTurn(thread, ago({ minutes: 2 })), finishedReviews(retryReview)),
    "/inbox",
  )

  await user.click(await screen.findByRole("option", { name: /Retry flaky upload/ }))
  await user.click(screen.getByRole("link", { name: "Open pull request" }))
  await waitFor(() => expect(window.location.hash).toBe("#/reviews/octo-org/glass/42"))

  await user.click(screen.getByRole("button", { name: "Back" }))

  await waitFor(() => expect(window.location.hash).toBe("#/inbox"))
  const row = await screen.findByRole("option", { name: /Retry flaky upload/ })
  expect(row.getAttribute("aria-selected")).toBe("true")

  await user.click(screen.getByRole("button", { name: "Forward" }))
  await waitFor(() => expect(window.location.hash).toBe("#/reviews/octo-org/glass/42"))
})

it("marks a finished Agent review done with Done or e, and e never jumps to a title starting with E", async () => {
  const { user } = mount(
    combined(asksToConnect, finishedReviews(retryReview, draftReview, ensureReview)),
    "/inbox",
  )

  const waiting = await screen.findByRole("option", { name: /Claude Code wants to connect/ })
  await user.click(waiting)
  await user.keyboard("e")
  expect(waiting.getAttribute("aria-selected")).toBe("true")

  await user.click(await screen.findByRole("option", { name: /Sketch the empty state/ }))
  await user.click(
    within(articleOf("Sketch the empty state")).getByRole("button", { name: "Done" }),
  )
  await waitFor(() =>
    expect(screen.queryByRole("option", { name: /Sketch the empty state/ })).toBeNull(),
  )

  await user.click(screen.getByRole("option", { name: /Retry flaky upload/ }))
  await user.keyboard("e")

  const reviews = screen.getByRole("listbox", { name: "Agent reviews to read" })
  await waitFor(() =>
    expect(
      within(reviews)
        .getAllByRole("option")
        .map(({ textContent }) => textContent),
    ).toEqual([expect.stringContaining("Ensure retries back off")]),
  )
  expect(screen.getByRole("option", { name: /Claude Code wants to connect/ })).toBeTruthy()
})

it("counts what waits in the Inbox on its link from another area, and dots Threads while a Thread waits", async () => {
  const endedAt = ago({ minutes: 2 })

  const { call } = mount(
    combined(finishedTurn(thread, endedAt), finishedReviews(retryReview)),
    "/to-dos",
  )

  await screen.findByRole("link", { name: "Inbox", description: "2 waiting" })
  expect(screen.queryByRole("link", { name: "Dashboard", description: /waiting/ })).toBeNull()
  expect(
    await screen.findByRole("link", { name: "Threads", description: "In your Inbox" }),
  ).toBeTruthy()

  await call((client) => client.MarkTurnSeen({ threadId: thread.id, endedAt }))

  expect(await screen.findByRole("link", { name: "Inbox", description: "1 waiting" })).toBeTruthy()
  await waitFor(() => expect(screen.getByRole("link", { name: "Threads" }).textContent).toBe(""))

  await call((client) =>
    client.MarkAgentReviewDone({
      pullRequest: glassRef(retryReview.number),
      writtenAt: retryReview.writtenAt,
    }),
  )

  await waitFor(() =>
    expect(screen.queryByRole("link", { name: "Inbox", description: /waiting/ })).toBeNull(),
  )
  expect(screen.getByRole("link", { name: "Inbox" }).textContent).toBe("")
})

type Loading = HeldCall<"LoadPullRequest">

it("opens the Agent review when the pull request is still loading", async () => {
  const opened: Array<Loading> = []

  const { user } = mount(
    combined(finishedReviews(retryReview), { handlers: { LoadPullRequest: hold(opened) } }),
    "/inbox",
  )

  await user.click(await screen.findByRole("link", { name: "Read Agent review" }))
  expect(await screen.findByRole("status", { name: "Loading pull request" })).toBeTruthy()
  expect(screen.queryByRole("complementary", { name: "Agent review" })).toBeNull()
  expect(screen.queryByRole("tab", { name: "Changes" })).toBeNull()

  ;(await next(opened)).proceed()

  expect(await screen.findByRole("complementary", { name: "Agent review" })).toBeTruthy()
  expect(screen.getByRole("tab", { name: "Overview" }).getAttribute("aria-selected")).toBe("true")
})

it("moves through a group with the arrow keys, Home and End, opening each item", async () => {
  const { user } = mount(finishedReviews(retryReview, draftReview), "/inbox")

  const reviews = within(await screen.findByRole("listbox", { name: "Agent reviews to read" }))
  const first = await reviews.findByRole("option", { name: /Retry flaky upload/ })
  const last = await reviews.findByRole("option", { name: /Sketch the empty state/ })
  await user.click(first)

  await user.keyboard("{ArrowDown}")
  expect(last.getAttribute("aria-selected")).toBe("true")
  expect(document.activeElement).toBe(last)
  expect(screen.getByRole("heading", { name: "Sketch the empty state" })).toBeTruthy()

  await user.keyboard("{Home}")
  expect(first.getAttribute("aria-selected")).toBe("true")

  await user.keyboard("{End}")
  expect(last.getAttribute("aria-selected")).toBe("true")
})

it("groups the Inbox: what stopped on you, your Leads' Issues, Agent reviews to read, and your pull requests", async () => {
  mount(
    combined(
      asksToConnect,
      leading([editingIssue, restartIssue], [editingThread]),
      trimTheLog,
      finishedReviews(retryReview, draftReview),
    ),
    "/inbox",
  )

  const leads = await screen.findByRole("region", { name: "Your Leads need you" })
  await screen.findByRole("region", { name: "Your pull requests" })
  await screen.findByRole("option", { name: /Sketch the empty state/ })
  expect(screen.getAllByRole("listbox").map((group) => group.getAttribute("aria-label"))).toEqual([
    "Stopped on you",
    "Your Leads need you",
    "Agent reviews to read",
    "Your pull requests",
  ])
  expect(screen.getByRole("heading", { name: "Claude Code wants to connect" })).toBeTruthy()

  const reviews = screen.getByRole("region", { name: "Agent reviews to read" })
  expect(within(reviews).getByRole("option", { name: /Retry flaky upload/ })).toBeTruthy()
  expect(within(reviews).getByText(/Draft/)).toBeTruthy()
  expect(within(reviews).getByRole("option", { name: /Sketch the empty state/ })).toBeTruthy()

  const editing = within(leads).getByRole("option", { name: /Edit a Schedule's note/ })
  expect(within(editing).getByText("Ready for review")).toBeTruthy()
  expect(within(editing).getByText("Desktop · Issue 2")).toBeTruthy()
  const restart = within(leads).getByRole("option", { name: /Keep Schedules across a restart/ })
  expect(within(restart).getByText("merge #8357")).toBeTruthy()
  expect(within(restart).getByText("Server · Issue 1")).toBeTruthy()
})

it("opens an Issue's Lead at that Issue, even after its Lead pane was closed", async () => {
  const { user } = mount(leading([editingIssue], [editingThread]), `/threads/${desktopLead.id}`)

  await user.click(await screen.findByRole("button", { name: "Close the Lead pane" }))
  await user.click(screen.getByRole("link", { name: "Inbox" }))

  const leads = await screen.findByRole("region", { name: "Your Leads need you" })
  await user.click(within(leads).getByRole("option", { name: /Edit a Schedule's note/ }))

  const detail = articleOf("Edit a Schedule's note")
  expect(within(detail).getByText(editingIssue.description)).toBeTruthy()
  expect(
    await within(detail).findByRole("link", { name: `${editingThread.name}, Finished` }),
  ).toBeTruthy()

  await user.click(within(detail).getByRole("button", { name: "Open Desktop at this Issue" }))

  await waitFor(() => expect(window.location.hash).toBe(`#/threads/${desktopLead.id}`))
  const pane = await screen.findByRole("complementary", { name: "Lead pane" })
  expect(
    await within(pane).findByRole("article", {
      name: "Issue 2: Edit a Schedule's note",
      current: true,
    }),
  ).toBeTruthy()
})

it("merges the PR a Lead asks to merge from its Issue's row, at the Revision the Lead read", async () => {
  const { user } = mount(askingToMerge(askedRevision.head), "/inbox")

  await user.click(await screen.findByRole("option", { name: /Keep Schedules across a restart/ }))
  const detail = within(articleOf("Keep Schedules across a restart"))
  const asked = within(await detail.findByRole("region", { name: "Pull request to merge" }))
  expect(asked.getByText("octo-org/glass#8357 at a1b2c3d")).toBeTruthy()
  expect(asked.getByText("Checks passing")).toBeTruthy()

  await user.click(await detail.findByRole("button", { name: "Merge" }))

  expect(await screen.findByText("Merged #8357")).toBeTruthy()
})

it("says when the PR changed since its Lead asked, and links to the PR in place of Merge", async () => {
  const { user } = mount(askingToMerge("f00ba12345"), "/inbox")

  const row = await screen.findByRole("option", { name: /Keep Schedules across a restart/ })
  expect(await within(row).findByText("PR changed since Server asked")).toBeTruthy()

  await user.click(row)
  const detail = within(articleOf("Keep Schedules across a restart"))

  expect(detail.getByText(/The PR changed since Server asked/)).toBeTruthy()
  expect(detail.getByRole("link", { name: "Open pull request" }).getAttribute("href")).toContain(
    "/reviews/octo-org/glass/8357",
  )
  expect(detail.queryByRole("button", { name: "Merge" })).toBeNull()
})

it("merges a ready PR from its row", async () => {
  const { user } = mount(trimTheLog, "/inbox")

  await user.click(await screen.findByRole("option", { name: /Trim the log/ }))
  await user.click(await within(articleOf("Trim the log")).findByRole("button", { name: "Merge" }))

  expect(await screen.findByText("Merged #52")).toBeTruthy()
})

const reportOf = async (head: string, report: Report | null) => {
  mount(
    combined(
      finishedTurn(thread, ago({ minutes: 2 })),
      reported(thread, { commit: head, changed: true }, report),
    ),
    "/inbox",
  )
  await screen.findByRole("heading", { name: thread.name })

  return within(await within(articleOf(thread.name)).findByRole("region", { name: "Report" }))
}

it("leads a finished Thread's Report with what it did not check, and marks it outdated once the branch moved on", async () => {
  const report = await reportOf(
    "f00ba12345",
    greetingReport([{ claim: "Names with accents.", why: "No test data has one." }]),
  )

  expect(report.getByRole("heading").textContent).toBe("1 thing not checked")
  expect(report.getByText("Outdated: written before the branch's latest commits.")).toBeTruthy()
  expect(report.getByRole("list", { name: "Not checked" }).textContent).toBe(
    "Names with accents.No test data has one.",
  )
  expect(report.getByText(/^Report at/).textContent).toBe("Report at a1b2c3d · 3m")
})

it("folds away what changed and what the agent checked until you open it", async () => {
  const report = await reportOf("a1b2c3d4e5", greetingReport([]))

  expect(report.getByRole("heading").textContent).toBe("The agent checked everything")
  expect(report.queryByRole("list", { name: "Not checked" })).toBeNull()
  expect(report.queryByText(/Outdated/)).toBeNull()
  expect(report.queryByText("The greeting names the user.")).toBeNull()

  await userEvent.click(
    report.getByRole("button", { name: "What changed, and what the agent checked (1)" }),
  )

  expect(report.getByText("The greeting names the user.")).toBeTruthy()
  expect(report.getByRole("list", { name: "Checked" }).textContent).toBe(
    "It greets Ada by name.Ran the greeter.",
  )
})

it("says when a Thread with changes finished without a Report, and shows none for a Thread without changes", async () => {
  const report = await reportOf("a1b2c3d4e5", null)

  expect(report.getByRole("heading").textContent).toBe("No Report")
  expect(report.getByText("The agent changed files without writing one.")).toBeTruthy()

  cleanup()
  mount(
    combined(
      finishedTurn(thread, ago({ minutes: 2 })),
      reported(thread, { commit: "a1b2c3d4e5", changed: false }, null),
    ),
    "/inbox",
  )
  await screen.findByRole("heading", { name: thread.name })
  expect(within(articleOf(thread.name)).queryByRole("region", { name: "Report" })).toBeNull()
})

it("shows the Report of the Thread whose PR a Lead asks to merge in the same card as the PR", async () => {
  const worker = new Thread({
    ...threadFields,
    id: "restart-1",
    name: "agent/keep-schedules",
    repository: new FollowedRepository({ owner: "octo-org", repo: "glass" }),
    branch: "agent/8357",
    startedBy: serverLead.id,
    issue: 1,
  })

  const { user } = mount(
    combined(
      askingToMerge(askedRevision.head, [worker]),
      reported(worker, { commit: askedRevision.head, changed: true }, null),
    ),
    "/inbox",
  )

  await user.click(await screen.findByRole("option", { name: /Keep Schedules across a restart/ }))
  const detail = within(articleOf("Keep Schedules across a restart"))

  const asked = within(await detail.findByRole("region", { name: "Pull request to merge" }))
  expect(
    within(await asked.findByRole("region", { name: "Report" })).getByRole("heading").textContent,
  ).toBe("No Report")
  expect(await detail.findByRole("button", { name: "Merge" })).toBeTruthy()
})
