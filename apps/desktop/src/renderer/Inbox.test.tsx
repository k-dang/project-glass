// @vitest-environment happy-dom
import {
  AgentModels,
  Thread,
  InboxThread,
  NoReport,
  Report,
  ReportWritten,
  type ThreadReport,
  AgentReviewFinished,
  AllowRequest,
  AwaitingReply,
  ChangesRequested,
  Check,
  CheckIn,
  type CheckInAnswer,
  CheckInApprove,
  CheckInChanges,
  ChecksFailing,
  LineNote,
  Merge,
  emptyTranscript,
  GitHubConnection,
  InboxIssue,
  type InboxItems,
  type InboxMergeAsk,
  Issue,
  type IssueLead,
  IssueInProgress,
  IssueNeedsYou,
  type IssueReason,
  IssueStalled,
  OutsideAgentRequest,
  type OutsideAgentDecision,
  OutsideChoice,
  OutsideQuestion,
  OutsideText,
  PermissionRequestPart,
  PullRequest,
  InboxPullRequest,
  PullRequestRef,
  PullRequestStatus,
  PullRequestSummary,
  PullRequestWorkspace,
  type OutsideQuestionAnswer,
  ReadyToMerge,
  type RequestAnswer,
  Revision,
  TextPart,
  type Transcript,
  TranscriptSnapshot,
  type Turn,
  TurnDone,
  TurnFailed,
  TurnFinished,
  WaitingRequests,
} from "@glass/contracts"
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { Cause, DateTime, Effect, Stream, SubscriptionRef } from "effect"
import { afterEach, expect, it, vi } from "vite-plus/test"
import { App } from "./App"
import { reviewOf } from "../../test/agentReview"
import { thread, threadFields } from "../../test/thread"
import { changedFile, pullRequestFields, revision, viewer } from "../../test/workspace"
import { backendLayerAtom } from "./backend"
import { type Handlers, type Held, hold, next, testLayer } from "../../test/testBackend"
import { RegistryProvider } from "../../test/registry"

const ago = (parts: Partial<DateTime.DateTime.PartsForMath>) =>
  DateTime.subtract(DateTime.nowUnsafe(), parts)

const bashRequest = PermissionRequestPart.make({
  requestId: "bash-1",
  toolName: "Bash",
  inputSummary: "pnpm test",
  input: '{ "command": "pnpm test" }',
  status: "waiting",
  reason: null,
})

const waitingThread = InboxThread.make({
  thread,
  reasons: [WaitingRequests.make({ requests: [bashRequest] })],
  since: ago({ days: 2 }),
})

const laterRequest = PermissionRequestPart.make({ ...bashRequest, requestId: "bash-2" })

const laterThread = InboxThread.make({
  thread: new Thread({
    ...threadFields,
    id: "agent-2",
    name: "agent/quiet-lynx",
  }),
  reasons: [WaitingRequests.make({ requests: [laterRequest] })],
  since: ago({ hours: 1 }),
})

const turnOf = (id: string, message: string, parts: Turn["parts"], ended: Turn["ended"]): Turn => ({
  id,
  message,
  images: [],
  context: null,
  feedback: [],
  sentAt: ago({ days: 2 }),
  parts,
  ended,
})

const runningTranscript = (request: typeof PermissionRequestPart.Type): Transcript => ({
  ...emptyTranscript,
  turns: [turnOf("turn-1", "Run the tests", [request], null)],
})

const transcripts = new Map([
  [thread.id, runningTranscript(bashRequest)],
  ["agent-2", runningTranscript(laterRequest)],
])

const ref = new PullRequestRef({ owner: "octo-org", repo: "glass", number: 42 })

const summary = (
  pullRequest: PullRequestRef,
  title: string,
  isDraft: boolean,
  updatedAt: DateTime.Utc,
) =>
  new PullRequestSummary({
    ref: pullRequest,
    url: `https://github.com/${pullRequest.owner}/${pullRequest.repo}/pull/${pullRequest.number}`,
    title,
    author: "hubot",
    isDraft,
    checks: "passing",
    updatedAt,
  })

const finished = (pullRequest: PullRequestSummary, writtenAt: DateTime.Utc) =>
  InboxPullRequest.make({
    pullRequest,
    reasons: [
      AgentReviewFinished.make({
        writtenAt,
        opening: "**The retry loses the upload's checksum.** It retries the whole upload on a 503.",
      }),
    ],
    triedBy: [],
    merge: null,
    since: writtenAt,
  })

const finishedReview = finished(
  summary(ref, "Retry flaky upload", false, ago({ hours: 5 })),
  ago({ hours: 3 }),
)

const draftRef = new PullRequestRef({ owner: "octo-org", repo: "glass", number: 8 })

const finishedDraft = finished(
  summary(draftRef, "Sketch the empty state", true, ago({ hours: 1 })),
  ago({ minutes: 12 }),
)

const inboxRef = (items: InboxItems) => Effect.runSync(SubscriptionRef.make(items))

const setInbox = (inbox: SubscriptionRef.SubscriptionRef<InboxItems>, items: InboxItems) =>
  Effect.runPromise(SubscriptionRef.set(inbox, items))

const mount = (
  inbox: SubscriptionRef.SubscriptionRef<InboxItems>,
  handlers: Partial<Handlers> = {},
  path = "/inbox",
) => {
  window.history.replaceState(null, "", `#${path}`)

  render(
    <RegistryProvider
      initialValues={[
        [
          backendLayerAtom,
          testLayer({
            GetConnection: () =>
              Effect.succeed(new GitHubConnection({ login: "kevin", tokenSource: "gh" })),
            WatchInbox: () => SubscriptionRef.changes(inbox),
            WatchTranscript: ({ threadId }) =>
              Stream.make(TranscriptSnapshot.make(transcripts.get(threadId) ?? emptyTranscript)),
            ...handlers,
          }),
        ],
      ]}
    >
      <App />
    </RegistryProvider>,
  )

  return userEvent.setup()
}

const waitLabels = () => screen.getAllByRole("time").map((time) => time.textContent ?? "")

const articleOf = (name: string) => {
  const article = screen.getByRole("heading", { name }).closest("article")

  if (article === null) throw new Error(`No article for ${name}`)

  return article
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  window.history.replaceState(null, "", "#/")
})

it("says nothing needs you in the Inbox", async () => {
  mount(inboxRef([]))

  expect(await screen.findByRole("main", { name: "Inbox" })).toBeTruthy()
  expect(screen.getByRole("heading", { name: "Inbox 0" })).toBeTruthy()
  expect(screen.getAllByText("Nothing needs you right now.").length).toBeGreaterThan(0)
})

it("keeps a loading Inbox from reading as empty", async () => {
  const user = mount(inboxRef([]), { WatchInbox: () => Stream.never }, "/")

  await screen.findByRole("main", { name: "Dashboard" })
  expect(screen.queryByRole("link", { name: "Inbox", description: /waiting/ })).toBeNull()

  await user.click(screen.getByRole("link", { name: "Inbox" }))

  expect(await screen.findByText("Loading…")).toBeTruthy()
  expect(screen.queryByText("Nothing needs you right now.")).toBeNull()
  expect(screen.getByRole("heading", { name: "Inbox" }).textContent).not.toContain("0")
})

it("shows a failed Inbox as a failure, not as empty", async () => {
  const user = mount(
    inboxRef([]),
    { WatchInbox: () => Stream.failCause(Cause.die("Inbox dropped")) },
    "/",
  )

  await screen.findByRole("main", { name: "Dashboard" })

  await user.click(screen.getByRole("link", { name: "Inbox" }))

  expect(await screen.findByRole("alert")).toBeTruthy()
  expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy()
  expect(screen.queryByText("Nothing needs you right now.")).toBeNull()
  expect(screen.queryByRole("heading", { name: "Inbox 0" })).toBeNull()
})

it("advances the wait while the Inbox stays open", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] })
  const openedAt = DateTime.nowUnsafe()

  const fresh = finished(summary(ref, "Retry flaky upload", false, openedAt), openedAt)

  mount(inboxRef([fresh]))

  expect(await screen.findByText(/Updated now/)).toBeTruthy()
  expect(waitLabels().some((text) => text.includes("now"))).toBe(true)

  await act(() => vi.advanceTimersByTimeAsync(60_000))

  expect(screen.getByText(/Updated 1m/)).toBeTruthy()
  expect(screen.queryByText(/Updated now/)).toBeNull()
  expect(waitLabels().every((text) => text.includes("1m"))).toBe(true)
  expect(waitLabels().some((text) => text.includes("now"))).toBe(false)
})

it("groups Threads and finished reviews, and labels a draft", async () => {
  mount(inboxRef([waitingThread, finishedReview, finishedDraft]))

  const stopped = await screen.findByRole("region", { name: "Stopped on you" })
  const reviews = screen.getByRole("region", { name: "Agent reviews to read" })

  expect(within(stopped).getByRole("option", { name: /agent\/swift-otter/ })).toBeTruthy()
  expect(within(reviews).getByRole("option", { name: /Retry flaky upload/ })).toBeTruthy()
  expect(within(reviews).getByText(/Draft/)).toBeTruthy()
  expect(within(reviews).getByRole("option", { name: /Sketch the empty state/ })).toBeTruthy()
  expect(screen.getByRole("heading", { name: thread.name })).toBeTruthy()
})

it("puts a Thread whose Turn finished unseen under Threads that finished, saying how it ended", async () => {
  const user = mount(
    inboxRef([
      InboxThread.make({
        thread,
        reasons: [
          TurnFinished.make({
            ended: {
              at: ago({ minutes: 2 }),
              ending: TurnFailed.make({ reason: "Out of tokens" }),
            },
          }),
        ],
        since: ago({ minutes: 2 }),
      }),
    ]),
  )

  const finishedThreads = await screen.findByRole("region", {
    name: "Threads that finished",
  })

  const row = within(finishedThreads).getByRole("option", {
    name: /agent\/swift-otter/,
  })

  await user.click(row)
  expect(within(row).getByText("glass-demo/greeter")).toBeTruthy()
  expect(within(row).getByText("Failed")).toBeTruthy()
  expect(screen.queryByRole("region", { name: "Stopped on you" })).toBeNull()
  expect(within(articleOf(thread.name)).getByRole("link", { name: "Open the Thread" })).toBeTruthy()
})

it("works a finished Thread from the Inbox: reads its latest reply, replies, or marks it done", async () => {
  const endedAt = ago({ minutes: 2 })
  const sent: Array<string> = []
  const seen: Array<{ threadId: string; endedAt: DateTime.Utc }> = []

  const user = mount(
    inboxRef([
      InboxThread.make({
        thread,
        reasons: [TurnFinished.make({ ended: { at: endedAt, ending: TurnDone.make({}) } })],
        since: endedAt,
      }),
    ]),
    {
      WatchTranscript: () =>
        Stream.make(
          TranscriptSnapshot.make({
            ...emptyTranscript,
            turns: [
              turnOf("turn-1", "Find the bug", [TextPart.make({ text: "It's in greet.ts." })], {
                at: ago({ minutes: 9 }),
                ending: TurnDone.make({}),
              }),
              turnOf("turn-2", "Fix it", [TextPart.make({ text: "Fixed and tested." })], {
                at: endedAt,
                ending: TurnDone.make({}),
              }),
            ],
          }),
        ),
      SendMessage: ({ message }) => Effect.sync(() => void sent.push(message)),
      MarkTurnSeen: (payload) => Effect.sync(() => void seen.push(payload)),
    },
  )

  await screen.findByRole("heading", { name: thread.name })
  const detail = articleOf(thread.name)
  expect(await within(detail).findByText("Fixed and tested.")).toBeTruthy()
  expect(within(detail).queryByText("It's in greet.ts.")).toBeNull()

  await user.click(within(detail).getByRole("button", { name: "Show earlier Turns" }))
  expect(within(detail).getByText("It's in greet.ts.")).toBeTruthy()

  await user.type(within(detail).getByRole("textbox", { name: "Reply" }), "Open a PR{Enter}")
  expect(sent).toEqual(["Open a PR"])

  await user.click(within(detail).getByRole("button", { name: "Done" }))
  await user.keyboard("e")
  expect(seen).toEqual([
    { threadId: thread.id, endedAt },
    { threadId: thread.id, endedAt },
  ])
})

it("answers a permission in the detail pane and selects the next item when that one leaves", async () => {
  const inbox = inboxRef([waitingThread, laterThread])
  const answers: Array<{ threadId: string; requestId: string; answer: RequestAnswer }> = []

  const user = mount(inbox, {
    AnswerRequest: (payload) => Effect.sync(() => void answers.push(payload)),
  })

  await screen.findByRole("heading", { name: thread.name })
  await user.click(await within(articleOf(thread.name)).findByRole("button", { name: "Allow" }))

  expect(answers).toEqual([
    { threadId: thread.id, requestId: "bash-1", answer: AllowRequest.make({}) },
  ])

  await setInbox(inbox, [laterThread])

  expect(await screen.findByRole("heading", { name: "agent/quiet-lynx" })).toBeTruthy()
  expect(screen.queryByRole("option", { name: /agent\/swift-otter/ })).toBeNull()
})

const outsideQuestion = OutsideQuestion.make({
  id: "ask-1",
  question: "Ship the retry change?",
  choices: ["Ship it", "Hold it"],
  askedBy: "Claude Code",
  since: ago({ minutes: 1 }),
})

it("answers an outside question in Stopped on you", async () => {
  const answers: Array<{ id: string; answer: OutsideQuestionAnswer }> = []
  const inbox = inboxRef([outsideQuestion, finishedReview])

  const user = mount(inbox, {
    AnswerOutsideQuestion: (payload) => Effect.sync(() => void answers.push(payload)),
  })

  const stopped = await screen.findByRole("region", { name: "Stopped on you" })
  const row = within(stopped).getByRole("option", { name: /Ship the retry change/ })
  expect(row.getAttribute("aria-selected")).toBe("true")
  expect(within(stopped).getByText("Asked by Claude Code")).toBeTruthy()

  const pane = within(articleOf("Ship the retry change?"))
  await user.click(pane.getByRole("radio", { name: "Ship it" }))
  await user.click(pane.getByRole("button", { name: "Send" }))

  expect(answers).toEqual([{ id: "ask-1", answer: OutsideChoice.make({ choice: "Ship it" }) }])

  await setInbox(inbox, [finishedReview])
  expect(await screen.findByRole("heading", { name: "Retry flaky upload" })).toBeTruthy()
  expect(screen.queryByRole("option", { name: /Ship the retry change/ })).toBeNull()
})

it("approves an Outside agent request in Stopped on you", async () => {
  const answers: Array<{ id: string; decision: OutsideAgentDecision }> = []

  const request = OutsideAgentRequest.make({
    id: "sign-in-1",
    name: "Claude Code",
    redirectHost: "127.0.0.1:53682",
    since: ago({ minutes: 1 }),
  })

  const inbox = inboxRef([request, finishedReview])

  const user = mount(inbox, {
    AnswerOutsideAgentRequest: (payload) => Effect.sync(() => void answers.push(payload)),
  })

  const stopped = await screen.findByRole("region", { name: "Stopped on you" })
  expect(within(stopped).getByRole("option", { name: /Claude Code wants to connect/ })).toBeTruthy()
  expect(within(stopped).getByText("Sends the approval to 127.0.0.1:53682")).toBeTruthy()

  await user.click(
    within(articleOf("Claude Code wants to connect")).getByRole("button", { name: "Approve" }),
  )

  expect(answers).toEqual([{ id: "sign-in-1", decision: "approve" }])
})

it("opens a Check-in's changes on their own page and approves them, with the notes left on them", async () => {
  const answers: Array<{ checkInId: string; answer: CheckInAnswer }> = []

  const checkIn = CheckIn.make({
    id: "check-1",
    folder: "/Users/kevin/retry",
    summary: "Retry three times\nThe backoff is in greet.ts.",
    askedBy: "Claude Code",
    since: ago({ minutes: 1 }),
  })

  const note = new LineNote({
    id: "note-1",
    path: "greet.ts",
    side: "new",
    start: 2,
    end: 2,
    code: "B",
    changesId: "read-1",
    text: "Rename B",
  })

  const user = mount(inboxRef([checkIn]), {
    GetCheckInChanges: () =>
      Effect.succeed(
        new CheckInChanges({ id: "read-1", baseRef: "main", files: [changedFile("greet.ts")] }),
      ),
    ListCheckInNotes: () => Effect.succeed([note]),
    AnswerCheckIn: (payload) => Effect.sync(() => void answers.push(payload)),
  })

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

  expect(answers).toEqual([
    { checkInId: "check-1", answer: CheckInApprove.make({ message: "Ship it" }) },
  ])
  expect(await screen.findByRole("main", { name: "Inbox" })).toBeTruthy()
})

const checkInOf = (id: string, title: string) =>
  CheckIn.make({
    id,
    folder: "/Users/kevin/retry",
    summary: title,
    askedBy: "Claude Code",
    since: ago({ minutes: 1 }),
  })

it("brings Glass to the front on a new Check-in's page, but leaves waiting ones in the Inbox", async () => {
  const bringToFront = vi.fn<() => Promise<void>>(() => Promise.resolve())
  vi.stubGlobal("glass", { bringToFront })

  const waiting = checkInOf("check-1", "Retry three times")
  const inbox = inboxRef([waiting])

  mount(inbox, {
    GetCheckInChanges: () =>
      Effect.succeed(
        new CheckInChanges({ id: "read-2", baseRef: "main", files: [changedFile("greet.ts")] }),
      ),
    ListCheckInNotes: () => Effect.succeed([]),
  })

  const stopped = await screen.findByRole("region", { name: "Stopped on you" })
  expect(within(stopped).getByRole("option", { name: /Retry three times/ })).toBeTruthy()
  expect(bringToFront).not.toHaveBeenCalled()

  await setInbox(inbox, [waiting, checkInOf("check-2", "Back off longer")])

  const page = within(await screen.findByRole("main", { name: "Check-in" }))
  expect(await page.findByText("Back off longer")).toBeTruthy()
  expect(bringToFront).toHaveBeenCalledTimes(1)
})

it("starts the next outside question with an empty answer", async () => {
  const answers: Array<{ id: string; answer: OutsideQuestionAnswer }> = []
  const typed = OutsideQuestion.make({ ...outsideQuestion, id: "ask-3", choices: [] })

  const chosen = OutsideQuestion.make({
    ...outsideQuestion,
    id: "ask-4",
    question: "Merge it today?",
    choices: ["Merge today", "Wait for CI"],
  })

  const inbox = inboxRef([typed, chosen])

  const user = mount(inbox, {
    AnswerOutsideQuestion: (payload) => Effect.sync(() => void answers.push(payload)),
  })

  await screen.findByRole("heading", { name: "Ship the retry change?" })
  await user.type(
    within(articleOf("Ship the retry change?")).getByRole("textbox", { name: "Your answer" }),
    "release/2026-11",
  )
  await user.click(
    within(articleOf("Ship the retry change?")).getByRole("button", { name: "Send" }),
  )
  await setInbox(inbox, [chosen])

  await screen.findByRole("heading", { name: "Merge it today?" })
  const pane = within(articleOf("Merge it today?"))
  expect(pane.getByRole("textbox", { name: "Or type an answer" })).toHaveProperty("value", "")
  await user.click(pane.getByRole("radio", { name: "Wait for CI" }))
  await user.click(pane.getByRole("button", { name: "Send" }))

  expect(answers).toEqual([
    { id: "ask-3", answer: OutsideText.make({ text: "release/2026-11" }) },
    { id: "ask-4", answer: OutsideChoice.make({ choice: "Wait for CI" }) },
  ])
})

it("allows the selected permission with a", async () => {
  const answers: Array<{ threadId: string; requestId: string; answer: RequestAnswer }> = []

  const user = mount(inboxRef([waitingThread, finishedReview]), {
    AnswerRequest: (payload) => Effect.sync(() => void answers.push(payload)),
  })

  const threadRow = await screen.findByRole("option", { name: /agent\/swift-otter/ })
  expect(threadRow.getAttribute("aria-selected")).toBe("true")

  await user.keyboard("a")
  expect(answers).toEqual([
    { threadId: thread.id, requestId: "bash-1", answer: AllowRequest.make({}) },
  ])
})

it("goes Back from an opened item to the Inbox with that item still selected", async () => {
  const opened: Array<Held<{ readonly pullRequest: PullRequestRef }, never, never>> = []

  const user = mount(inboxRef([waitingThread, finishedReview]), {
    LoadPullRequest: hold(opened),
  })

  await user.click(await screen.findByRole("option", { name: /Retry flaky upload/ }))
  await user.click(screen.getByRole("link", { name: "Open pull request" }))
  await next(opened)

  await user.click(screen.getByRole("button", { name: "Back" }))

  await waitFor(() => expect(window.location.hash).toBe("#/inbox"))
  const row = await screen.findByRole("option", { name: /Retry flaky upload/ })
  expect(row.getAttribute("aria-selected")).toBe("true")

  await user.click(screen.getByRole("button", { name: "Forward" }))
  await waitFor(() => expect(window.location.hash).toBe("#/reviews/octo-org/glass/42"))
})

it("marks a finished Agent review done with Done or e, naming the review it saw", async () => {
  const done: Array<{ readonly pullRequest: PullRequestRef; readonly writtenAt: DateTime.Utc }> = []

  const user = mount(inboxRef([finishedReview, finishedDraft]), {
    MarkAgentReviewDone: (payload) => Effect.sync(() => void done.push(payload)),
  })

  await user.click(await screen.findByRole("option", { name: /Retry flaky upload/ }))
  await user.click(within(articleOf("Retry flaky upload")).getByRole("button", { name: "Done" }))

  await user.click(screen.getByRole("option", { name: /Sketch the empty state/ }))
  await user.keyboard("e")

  await waitFor(() =>
    expect(done).toEqual([
      { pullRequest: ref, writtenAt: finishedReview.since },
      { pullRequest: draftRef, writtenAt: finishedDraft.since },
    ]),
  )
})

it("shows why the user's own PRs wait on them, without Agent review actions", async () => {
  const mineRef = new PullRequestRef({ owner: "octo-org", repo: "glass", number: 51 })
  const readyRef = new PullRequestRef({ owner: "octo-org", repo: "glass", number: 52 })

  const user = mount(
    inboxRef([
      InboxPullRequest.make({
        pullRequest: summary(mineRef, "Cache the diff", false, ago({ hours: 2 })),
        reasons: [
          ChangesRequested.make({}),
          ChecksFailing.make({
            failing: ["CI / test", "CI / lint", "deploy", "e2e"].map(
              (name) => new Check({ name, state: "failed", url: null }),
            ),
          }),
          AwaitingReply.make({ reviewThreads: 2 }),
        ],
        triedBy: [],
        merge: null,
        since: ago({ hours: 2 }),
      }),
      InboxPullRequest.make({
        pullRequest: summary(readyRef, "Trim the log", false, ago({ hours: 1 })),
        reasons: [ReadyToMerge.make({})],
        triedBy: [],
        merge: null,
        since: ago({ hours: 1 }),
      }),
    ]),
  )

  const mine = await screen.findByRole("region", { name: "Your pull requests" })
  const cache = within(mine).getByRole("option", { name: /Cache the diff/ })

  for (const reason of ["Changes requested", "CI failing", "2 Review threads awaiting reply"]) {
    expect(within(cache).getByText(reason)).toBeTruthy()
  }

  expect(within(mine).getByText("Ready to merge")).toBeTruthy()

  await user.click(screen.getByRole("option", { name: /Cache the diff/ }))
  const pane = within(articleOf("Cache the diff"))
  const failing = within(pane.getByRole("region", { name: "Failing checks" }))
  expect(failing.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    "CI / test",
    "CI / lint",
    "deploy",
  ])
  expect(failing.getByText("and 1 more")).toBeTruthy()
  expect(pane.queryByRole("region", { name: "Agent review" })).toBeNull()
  expect(pane.getByRole("link", { name: "Open pull request" })).toBeTruthy()
  expect(pane.queryByRole("link", { name: "Read Agent review" })).toBeNull()
  expect(pane.queryByRole("button", { name: "Done" })).toBeNull()
})

it("says which Thread tried to clear a PR's reasons, and links to it", async () => {
  const mineRef = new PullRequestRef({ owner: "octo-org", repo: "glass", number: 51 })

  const user = mount(
    inboxRef([
      InboxPullRequest.make({
        pullRequest: summary(mineRef, "Cache the diff", false, ago({ hours: 2 })),
        reasons: [ChecksFailing.make({ failing: [] })],
        triedBy: [{ threadId: thread.id, name: thread.name }],
        merge: null,
        since: ago({ hours: 2 }),
      }),
    ]),
  )

  const row = await screen.findByRole("option", { name: /Cache the diff/ })
  expect(within(row).getByText("A Thread tried")).toBeTruthy()

  await user.click(row)
  const tried = within(within(articleOf("Cache the diff")).getByRole("region", { name: "Tried" }))

  expect(tried.getByText(/tried and couldn't clear this/)).toBeTruthy()
  expect(tried.getByRole("link", { name: thread.name }).getAttribute("href")).toContain(
    `/threads/${thread.id}`,
  )
})

it("opens the pull request and offers its finished Agent review", async () => {
  const opened: Array<Held<{ readonly pullRequest: PullRequestRef }, never, never>> = []

  const user = mount(inboxRef([finishedReview, finishedDraft]), {
    LoadPullRequest: hold(opened),
  })

  await user.click(await screen.findByRole("option", { name: /Retry flaky upload/ }))
  const pane = within(articleOf("Retry flaky upload"))
  expect(pane.getByText(/hubot/)).toBeTruthy()
  expect(pane.getByText("Agent review finished")).toBeTruthy()
  expect(
    within(pane.getByRole("region", { name: "Agent review" })).getByText(
      "The retry loses the upload's checksum.",
    ),
  ).toBeTruthy()
  expect(pane.getByText(/Updated/)).toBeTruthy()

  await user.click(pane.getByRole("link", { name: "Read Agent review" }))

  expect((await next(opened)).payload.pullRequest).toEqual(ref)
  expect(window.location.hash).toBe("#/reviews/octo-org/glass/42")
})

it("counts what waits in the Inbox on its link from another area", async () => {
  const inbox = inboxRef([waitingThread, finishedReview])

  mount(inbox, {}, "/to-dos")

  expect(await screen.findByRole("link", { name: "Inbox", description: "2 waiting" })).toBeTruthy()
  expect(screen.queryByRole("link", { name: "Dashboard", description: /waiting/ })).toBeNull()

  await setInbox(inbox, [])

  await waitFor(() =>
    expect(screen.queryByRole("link", { name: "Inbox", description: /waiting/ })).toBeNull(),
  )
  expect(screen.getByRole("link", { name: "Inbox" }).textContent).toBe("")
})

it("dots the Threads link while a Thread is in the Inbox", async () => {
  const inbox = inboxRef([finishedReview])

  mount(inbox, {}, "/to-dos")

  await screen.findByRole("link", { name: "Inbox", description: "1 waiting" })
  expect(screen.getByRole("link", { name: "Threads" }).textContent).toBe("")

  await setInbox(inbox, [waitingThread, finishedReview])

  expect(
    await screen.findByRole("link", { name: "Threads", description: "In your Inbox" }),
  ).toBeTruthy()

  await setInbox(inbox, [finishedReview])

  await waitFor(() => expect(screen.getByRole("link", { name: "Threads" }).textContent).toBe(""))
})

const loadedWorkspace = () =>
  Effect.succeed(
    new PullRequestWorkspace({
      viewer,
      pullRequest: new PullRequest({
        ...pullRequestFields,
        ref,
        url: `https://github.com/${ref.owner}/${ref.repo}/pull/${ref.number}`,
      }),
      revision,
      updatedAt: DateTime.makeUnsafe("2026-10-01T00:00:00Z"),
      files: [],
      viewedPaths: [],
      lineReviewThreads: [],
      outdatedReviewThreads: [],
      timeline: [],
      drafts: [],
    }),
  )

const reviewHandlers: Partial<Handlers> = {
  HasPullRequestChanged: () => Effect.succeed(false),
  WatchAgentReview: () => Stream.make({ review: reviewOf(revision), job: { status: "finished" } }),
}

it("opens the Agent review when the pull request is still loading", async () => {
  const opened: Array<Held<{ readonly pullRequest: PullRequestRef }, PullRequestWorkspace, never>> =
    []

  const user = mount(inboxRef([finishedReview]), {
    LoadPullRequest: hold(opened),
    ...reviewHandlers,
  })

  await user.click(await screen.findByRole("link", { name: "Read Agent review" }))
  expect(await screen.findByRole("status", { name: "Loading pull request" })).toBeTruthy()
  expect(screen.queryByRole("complementary", { name: "Agent review" })).toBeNull()
  expect(screen.queryByRole("tab", { name: "Changes" })).toBeNull()

  ;(await next(opened)).answer(loadedWorkspace())

  expect(await screen.findByRole("complementary", { name: "Agent review" })).toBeTruthy()
  expect(screen.getByRole("tab", { name: "Overview" }).getAttribute("aria-selected")).toBe("true")
})

it("moves through a group with the arrow keys, Home and End, opening each item", async () => {
  const user = mount(inboxRef([finishedReview, finishedDraft]))

  const reviews = within(await screen.findByRole("listbox", { name: "Agent reviews to read" }))
  const first = reviews.getByRole("option", { name: /Retry flaky upload/ })
  const last = reviews.getByRole("option", { name: /Sketch the empty state/ })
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

it("runs e on the selected item even when another title starts with E", async () => {
  const done: Array<{ readonly pullRequest: PullRequestRef; readonly writtenAt: DateTime.Utc }> = []
  const ensureRef = new PullRequestRef({ owner: "octo-org", repo: "glass", number: 9 })

  const ensure = finished(
    summary(ensureRef, "Ensure retries back off", false, ago({ hours: 2 })),
    ago({ hours: 2 }),
  )

  const user = mount(inboxRef([finishedReview, ensure]), {
    MarkAgentReviewDone: (payload) => Effect.sync(() => void done.push(payload)),
  })

  await user.click(await screen.findByRole("option", { name: /Retry flaky upload/ }))
  await user.keyboard("e")

  await waitFor(() => expect(done).toEqual([{ pullRequest: ref, writtenAt: finishedReview.since }]))
})

it("keeps e from jumping to a title starting with E when the selected item has no done", async () => {
  const ensure = OutsideQuestion.make({ ...outsideQuestion, id: "ask-e", question: "Ensure it?" })
  const user = mount(inboxRef([waitingThread, ensure]))

  const waiting = await screen.findByRole("option", { name: /agent\/swift-otter/ })
  await user.click(waiting)
  await user.keyboard("e")

  expect(waiting.getAttribute("aria-selected")).toBe("true")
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

const issueItem = (
  lead: IssueLead,
  number: number,
  title: string,
  reason: IssueReason,
  since: DateTime.Utc,
) =>
  InboxIssue.make({
    lead,
    number,
    title,
    description: `${title}, as the user asked.`,
    reason,
    merge: null,
    since,
  })

const editingIssue = issueItem(
  { id: desktopLead.id, name: desktopLead.name, mark: "compass" },
  2,
  "Edit a Schedule's note",
  IssueNeedsYou.make({ what: "Ready for review" }),
  ago({ hours: 3 }),
)

const restartIssue = issueItem(
  { id: serverLead.id, name: serverLead.name, mark: "anchor" },
  1,
  "Keep Schedules across a restart",
  IssueNeedsYou.make({ what: "merge #8357" }),
  ago({ hours: 1 }),
)

const leadHandlers: Partial<Handlers> = {
  ListAgentModels: () => Effect.succeed(new AgentModels({ defaultModel: null, models: [] })),
  WatchThreads: () => Stream.make([desktopLead, serverLead, editingThread]),
  WatchIssues: () =>
    Stream.make([
      new Issue({
        leadId: desktopLead.id,
        number: 2,
        title: editingIssue.title,
        description: editingIssue.description,
        standing: IssueNeedsYou.make({ what: "Ready for review" }),
        changedAt: editingIssue.since,
      }),
    ]),
}

it("lists the Issues your Leads need you for between what stopped on you and your pull requests", async () => {
  mount(
    inboxRef([
      waitingThread,
      editingIssue,
      restartIssue,
      InboxPullRequest.make({
        pullRequest: summary(ref, "Trim the log", false, ago({ hours: 1 })),
        reasons: [ReadyToMerge.make({})],
        triedBy: [],
        merge: null,
        since: ago({ hours: 1 }),
      }),
    ]),
    leadHandlers,
  )

  const leads = await screen.findByRole("region", { name: "Your Leads need you" })
  expect(screen.getAllByRole("listbox").map((group) => group.getAttribute("aria-label"))).toEqual([
    "Stopped on you",
    "Your Leads need you",
    "Your pull requests",
  ])

  const editing = within(leads).getByRole("option", { name: /Edit a Schedule's note/ })
  expect(within(editing).getByText("Ready for review")).toBeTruthy()
  expect(within(editing).getByText("Desktop · Issue 2")).toBeTruthy()
  const restart = within(leads).getByRole("option", { name: /Keep Schedules across a restart/ })
  expect(within(restart).getByText("merge #8357")).toBeTruthy()
  expect(within(restart).getByText("Server · Issue 1")).toBeTruthy()
})

it("shows a Stalled Issue with no action of its own, and opens its Lead at that Issue", async () => {
  const stalledIssue = issueItem(
    { id: desktopLead.id, name: desktopLead.name, mark: "compass" },
    2,
    "Edit a Schedule's note",
    IssueStalled.make({}),
    ago({ minutes: 5 }),
  )

  const user = mount(inboxRef([stalledIssue]), {
    ...leadHandlers,
    WatchIssues: () =>
      Stream.make([
        new Issue({
          leadId: desktopLead.id,
          number: 2,
          title: stalledIssue.title,
          description: stalledIssue.description,
          standing: IssueInProgress.make({}),
          changedAt: stalledIssue.since,
        }),
      ]),
  })

  const leads = await screen.findByRole("region", { name: "Your Leads need you" })
  const row = within(leads).getByRole("option", { name: /Edit a Schedule's note/ })
  expect(within(row).getByText("Stalled")).toBeTruthy()
  await user.click(row)

  const detail = articleOf("Edit a Schedule's note")
  expect(
    within(detail)
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["Open Desktop at this Issue"])

  await user.click(within(detail).getByRole("button", { name: "Open Desktop at this Issue" }))

  const pane = await screen.findByRole("complementary", { name: "Lead pane" })
  expect(
    await within(pane).findByRole("article", {
      name: "Issue 2: Edit a Schedule's note",
      current: true,
    }),
  ).toBeTruthy()
})

it("opens an Issue's Lead at that Issue, even after its Lead pane was closed", async () => {
  const user = mount(inboxRef([editingIssue]), leadHandlers, `/threads/${desktopLead.id}`)

  await user.click(await screen.findByRole("button", { name: "Close the Lead pane" }))
  await user.click(screen.getByRole("link", { name: "Inbox" }))

  const leads = await screen.findByRole("region", { name: "Your Leads need you" })
  await user.click(within(leads).getByRole("option", { name: /Edit a Schedule's note/ }))

  const detail = articleOf("Edit a Schedule's note")
  expect(within(detail).getByText(editingIssue.description)).toBeTruthy()
  expect(within(detail).getByRole("link", { name: `${editingThread.name}, Finished` })).toBeTruthy()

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

const squash = Merge.make({ method: "squash" })

const mergeHandlers = (merge: Handlers["MergePullRequest"]): Partial<Handlers> => ({
  GetPullRequestStatus: () =>
    Effect.succeed(
      new PullRequestStatus({
        state: "open",
        approval: null,
        reviewers: [],
        checks: [],
        mergeable: "mergeable",
        mergeAction: squash,
        mergeUnderWay: null,
      }),
    ),
  MergePullRequest: merge,
})

const askedRevision = new Revision({ base: "b0", head: "a1b2c3d4e5" })

const askingToMerge = (state: InboxMergeAsk["state"], threadId: string | null = null) =>
  InboxIssue.make({
    ...restartIssue,
    merge: {
      pullRequestId: "PR_8357",
      revision: askedRevision,
      pullRequest: new PullRequestSummary({
        ref: new PullRequestRef({ owner: "octo-org", repo: "glass", number: 8357 }),
        url: "https://github.com/octo-org/glass/pull/8357",
        title: "Keep Schedules across a restart",
        author: "kevin",
        isDraft: false,
        checks: "unavailable",
        updatedAt: ago({ hours: 1 }),
      }),
      state,
      threadId,
    },
  })

it("merges the PR a Lead asks to merge from its Issue's row, at the Revision the Lead read", async () => {
  const merge = vi.fn<Handlers["MergePullRequest"]>(() => Effect.void)

  const user = mount(inboxRef([askingToMerge("current")]), {
    ...leadHandlers,
    ...mergeHandlers(merge),
  })

  await user.click(await screen.findByRole("option", { name: /Keep Schedules across a restart/ }))
  const detail = within(articleOf("Keep Schedules across a restart"))
  const asked = within(detail.getByRole("region", { name: "Pull request to merge" }))
  expect(asked.getByText("octo-org/glass#8357 at a1b2c3d")).toBeTruthy()
  expect(asked.getByText("Checks unavailable")).toBeTruthy()

  await user.click(await detail.findByRole("button", { name: "Merge" }))

  await screen.findByText("Merged #8357")
  expect(merge).toHaveBeenCalledWith(
    { pullRequestId: "PR_8357", revision: askedRevision, action: squash },
    expect.anything(),
  )
})

it("says when the PR changed since its Lead asked, and links to the PR in place of Merge", async () => {
  const user = mount(inboxRef([askingToMerge("changed")]), {
    ...leadHandlers,
    ...mergeHandlers(() => Effect.void),
  })

  const row = await screen.findByRole("option", { name: /Keep Schedules across a restart/ })
  expect(within(row).getByText("PR changed since Server asked")).toBeTruthy()

  await user.click(row)
  const detail = within(articleOf("Keep Schedules across a restart"))

  expect(detail.getByText(/The PR changed since Server asked/)).toBeTruthy()
  expect(detail.getByRole("link", { name: "Open pull request" }).getAttribute("href")).toContain(
    "/reviews/octo-org/glass/8357",
  )
  expect(detail.queryByRole("button", { name: "Merge" })).toBeNull()
})

it("merges a ready PR from its row", async () => {
  const merge = vi.fn<Handlers["MergePullRequest"]>(() => Effect.void)
  const readyRef = new PullRequestRef({ owner: "octo-org", repo: "glass", number: 52 })

  const user = mount(
    inboxRef([
      InboxPullRequest.make({
        pullRequest: summary(readyRef, "Trim the log", false, ago({ hours: 1 })),
        reasons: [ReadyToMerge.make({})],
        triedBy: [],
        merge: { pullRequestId: "PR_52", revision },
        since: ago({ hours: 1 }),
      }),
    ]),
    mergeHandlers(merge),
  )

  await user.click(await screen.findByRole("option", { name: /Trim the log/ }))
  await user.click(await within(articleOf("Trim the log")).findByRole("button", { name: "Merge" }))

  await screen.findByText("Merged #52")
  expect(merge).toHaveBeenCalledWith(
    { pullRequestId: "PR_52", revision, action: squash },
    expect.anything(),
  )
})

const finishedThread = InboxThread.make({
  thread,
  reasons: [TurnFinished.make({ ended: { at: ago({ minutes: 2 }), ending: TurnDone.make({}) } })],
  since: ago({ minutes: 2 }),
})

const reporting =
  (report: ThreadReport | null): Handlers["WatchThreadReport"] =>
  ({ threadId }) =>
    Stream.make(threadId === thread.id ? report : null)

const greetingReport = (unchecked: Report["unchecked"]) =>
  new Report({
    changed: "The greeting names the user.",
    checked: [{ claim: "It greets Ada by name.", how: "Ran the greeter." }],
    unchecked,
    commit: "a1b2c3d4e5",
    writtenAt: ago({ minutes: 3 }),
  })

const reportOf = async (report: ThreadReport) => {
  mount(inboxRef([finishedThread]), { WatchThreadReport: reporting(report) })
  await screen.findByRole("heading", { name: thread.name })

  return within(await within(articleOf(thread.name)).findByRole("region", { name: "Report" }))
}

it("leads a finished Thread's Report with what it did not check, and marks it outdated once the branch moved on", async () => {
  const report = await reportOf(
    ReportWritten.make({
      report: greetingReport([{ claim: "Names with accents.", why: "No test data has one." }]),
      outdated: true,
    }),
  )

  expect(report.getByRole("heading").textContent).toBe("1 thing not checked")
  expect(report.getByText("Outdated: written before the branch's latest commits.")).toBeTruthy()
  expect(report.getByRole("list", { name: "Not checked" }).textContent).toBe(
    "Names with accents.No test data has one.",
  )
  expect(report.getByText(/^Report at/).textContent).toBe("Report at a1b2c3d · 3m")
})

it("folds away what changed and what the agent checked until you open it", async () => {
  const report = await reportOf(ReportWritten.make({ report: greetingReport([]), outdated: false }))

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
  const report = await reportOf(NoReport.make({}))

  expect(report.getByRole("heading").textContent).toBe("No Report")
  expect(report.getByText("The agent changed files without writing one.")).toBeTruthy()

  cleanup()
  mount(inboxRef([finishedThread]), { WatchThreadReport: reporting(null) })
  await screen.findByRole("heading", { name: thread.name })
  expect(within(articleOf(thread.name)).queryByRole("region", { name: "Report" })).toBeNull()
})

it("shows the Report of the Thread whose PR a Lead asks to merge in the same card as the PR", async () => {
  const user = mount(inboxRef([askingToMerge("current", thread.id)]), {
    ...leadHandlers,
    ...mergeHandlers(() => Effect.void),
    WatchThreadReport: reporting(NoReport.make({})),
  })

  await user.click(await screen.findByRole("option", { name: /Keep Schedules across a restart/ }))
  const detail = within(articleOf("Keep Schedules across a restart"))

  const asked = within(detail.getByRole("region", { name: "Pull request to merge" }))
  expect(
    within(await asked.findByRole("region", { name: "Report" })).getByRole("heading").textContent,
  ).toBe("No Report")
  expect(await detail.findByRole("button", { name: "Merge" })).toBeTruthy()
})
