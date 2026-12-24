// @vitest-environment happy-dom
import {
  AllowRequest,
  InputAnswered,
  InputResult,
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
  StaleRevision,
  TextPart,
  Thread,
  TranscriptSnapshot,
  type Turn,
  TurnFailed,
  WaitingRequests,
} from "@glass/contracts"
import { cleanup, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { Cause, DateTime, Deferred, Effect, Exit, Predicate, Stream, SubscriptionRef } from "effect"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, expect, it, vi } from "vite-plus/test"
import { findToast } from "../../test/toast"
import {
  seedClone,
  askToConnect,
  requestReview,
  askUser,
  checkIn,
  signIn,
} from "../../../server/test/desktopTests"
import { turnEvents, thread, threadFields } from "../../test/thread"
import { mount, pixel } from "../../test/threadApp"
import {
  combined,
  FakeGitHub,
  GlassHome,
  type Handlers,
  run,
  seedIssues,
  seedReport,
  seedThreadHead,
  seedThreads,
  seedTranscript,
  type TestBackend,
  VIEWER,
  hold,
  type HeldCall,
  next,
} from "../../test/testBackend"
import { base } from "../../test/pullRequests"
import type { FakeCheck } from "../../../server/test/fakePullRequest"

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

const failedTurn = (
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
            ending: TurnFailed.make({ reason: "Connection lost" }),
          },
        }),
      ),
    ),
  ),
})

const glassRef = (number: number) =>
  new PullRequestRef({ owner: "octo-org", repo: "glass", number })

const following: TestBackend = {
  setup: (client) =>
    Effect.andThen(client.FollowRepository({ input: "octo-org/glass" }), client.ListPullRequests()),
}

const readyToMerge = ({
  number,
  title,
  head,
  checkContexts = [],
}: {
  number: number
  title: string
  head: string
  checkContexts?: ReadonlyArray<FakeCheck>
}) =>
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
        checkContexts,
        mergeable: "MERGEABLE",
        mergeStateStatus: "CLEAN",
        updatedAt: iso(ago({ hours: 1 })),
        base: base("b0"),
        head: base(head),
      })
      .addReview({ author: "mona", state: "APPROVED" }),
  )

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
    pullRequests: [],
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

const askingToMerge = (
  head: string,
  workers: ReadonlyArray<Thread> = [],
  checkContexts: ReadonlyArray<FakeCheck> = [],
): TestBackend =>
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
    {
      seed: readyToMerge({
        number: 8357,
        title: "Keep Schedules across a restart",
        head,
        checkContexts,
      }),
    },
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

const greetingReport = (unchecked: Report["unchecked"], commit = "a1b2c3d4e5") =>
  new Report({
    changed: "The greeting names the user.",
    checked: [{ claim: "It greets Ada by name.", how: "Ran the greeter." }],
    unchecked,
    commit,
    writtenAt: ago({ minutes: 3 }),
  })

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

  const inbox = within(await screen.findByRole("main", { name: "Inbox" }))
  expect((await inbox.findByRole("alert")).textContent).toContain("Something went wrong in Glass")
  expect(inbox.getByRole("button", { name: "Retry" })).toBeTruthy()
  expect(screen.queryByText("Nothing needs you right now.")).toBeNull()
  expect(screen.queryByRole("heading", { name: "Inbox 0" })).toBeNull()
})

it("works a failed Thread from the Inbox: reads its latest reply, replies, or marks it done", async () => {
  const sent: Array<string> = []

  const { user } = mount(
    combined(
      failedTurn(thread, ago({ minutes: 2 }), ["It's in greet.ts.", "Fixed and tested."]),
      failedTurn(laterThread, ago({ minutes: 1 })),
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

it("keeps the remaining request's draft when a sibling leaves the Inbox", async () => {
  const first = InboxThread.make({
    thread,
    reasons: [WaitingRequests.make({ requests: [bashRequest, laterRequest] })],
    since: ago({ hours: 2 }),
  })

  const inbox = Effect.runSync(
    SubscriptionRef.make<InboxItems>([
      first,
      waitingOn(laterThread, bashRequest, ago({ minutes: 5 })),
    ]),
  )

  const { user } = mount(
    {
      seed: seeded([laterThread]),
      handlers: {
        WatchInbox: () => SubscriptionRef.changes(inbox),
        WatchTranscript: ({ threadId }) =>
          Stream.make(
            TranscriptSnapshot.make({
              ...emptyTranscript,
              turns: [runningTurn(threadId === thread.id ? laterRequest : bashRequest)],
            }),
          ),
      },
    },
    "/inbox",
  )

  const label = { name: "Why not? (optional)" }
  await user.type(await screen.findByRole("textbox", label), "Run locally")
  await user.click(screen.getByRole("button", { name: "Next request" }))
  await screen.findByRole("heading", { name: laterThread.name })
  expect(await screen.findByRole("textbox", label)).toHaveProperty("value", "")
  await run(SubscriptionRef.set(inbox, [waitingOn(thread, laterRequest, ago({ hours: 1 }))]))
  await screen.findByRole("heading", { name: thread.name })
  expect(await screen.findByRole("textbox", label)).toHaveProperty("value", "Run locally")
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

it("approves an Outside agent request in Waiting on you", async () => {
  const { user, call } = mount({}, "/inbox")
  const asked = await call((client) => askToConnect(client))

  const waiting = await screen.findByRole("region", { name: "Waiting on you" })
  expect(within(waiting).getByRole("option", { name: /Claude Code wants to connect/ })).toBeTruthy()
  expect(within(waiting).getByText("Sends the approval to 127.0.0.1:53682")).toBeTruthy()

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

  const waiting = await screen.findByRole("region", { name: "Stopped on you" })
  expect(within(waiting).getByRole("option", { name: /Retry three times/ })).toBeTruthy()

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

  const { user } = mount(
    {
      setup: (client) =>
        Effect.gen(function* () {
          const signedIn = yield* signIn(client)
          yield* askUser(client, signedIn, "Which branch?")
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

  const waiting = await screen.findByRole("region", { name: "Stopped on you" })
  expect(within(waiting).getByRole("option", { name: /Retry three times/ })).toBeTruthy()
  expect(bringToFront).not.toHaveBeenCalled()

  await user.type(await screen.findByRole("textbox", { name: "Your answer" }), "release")
  Deferred.doneUnsafe(later, Exit.void)

  const page = within(await screen.findByRole("main", { name: "Check-in" }))
  expect(await page.findByText("Back off longer")).toBeTruthy()
  expect(bringToFront).toHaveBeenCalledTimes(1)
  await user.click(screen.getByRole("link", { name: "Inbox" }))
  expect(await screen.findByRole("textbox", { name: "Your answer" })).toHaveProperty(
    "value",
    "release",
  )
})

it("preserves answers when navigating between outside questions and sends only the selected reply", async () => {
  const shipping = Deferred.makeUnsafe<InputResult>()
  const merging = Deferred.makeUnsafe<InputResult>()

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
  await user.click(screen.getByRole("button", { name: "Next request" }))
  await user.click(screen.getByRole("radio", { name: "Wait for CI" }))
  await user.click(screen.getByRole("button", { name: "Previous request" }))
  expect(within(articleOf("Ship the retry change?")).getByRole("textbox")).toHaveProperty(
    "value",
    "release/2026-11",
  )
  await user.click(
    within(articleOf("Ship the retry change?")).getByRole("button", { name: "Send" }),
  )

  await screen.findByRole("heading", { name: "Merge it today?" })
  const pane = within(articleOf("Merge it today?"))
  expect(pane.getByRole("textbox", { name: "Or type an answer" })).toHaveProperty("value", "")
  expect(pane.getByRole("radio", { name: "Wait for CI" }).getAttribute("aria-checked")).toBe("true")
  await user.type(pane.getByRole("textbox"), "Run the full suite.")
  await user.click(pane.getByRole("button", { name: "Send" }))

  expect(await run(Effect.all([Deferred.await(shipping), Deferred.await(merging)]))).toEqual([
    InputAnswered.make({ answer: "release/2026-11", by: "text" }),
    InputAnswered.make({ answer: "Wait for CI\nRun the full suite.", by: "text" }),
  ])
})

it("keeps a nonblocking design review pending until the user sends a decision", async () => {
  const title = "Review the retry policy"

  const { user } = mount(
    {
      setup: (client) =>
        Effect.gen(function* () {
          yield* requestReview(yield* signIn(client), title, "## Backoff\nRetry twice.", pixel)
        }),
    },
    "/inbox",
  )

  const waiting = await screen.findByRole("listbox", { name: "Waiting on you" })
  expect(within(waiting).getByText(title)).toBeDefined()
  const pane = within(articleOf(title))
  await pane.findByRole("heading", { name: "Backoff" })
  const send = pane.getByRole("button", { name: "Send" })
  await user.type(pane.getByRole("textbox"), "Use jitter")
  await user.click(pane.getByRole("button", { name: "Open flow.png" }))
  const viewer = await screen.findByRole("dialog")
  expect(within(viewer).getByText("flow.png")).toBeDefined()
  await user.keyboard("{Escape}")
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(pane.getByRole("textbox")).toHaveProperty("value", "Use jitter")
  expect(send).toHaveProperty("disabled", true)
  await user.click(pane.getByRole("radio", { name: "Request changes" }))
  await user.click(send)
  await waitFor(() => expect(screen.queryByRole("heading", { name: title })).toBeNull())
})

it("counts what waits in the Inbox on its link from another area, and dots Threads while a Thread waits", async () => {
  const endedAt = ago({ minutes: 2 })

  const { call } = mount(failedTurn(thread, endedAt), "/to-dos")

  await screen.findByRole("link", { name: "Inbox", description: "1 waiting" })
  expect(screen.queryByRole("link", { name: "Dashboard", description: /waiting/ })).toBeNull()
  expect(
    await screen.findByRole("link", { name: "Threads", description: "In your Inbox" }),
  ).toBeTruthy()

  await call((client) => client.MarkTurnSeen({ threadId: thread.id, endedAt }))

  await waitFor(() =>
    expect(screen.queryByRole("link", { name: "Inbox", description: /waiting/ })).toBeNull(),
  )
  await waitFor(() => expect(screen.getByRole("link", { name: "Threads" }).textContent).toBe(""))
})

it("moves through a group with the arrow keys, Home and End, opening each item", async () => {
  const { user } = mount(leading([editingIssue, restartIssue], [editingThread]), "/inbox")

  const decisions = within(await screen.findByRole("listbox", { name: "Stopped on you" }))
  const first = await decisions.findByRole("option", { name: /Edit a Schedule's note/ })
  const last = await decisions.findByRole("option", { name: /Keep Schedules across a restart/ })
  await user.click(first)

  await user.keyboard("{ArrowDown}")
  expect(last.getAttribute("aria-selected")).toBe("true")
  expect(document.activeElement).toBe(last)
  expect(screen.getByRole("heading", { name: "Keep Schedules across a restart" })).toBeTruthy()

  await user.keyboard("{Home}")
  expect(first.getAttribute("aria-selected")).toBe("true")

  await user.keyboard("{End}")
  expect(last.getAttribute("aria-selected")).toBe("true")
})

it("opens an Issue's Lead at that Issue, even after its Lead pane was closed", async () => {
  const { user } = mount(leading([editingIssue], [editingThread]), `/threads/${desktopLead.id}`)

  await user.click(await screen.findByRole("button", { name: "Close Lead" }))
  await user.click(screen.getByRole("link", { name: "Inbox" }))

  const leads = await screen.findByRole("region", { name: "Stopped on you" })
  await user.click(within(leads).getByRole("option", { name: /Edit a Schedule's note/ }))

  const detail = articleOf("Edit a Schedule's note")
  expect(within(detail).getByText(editingIssue.description)).toBeTruthy()
  expect(
    await within(detail).findByRole("link", { name: `${editingThread.name}, Finished` }),
  ).toBeTruthy()

  await user.click(within(detail).getByRole("button", { name: "Open Desktop at this Issue" }))

  await waitFor(() => expect(window.location.hash).toBe(`#/threads/${desktopLead.id}`))
  const pane = await screen.findByRole("tabpanel", { name: "Lead" })
  expect(
    await within(pane).findByRole("article", {
      name: "Issue 2: Edit a Schedule's note",
    }),
  ).toBeTruthy()
})

it("merges the PR a Lead asks to merge from its Issue's row, at the Revision the Lead read", async () => {
  const merges: Array<HeldCall<"MergePullRequest">> = []

  const { user } = mount(
    combined(askingToMerge(askedRevision.head), { handlers: { MergePullRequest: hold(merges) } }),
    "/inbox",
  )

  const waiting = within(await screen.findByRole("listbox", { name: "Waiting on you" }))
  await user.click(waiting.getByRole("option", { name: /Keep Schedules across a restart/ }))
  const detail = within(articleOf("Keep Schedules across a restart"))
  const asked = within(await detail.findByRole("region", { name: "Pull request to merge" }))
  expect(asked.getByText("octo-org/glass#8357 at a1b2c3d")).toBeTruthy()
  expect(asked.getByText("Checks passing")).toBeTruthy()

  await waitFor(() =>
    expect(detail.getByRole("button", { name: "Merge" }).hasAttribute("disabled")).toBe(false),
  )
  await user.click(detail.getByRole("button", { name: "Merge" }))
  await screen.findByText("Nothing needs you right now.", { selector: "article *" })
  expect(screen.queryByRole("option", { name: /Keep Schedules/ })).toBeNull()
  expect(screen.getByRole("heading", { name: /^Inbox/ }).textContent).not.toContain("1")

  const held = await next(merges)
  expect(held.payload.revision).toEqual(askedRevision)
  expect(screen.queryByRole("listitem", { name: "Merged #8357" })).toBeNull()
  held.proceed()
  expect(await findToast("Merged #8357")).toBeTruthy()
})

it("brings a refused merge back to the Inbox, selected", async () => {
  const merges: Array<HeldCall<"MergePullRequest">> = []

  const { user } = mount(
    combined(
      askingToMerge(askedRevision.head),
      { seed: seedIssues([editingIssue]) },
      { handlers: { MergePullRequest: hold(merges) } },
    ),
    "/inbox",
  )

  await user.click(await screen.findByRole("option", { name: /Keep Schedules/ }))
  const asking = within(articleOf("Keep Schedules across a restart"))
  await waitFor(() =>
    expect(asking.getByRole("button", { name: "Merge" }).hasAttribute("disabled")).toBe(false),
  )
  await user.click(asking.getByRole("button", { name: "Merge" }))
  expect(articleOf("Edit a Schedule's note")).toBeTruthy()

  const merge = await next(merges)
  merge.answer(Effect.fail(new StaleRevision()))
  await screen.findByRole("option", { name: /Keep Schedules/, selected: true })
  expect(await findToast("The pull request has new commits (#8357)")).toBeTruthy()
})

const reportOf = async (head: string, report: Report | null) => {
  mount(
    combined(
      failedTurn(thread, ago({ minutes: 2 })),
      reported(thread, { commit: head, changed: true }, report),
    ),
    "/inbox",
  )
  await screen.findByRole("heading", { name: thread.name })

  return within(await within(articleOf(thread.name)).findByRole("region", { name: "Report" }))
}

it("leads a failed Thread's Report with what changed, then what it did not check, and marks it outdated once the branch moved on", async () => {
  const report = await reportOf(
    "f00ba12345",
    greetingReport([{ claim: "Names with accents.", why: "No test data has one." }]),
  )

  const heading = report.getByRole("heading")
  expect(heading.textContent).toBe("1 thing not checked")
  expect(
    report.getByText("The greeting names the user.").compareDocumentPosition(heading) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy()
  expect(report.getByText("Outdated: written before the branch's latest commits.")).toBeTruthy()
  expect(report.getByRole("list", { name: "Not checked" }).textContent).toBe(
    "Names with accents.No test data has one.",
  )
  expect(report.getByText(/^Report at/).textContent).toBe("Report at a1b2c3d · 3m")
})

it("folds away what the agent checked until you open it", async () => {
  const report = await reportOf("a1b2c3d4e5", greetingReport([]))

  expect(report.getByRole("heading").textContent).toBe("No gaps flagged")
  expect(report.queryByRole("list", { name: "Not checked" })).toBeNull()
  expect(report.queryByText(/Outdated/)).toBeNull()
  expect(report.queryByRole("list", { name: "Checked" })).toBeNull()

  await userEvent.click(report.getByRole("button", { name: "What the agent checked (1)" }))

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
      failedTurn(thread, ago({ minutes: 2 })),
      reported(thread, { commit: "a1b2c3d4e5", changed: false }, null),
    ),
    "/inbox",
  )
  await screen.findByRole("heading", { name: thread.name })
  expect(within(articleOf(thread.name)).queryByRole("region", { name: "Report" })).toBeNull()
})

const restartWorker = new Thread({
  ...threadFields,
  id: "restart-1",
  name: "agent/keep-schedules",
  checkout: {
    ...threadFields.checkout,
    repository: new FollowedRepository({ owner: "octo-org", repo: "glass" }),
  },
  branch: "agent/8357",
  startedBy: serverLead.id,
  issue: 1,
})

it("shows the Report of the Thread whose PR a Lead asks to merge in the same card as the PR", async () => {
  const worker = restartWorker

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

it("backs a merge ask with each check that ran and says when the Report is for another commit", async () => {
  const { user } = mount(
    combined(
      askingToMerge(
        askedRevision.head,
        [restartWorker],
        [
          { kind: "CheckRun", name: "unit tests", status: "COMPLETED", conclusion: "SUCCESS" },
          { kind: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "FAILURE" },
        ],
      ),
      reported(
        restartWorker,
        { commit: askedRevision.head, changed: true },
        greetingReport([], "0dd0dd0dd0"),
      ),
    ),
    "/inbox",
  )

  await user.click(await screen.findByRole("option", { name: /Keep Schedules across a restart/ }))
  const detail = within(articleOf("Keep Schedules across a restart"))
  const asked = within(await detail.findByRole("region", { name: "Pull request to merge" }))

  const checks = within(await asked.findByRole("region", { name: "Checks that ran" }))
  expect(checks.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    "lint",
    "unit tests",
  ])
  expect(checks.getByLabelText("Failed")).toBeTruthy()

  const report = within(await asked.findByRole("region", { name: "Report" }))
  expect(report.getByRole("heading").textContent).toBe("Report is for another commit")
  expect(report.getByText(/the commit you'd merge/).textContent).toBe(
    "Written at 0dd0dd0, not at a1b2c3d, the commit you'd merge.",
  )
})
