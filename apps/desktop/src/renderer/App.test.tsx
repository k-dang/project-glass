// @vitest-environment happy-dom
import {
  AgentModels,
  AgentReviewFinishedEvent,
  AgentReviewSubject,
  LoggedEvent,
  defaultReviewPrompt,
  TextPart,
  TranscriptSnapshot,
  type TranscriptUpdate,
  EarlierTurns,
  TurnDone,
  Update,
  type Activity,
  ActivityPage,
  ActivityPullRequest,
  Draft,
  FollowedRepository,
  GitHubConnection,
  InvalidRepositoryInput,
  LinePlace,
  LoggedActivity,
  PullRequest,
  PullRequestOpened,
  PullRequestRef,
  ReplySent,
  PullRequestWorkspace,
  SettingsError,
  Revision,
  type EngineFeature,
  type EngineSettings,
} from "@glass/contracts"
import { cleanup, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { DateTime, Effect, Queue, Stream } from "effect"
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test"
import { ACTIVITY_PAGE_SIZE } from "./ActivityLogPage"
import { App } from "./App"
import { backendLayerAtom } from "./backend"
import { openReview } from "../../test/finishReview"
import { type Held, hold, next, testLayer } from "../../test/testBackend"
import { viewer } from "../../test/workspace"
import { RegistryProvider } from "../../test/registry"

const workspace = new PullRequestWorkspace({
  viewer,
  pullRequest: new PullRequest({
    id: "PR_1",
    ref: new PullRequestRef({ owner: "octo-org", repo: "glass", number: 42 }),
    url: "https://github.com/octo-org/glass/pull/42",
    title: "Greet the world",
    author: "hubot",
    baseBranch: "main",
    headBranch: "greeting",
    state: "open",
    descriptionHtml: "",
    descriptionReactions: [],
    viewerIsAuthor: false,
    approval: null,
    reviewers: [],
    checks: [],
    mergeable: "mergeable",
    mergeAction: null,
    mergeUnderWay: null,
  }),
  revision: new Revision({ base: "base000", head: "head001" }),
  updatedAt: DateTime.makeUnsafe("2026-10-01T00:00:00Z"),
  files: [],
  viewedPaths: [],
  lineReviewThreads: [],
  outdatedReviewThreads: [],
  timeline: [],
  drafts: [
    new Draft({
      id: "D1",
      path: "greet.ts",
      place: LinePlace.make({ side: "new", line: 2 }),
      body: "Private feedback",
    }),
  ],
})

const tourSettings: EngineSettings = {
  harness: "claude-code",
  models: {
    "claude-code": "claude-sonnet-5-5",
    pi: { provider: "anthropic", modelId: "claude-sonnet-5-5" },
  },
}

const mount = (handlers: Parameters<typeof testLayer>[0]) => {
  const backend = testLayer({
    GetConnection: () =>
      Effect.succeed(new GitHubConnection({ login: "kevin", tokenSource: "gh" })),
    ListFollowedRepositories: () => Effect.succeed([]),
    GetEngineSettings: ({ feature }) =>
      Effect.succeed(feature === "tours" ? tourSettings : { ...tourSettings, harness: "pi" }),
    GetReviewPrompt: () => Effect.succeed(defaultReviewPrompt),
    ...handlers,
  })

  render(
    <RegistryProvider initialValues={[[backendLayerAtom, backend]]}>
      <App />
    </RegistryProvider>,
  )

  return userEvent.setup()
}

beforeEach(() => {
  window.history.replaceState(null, "", "#/reviews")
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  window.history.replaceState(null, "", "#/")
  localStorage.removeItem("glass.railResourceUsage")
})

it("turns Tours for the Queue on from Settings, and back off if saving fails", async () => {
  const saves: Array<Held<{ feature: EngineFeature; enabled: boolean }, void, SettingsError>> = []
  const user = mount({ SetQueueWork: hold(saves) })
  await user.click(await screen.findByRole("link", { name: "Follow repositories" }))
  const tours = within(await screen.findByRole("region", { name: "Tours" }))
  const toggle = tours.getByRole("switch", { name: "Tours for the Queue" })
  await waitFor(() => expect(toggle.getAttribute("aria-disabled")).toBeNull())

  await user.click(toggle)
  expect(toggle.getAttribute("aria-checked")).toBe("true")
  const saving = await next(saves)
  expect(saving.payload).toEqual({ feature: "tours", enabled: true })
  saving.answer(Effect.fail(new SettingsError({ message: "Couldn't save settings." })))

  await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"))
  expect(tours.getByRole("alert").textContent).toContain("Couldn't save settings.")
})

it("shows pending saves and actionable errors without claiming failed changes were saved", async () => {
  const repository = new FollowedRepository({ owner: "octo-org", repo: "glass" })

  const follows: Array<
    Held<
      { input: string },
      ReadonlyArray<FollowedRepository>,
      InvalidRepositoryInput | SettingsError
    >
  > = []

  const unfollows: Array<
    Held<{ repository: FollowedRepository }, ReadonlyArray<FollowedRepository>, SettingsError>
  > = []

  const user = mount({ FollowRepository: hold(follows), UnfollowRepository: hold(unfollows) })
  await user.click(await screen.findByRole("link", { name: "Follow repositories" }))
  const repositories = await screen.findByRole("region", { name: "Followed repositories" })
  const input = within(repositories).getByRole("textbox", { name: "Repository" })
  await user.type(input, "invalid")
  await user.keyboard("{Enter}")
  const invalid = await next(follows)
  expect(invalid.payload.input).toBe("invalid")
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Following…" }).disabled).toBe(true)
  expect(within(repositories).getByRole("status").textContent).toBe("Saving followed repositories…")
  invalid.answer(Effect.fail(new InvalidRepositoryInput({ input: "invalid" })))
  expect((await screen.findByRole("alert")).textContent).toContain("Enter owner/repo")
  expect(within(repositories).getByRole("status").textContent).toBe("")

  await user.clear(input)
  await user.type(input, "https://github.com/octo-org/glass")
  await user.keyboard("{Enter}")
  ;(await next(follows)).answer(
    Effect.fail(
      new SettingsError({
        message: "Check that the directory is writable, then retry.",
      }),
    ),
  )
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Check that the directory is writable",
  )
  expect(screen.queryByRole("button", { name: "Unfollow octo-org/glass" })).toBeNull()
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Repository" }).value).toBe(
    "https://github.com/octo-org/glass",
  )

  await user.click(screen.getByRole("button", { name: "Follow" }))
  ;(await next(follows)).answer(Effect.succeed([repository]))
  const unfollow = await screen.findByRole("button", { name: "Unfollow octo-org/glass" })
  await user.click(input)
  await user.tab()
  expect(document.activeElement).toBe(unfollow)
  await user.keyboard("{Enter}")
  const removal = await next(unfollows)
  expect(screen.getByRole("button", { name: "Unfollow octo-org/glass" }).textContent).toBe(
    "Unfollowing…",
  )
  removal.answer(
    Effect.fail(new SettingsError({ message: "Couldn't save. Check free space and retry." })),
  )
  expect((await screen.findByRole("alert")).textContent).toContain("Check free space")
  expect(screen.getByRole("button", { name: "Unfollow octo-org/glass" }).textContent).toBe(
    "Unfollow",
  )
})

it("distinguishes configuration loading and failure from an empty configuration and supports Retry", async () => {
  const reads: Array<Held<void, ReadonlyArray<FollowedRepository>, SettingsError>> = []

  const user = mount({ ListFollowedRepositories: hold(reads) })
  await user.click(await screen.findByRole("link", { name: "Settings" }))
  const first = await next(reads)
  const settings = await screen.findByRole("main", { name: "Settings" })
  const repositories = within(settings).getByRole("region", { name: "Followed repositories" })
  expect(within(repositories).getByRole("status").textContent).toBe(
    "Loading followed repositories…",
  )
  expect(screen.queryByText("No followed repositories yet.")).toBeNull()
  first.answer(
    Effect.fail(
      new SettingsError({
        message: "Couldn't read configuration. Check file permissions and retry.",
      }),
    ),
  )
  expect((await screen.findByRole("alert")).textContent).toContain("Check file permissions")
  await user.click(screen.getByRole("button", { name: "Retry" }))
  ;(await next(reads)).answer(Effect.succeed([]))
  await within(settings).findByText("No followed repositories yet.")
})

it("jumps between rail areas with Mod and the area's number, even while typing", async () => {
  const user = mount({})
  await user.type(await screen.findByRole("textbox", { name: "Open a PR" }), "octo")
  await user.keyboard("{Control>}4{/Control}")
  await waitFor(() =>
    expect(screen.getByRole("link", { name: "To-dos" }).getAttribute("aria-current")).toBe("page"),
  )
  await user.keyboard("{Meta>}2{/Meta}")
  await waitFor(() =>
    expect(screen.getByRole("link", { name: "Inbox" }).getAttribute("aria-current")).toBe("page"),
  )
})

it("preserves a pending follow and its failure when leaving and returning to Settings", async () => {
  const follows: Array<Held<{ input: string }, ReadonlyArray<FollowedRepository>, SettingsError>> =
    []

  const user = mount({ FollowRepository: hold(follows) })
  await user.click(await screen.findByRole("link", { name: "Follow repositories" }))
  await user.type(await screen.findByRole("textbox", { name: "Repository" }), "octo-org/glass")
  await user.keyboard("{Enter}")
  const follow = await next(follows)
  await user.click(screen.getByRole("link", { name: "Reviews" }))
  await user.click(screen.getByRole("link", { name: "Settings" }))
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Following…" }).disabled).toBe(true)
  follow.answer(Effect.fail(new SettingsError({ message: "Check free space and retry." })))
  expect((await screen.findByRole("alert")).textContent).toContain("Check free space")
  await user.click(screen.getByRole("link", { name: "Reviews" }))
  await user.click(screen.getByRole("link", { name: "Settings" }))
  expect(screen.getByRole("alert").textContent).toContain("Check free space")
})

it("keeps the active PR workspace, Revision, and unpublished feedback when its repository is unfollowed", async () => {
  const repository = new FollowedRepository({ owner: "octo-org", repo: "glass" })

  const user = mount({
    ListFollowedRepositories: () => Effect.succeed([repository]),
    UnfollowRepository: () => Effect.succeed([]),
    LoadPullRequest: () => Effect.succeed(workspace),
  })

  await user.type(
    await screen.findByRole("textbox", { name: "Open a PR" }),
    workspace.pullRequest.url,
  )
  await user.keyboard("{Enter}")

  await user.type(await openReview(user), "Keep this summary")
  await screen.findByText("Private feedback")
  await user.click(screen.getByRole("link", { name: "Settings" }))
  await user.click(await screen.findByRole("button", { name: "Unfollow octo-org/glass" }))
  await screen.findByText("No followed repositories yet.")
  await user.click(screen.getByRole("link", { name: "Reviews" }))
  expect((await openReview(user)).value).toBe("Keep this summary")
  await screen.findByText("head001")
  await screen.findByText("Private feedback")
  await screen.findByText("Saved privately")
})

const logged = (id: number, occurredAt: Date, activity: Activity) =>
  new LoggedActivity({ id, occurredAt: DateTime.fromDateUnsafe(occurredAt), activity })

const recorded = new ActivityPullRequest({
  ref: workspace.pullRequest.ref,
  title: workspace.pullRequest.title,
  revision: workspace.revision,
})

it("lists Activity by day, pages older Activity, and keeps the log on return", async () => {
  const limits: Array<number> = []

  const reply = logged(
    2,
    new Date(),
    ReplySent.make({ pullRequest: recorded, reviewThreadId: "PRRT_1", body: "Done." }),
  )

  const opened = logged(
    1,
    new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
    PullRequestOpened.make({ pullRequest: recorded }),
  )

  const user = mount({
    ListActivity: ({ limit }) => {
      limits.push(limit)

      return Effect.succeed(
        limit === ACTIVITY_PAGE_SIZE
          ? new ActivityPage({ activities: [reply], hasMore: true })
          : new ActivityPage({ activities: [reply, opened], hasMore: false }),
      )
    },
  })

  await user.click(await screen.findByRole("link", { name: "Activity" }))
  const today = await screen.findByRole("region", { name: "Today" })
  expect(within(today).getByRole("listitem").textContent).toContain("Replied")
  expect(within(today).getByRole("listitem").textContent).toContain("Done.")

  await user.click(screen.getByRole("button", { name: "Load more" }))
  await screen.findByText("Opened")
  expect(limits).toEqual([ACTIVITY_PAGE_SIZE, 2 * ACTIVITY_PAGE_SIZE])
  expect(screen.queryByRole("button", { name: "Load more" })).toBeNull()

  await user.click(screen.getByRole("link", { name: "Reviews" }))
  await user.click(await screen.findByRole("link", { name: "Activity" }))
  await screen.findByText("Opened")
  expect(limits).toEqual([ACTIVITY_PAGE_SIZE, 2 * ACTIVITY_PAGE_SIZE])

  await user.click(screen.getByRole("button", { name: "Refresh" }))
  await waitFor(() =>
    expect(limits).toEqual([ACTIVITY_PAGE_SIZE, 2 * ACTIVITY_PAGE_SIZE, 2 * ACTIVITY_PAGE_SIZE]),
  )
})

it("starts the Global chat fresh once confirmed and reads an earlier Session", async () => {
  const at = DateTime.makeUnsafe("2026-11-05T12:00:00Z")
  let started = 0
  const earlierPages = Effect.runSync(Queue.unbounded<TranscriptUpdate>())

  const pastTurn = (id: string, reply: string) => ({
    id,
    message: "Old question",
    images: [],
    context: null,
    feedback: [],
    sentAt: at,
    ended: { at, ending: TurnDone.make({}) },
    parts: [TextPart.make({ text: reply })],
  })

  const user = mount({
    ListAgentModels: () => Effect.succeed(new AgentModels({ defaultModel: null, models: [] })),
    StartGlobalChatFresh: () => Effect.sync(() => void started++),
    ListEndedGlobalChatSessions: () =>
      Effect.succeed([{ id: "past-1", startedAt: at, endedAt: at }]),
    WatchGlobalChatSession: () =>
      Stream.make(
        TranscriptSnapshot.make({
          turns: [pastTurn("turn-2", "Old reply")],
          earlierTurns: 1,
          queued: [],
          status: null,
          agentStatuses: [],
        }),
      ).pipe(Stream.concat(Stream.fromQueue(earlierPages))),
    LoadEarlierGlobalChatSessionTurns: ({ before }) =>
      Queue.offer(
        earlierPages,
        EarlierTurns.make({ before, turns: [pastTurn("turn-1", "Older reply")], earlierTurns: 0 }),
      ).pipe(Effect.asVoid),
  })

  await user.click(await screen.findByRole("button", { name: "Global chat" }))
  const chat = await screen.findByRole("dialog", { name: "Global chat" })

  await user.click(within(chat).getByRole("button", { name: "Start fresh" }))
  const confirm = await screen.findByRole("alertdialog", { name: "Start fresh?" })
  await user.click(within(confirm).getByRole("button", { name: "Start fresh" }))
  await waitFor(() => expect(started).toBe(1))

  await user.click(within(chat).getByRole("button", { name: "Earlier Sessions" }))
  const past = await screen.findByRole("dialog", { name: "Earlier Sessions" })
  await user.click(within(await within(past).findByRole("listitem")).getByRole("button"))

  await screen.findByText("Old reply")
  expect(screen.queryByRole("textbox")).toBeNull()

  await user.click(screen.getByRole("button", { name: "Show earlier Turns" }))
  await screen.findByText("Older reply")
  expect(screen.queryByRole("button", { name: "Show earlier Turns" })).toBeNull()
})

it("marks the rail while a Global chat reply is unseen, and shows an Update about started work as from Glass", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true)
  const at = DateTime.makeUnsafe("2026-11-05T12:00:00Z")
  const ended = { at, ending: TurnDone.make({}) }
  const seen: Array<string> = []

  const user = mount({
    ListAgentModels: () => Effect.succeed(new AgentModels({ defaultModel: null, models: [] })),
    WatchGlobalUnseen: () => Stream.make(ended),
    MarkGlobalTurnSeen: ({ endedAt }) =>
      Effect.sync(() => void seen.push(DateTime.formatIso(endedAt))),
    WatchGlobalTranscript: () =>
      Stream.make(
        TranscriptSnapshot.make({
          turns: [
            {
              id: "report-1",
              message: "",
              images: [],
              context: Update.make({
                subscriptions: [
                  {
                    subscriptionId: "review-42",
                    subject: AgentReviewSubject.make({ pullRequest: workspace.pullRequest.ref }),
                    note: "Review #42",
                    events: [
                      new LoggedEvent({
                        id: 1,
                        source: "glass",
                        occurredAt: at,
                        event: AgentReviewFinishedEvent.make({
                          pullRequest: workspace.pullRequest.ref,
                          writtenAt: at,
                        }),
                      }),
                    ],
                  },
                ],
              }),
              feedback: [],
              sentAt: at,
              ended,
              parts: [TextPart.make({ text: "The review on #42 is in." })],
            },
          ],
          queued: [],
          status: null,
        }),
      ),
  })

  const rail = await screen.findByRole("button", { name: /Global chat/ })
  await within(rail).findByText("Unread reply")

  await user.click(rail)

  const chat = await screen.findByRole("dialog", { name: "Global chat" })
  await within(chat).findByText("The review on #42 is in.")
  expect(within(chat).getByRole("list", { name: "Update from Glass" })).toBeTruthy()
  expect(within(chat).getByText("Agent review on octo-org/glass#42: finished")).toBeTruthy()
  expect(within(rail).queryByText("Unread reply")).toBeNull()
  await waitFor(() => expect(seen).toEqual([DateTime.formatIso(at)]))
})
