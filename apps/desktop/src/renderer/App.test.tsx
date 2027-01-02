// @vitest-environment happy-dom
import {
  type HarnessVersions,
  UpgradeIdle,
  ACTIVITY_PAGE_SIZE,
  ActivityPage,
  LoggedActivity,
  ActivityPullRequest,
  AgentModels,
  AgentReviewFinishedEvent,
  AgentReviewSubject,
  LoggedEvent,
  NeedsYouGlobalChat,
  NeedsYouLeadQuestion,
  type NeedsYouItems,
  NeedsYouThread,
  PullRequestOpened,
  PullRequestRef,
  ReplySent,
  Revision,
  SettingsError,
  TextPart,
  ThreadStarted,
  TurnDone,
  Update,
} from "@glass/contracts"
import { cleanup, screen, waitFor, within } from "@testing-library/react"
import { DateTime, Effect, SubscriptionRef } from "effect"
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test"
import { RECENT_TURNS } from "../../../server/test/desktopTests"
import { openReview } from "../../test/finishReview"
import { thread, threadFields, turnEvents } from "../../test/thread"
import { usableHarnesses } from "../../test/threadApp"
import { base, diff } from "../../test/pullRequests"
import {
  FakeGitHub,
  hold,
  next,
  run,
  seedActivity,
  seedGlobalChatSession,
  seedTranscript,
  type TestBackend,
  recording,
  type HeldCall,
} from "../../test/testBackend"
import { hunks } from "../../test/workspace"
import { mountApp } from "../../test/app"

const pullRequest = new PullRequestRef({ owner: "octo-org", repo: "glass", number: 42 })

const seedPullRequest = Effect.map(FakeGitHub, (github) =>
  github.seedPullRequest({
    owner: pullRequest.owner,
    repo: pullRequest.repo,
    number: pullRequest.number,
    title: "Greet the world",
    base: base("base000", ["greet.ts"]),
    ...diff("head001", ["greet.ts"]),
    pendingReview: {
      drafts: [
        { path: "greet.ts", line: 2, side: "RIGHT", diffHunk: hunks, body: "Private feedback" },
      ],
    },
  }),
)

const mount = (backend: TestBackend = {}) => mountApp(backend)

beforeEach(() => {
  window.history.replaceState(null, "", "#/reviews?list=needs-review")
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  window.history.replaceState(null, "", "#/")
  localStorage.removeItem("glass.railResourceUsage")
})

const followed = () =>
  screen.findByRole("region", { name: "Followed repositories and Local checkouts" })

type Follow = HeldCall<"FollowRepository">

it("opens Keyboard shortcuts from the rail's Command menu and returns focus on Escape", async () => {
  const { user } = mount()
  const opener = await screen.findByRole("button", { name: "Command menu" })
  await user.click(opener)
  const search = await screen.findByRole("combobox", { name: "Search actions, or paste a PR" })
  await user.type(search, "shortcuts")
  await user.click(await screen.findByRole("option", { name: /Keyboard shortcuts/ }))

  const shortcuts = await screen.findByRole("textbox", { name: "Search keyboard shortcuts" })
  await waitFor(() => expect(document.activeElement).toBe(shortcuts))
  await user.keyboard("{Escape}")
  await waitFor(() => expect(document.activeElement).toBe(opener))
})

it("turns Tours for the Review queue on from Settings, and back off if saving fails", async () => {
  const saves: Array<HeldCall<"SetReviewQueueWork">> = []
  const { user } = mount({ handlers: { SetReviewQueueWork: hold(saves) } })
  await user.click(await screen.findByRole("link", { name: "Settings" }))
  await user.click(await screen.findByRole("link", { name: "Tours" }))
  const tours = within(await screen.findByRole("region", { name: "Tours" }))

  const toggle = await waitFor(() => {
    const loaded = tours.getByRole("switch", { name: "Tours for the Review queue" })
    expect(loaded.getAttribute("aria-disabled")).toBeNull()

    return loaded
  })

  await user.click(toggle)
  expect(toggle.getAttribute("aria-checked")).toBe("true")
  const saving = await next(saves)
  expect(saving.payload).toEqual({ feature: "tours", enabled: true })
  saving.answer(Effect.fail(new SettingsError({ message: "Couldn't save settings." })))

  await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"))
  expect(tours.getByRole("alert").textContent).toContain("Couldn't save settings.")
})

it("shows pending saves and actionable errors without claiming failed changes were saved", async () => {
  const follows: Array<Follow> = []

  const unfollows: Array<HeldCall<"UnfollowRepository">> = []

  const { user } = mount({
    handlers: { FollowRepository: hold(follows), UnfollowRepository: hold(unfollows) },
  })

  await user.click(await screen.findByRole("link", { name: "Follow repositories" }))
  const repositories = await followed()
  const input = await within(repositories).findByRole("textbox", { name: "Follow a repository" })
  await user.type(input, "invalid")
  await user.keyboard("{Enter}")
  const invalid = await next(follows)
  expect(invalid.payload.input).toBe("invalid")
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Following…" }).disabled).toBe(true)
  invalid.proceed()
  expect((await within(repositories).findByRole("alert")).textContent).toContain("Enter owner/repo")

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
  expect((await within(repositories).findByRole("alert")).textContent).toContain(
    "Check that the directory is writable",
  )
  expect(screen.queryByRole("button", { name: "Unfollow octo-org/glass" })).toBeNull()
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Follow a repository" }).value).toBe(
    "https://github.com/octo-org/glass",
  )

  await user.click(screen.getByRole("button", { name: "Follow" }))
  ;(await next(follows)).proceed()
  const unfollow = await screen.findByRole("button", { name: "Unfollow octo-org/glass" })
  await user.click(input)
  await user.tab()
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Choose folder for octo-org/glass" }),
  )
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
  expect((await within(repositories).findByRole("alert")).textContent).toContain("Check free space")
  expect(screen.getByRole("button", { name: "Unfollow octo-org/glass" }).textContent).toBe(
    "Unfollow",
  )
})

it("distinguishes configuration loading and failure from an empty configuration and supports Retry", async () => {
  const reads: Array<HeldCall<"ListFollowedRepositories">> = []

  const { user } = mount({ handlers: { ListFollowedRepositories: hold(reads) } })
  await user.click(await screen.findByRole("link", { name: "Settings" }))
  const first = await next(reads)
  const settings = await screen.findByRole("main", { name: "Settings" })

  const repositories = within(settings).getByRole("region", {
    name: "Followed repositories and Local checkouts",
  })

  expect(within(repositories).getByRole("status").textContent).toBe("Loading repositories…")
  expect(screen.queryByText("No followed repositories yet.")).toBeNull()
  first.answer(
    Effect.fail(
      new SettingsError({
        message: "Couldn't read configuration. Check file permissions and retry.",
      }),
    ),
  )
  expect((await within(repositories).findByRole("alert")).textContent).toContain(
    "Check file permissions",
  )
  await user.click(within(repositories).getByRole("button", { name: "Retry" }))
  ;(await next(reads)).proceed()
  await within(settings).findByText("No followed repositories yet.")
})

it("shows settings an agent changes while Settings is open, keeping text the user is typing", async () => {
  const { call, user } = mount()
  const openSection = async (name: string) => user.click(await screen.findByRole("link", { name }))

  await openSection("Settings")

  const input = await within(await followed()).findByRole("textbox", {
    name: "Follow a repository",
  })

  await user.type(input, "octo-org/unfin")

  await call((client) =>
    Effect.gen(function* () {
      yield* client.SetReviewPrompt({ prompt: "Look only at naming." })
      yield* client.SetReviewQueueWork({ feature: "tours", enabled: true })
      yield* client.SetEngineSettings({
        feature: "tours",
        engineSettings: { harness: "codex", model: null, effort: null },
      })
      yield* client.FollowRepository({ input: "octo-org/glass" })
    }),
  )

  await screen.findByRole("button", { name: "Unfollow octo-org/glass" })
  expect(input).toHaveProperty("value", "octo-org/unfin")

  await openSection("Tours")
  const tours = within(await screen.findByRole("region", { name: "Tours" }))
  await waitFor(() =>
    expect(
      tours
        .getByRole("switch", { name: "Tours for the Review queue" })
        .getAttribute("aria-checked"),
    ).toBe("true"),
  )
  await tours.findByRole("button", { name: /^Codex/ })

  await openSection("Agent reviews")
  const prompt = await screen.findByRole("textbox", { name: "Review prompt" })
  await waitFor(() => expect(prompt).toHaveProperty("value", "Look only at naming."))
  await user.type(prompt, " And typos")
  await call((client) =>
    Effect.gen(function* () {
      yield* client.SetReviewPrompt({ prompt: "Look only at tests." })
      yield* client.SetReviewQueueWork({ feature: "agentReviews", enabled: true })
    }),
  )
  await waitFor(() =>
    expect(
      screen
        .getByRole("switch", { name: "Agent reviews for the Review queue" })
        .getAttribute("aria-checked"),
    ).toBe("true"),
  )
  expect(prompt).toHaveProperty("value", "Look only at naming. And typos")
})

const foundSettings = () => screen.getAllByRole("option").map((option) => option.textContent)

const reviewQueueSettingTaken = () =>
  waitFor(() => {
    const setting = screen.getByRole("switch", { name: "Agent reviews for the Review queue" })
    expect(document.activeElement).toBe(setting.closest("[data-sought]"))
  })

it("finds a setting by its name, and takes you to it", async () => {
  const { user } = mount()
  await user.click(await screen.findByRole("link", { name: "Settings" }))
  const search = await screen.findByRole("combobox", { name: "Search settings" })

  await user.type(search, "setup command")
  expect(foundSettings()).toEqual(["Followed repositories and Local checkoutsRepositories"])
  await user.clear(search)
  await user.type(search, "for queue")
  expect(foundSettings()).toEqual([
    "Tours for the Review queueTours",
    "Agent reviews for the Review queueAgent reviews",
  ])

  await user.keyboard("{ArrowDown}{Enter}")
  await reviewQueueSettingTaken()

  await user.click(screen.getByRole("option", { name: /^Agent reviews for the Review queue/ }))
  await reviewQueueSettingTaken()

  await user.click(search)
  expect(document.querySelector("[data-sought]")).toBeNull()
  await user.keyboard("{Escape}")
  expect(
    within(screen.getByRole("navigation", { name: "Settings sections" })).getAllByRole("link"),
  ).toHaveLength(8)
})

it("saves the setting being typed when a search result opens another section", async () => {
  const saves: Array<HeldCall<"SetWorktreesFolder">> = []
  const { user } = mount({ handlers: { SetWorktreesFolder: hold(saves) } })
  await user.click(await screen.findByRole("link", { name: "Settings" }))
  await user.type(await screen.findByRole("combobox", { name: "Search settings" }), "theme")
  await user.type(await screen.findByRole("textbox", { name: "Worktrees folder" }), "/fast")
  await user.click(screen.getByRole("option", { name: /^Theme/ }))
  expect((await next(saves)).payload.folder).toBe("/fast")
  await screen.findByRole("radio", { name: "Charcoal" })
})

it("says a change was saved only once it is", async () => {
  const saves: Array<HeldCall<"SetWorktreesFolder">> = []
  const { user } = mount({ handlers: { SetWorktreesFolder: hold(saves) } })
  await user.click(await screen.findByRole("link", { name: "Settings" }))
  await user.type(await screen.findByRole("textbox", { name: "Worktrees folder" }), "/fast{Enter}")
  const save = await next(saves)
  expect(screen.queryByText("Saved")).toBeNull()
  save.answer(Effect.succeed("/fast"))
  await screen.findByText("Saved")
})

it("still shows a change that couldn't be saved after opening another section", async () => {
  const saves: Array<HeldCall<"SetWorktreesFolder">> = []
  const { user } = mount({ handlers: { SetWorktreesFolder: hold(saves) } })
  await user.click(await screen.findByRole("link", { name: "Settings" }))
  await user.type(await screen.findByRole("textbox", { name: "Worktrees folder" }), "fast")
  await user.click(screen.getByRole("link", { name: "Appearance" }))
  const save = await next(saves)
  await screen.findByRole("radio", { name: "Charcoal" })
  save.answer(Effect.fail(new SettingsError({ message: "Disk full." })))

  await user.click(screen.getByRole("link", { name: "Repositories" }))
  await screen.findByText("Disk full.", { exact: false })
  expect(screen.getByRole("textbox", { name: "Worktrees folder" })).toHaveProperty("value", "fast")
})

it("drops a Worktrees folder typed but never saved when a shortcut leaves Settings", async () => {
  const { user } = mount()
  await user.click(await screen.findByRole("link", { name: "Settings" }))
  await user.type(await screen.findByRole("textbox", { name: "Worktrees folder" }), "/fast")
  await user.keyboard("{Control>}1{/Control}")
  await screen.findByRole("main", { name: "Dashboard" })

  await user.click(screen.getByRole("link", { name: "Settings" }))
  expect(await screen.findByRole("textbox", { name: "Worktrees folder" })).toHaveProperty(
    "value",
    "",
  )
})

it("jumps between rail areas with Mod and the area's number, even while typing", async () => {
  const { user } = mount()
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
  const follows: Array<Follow> = []

  const { user } = mount({ handlers: { FollowRepository: hold(follows) } })
  await user.click(await screen.findByRole("link", { name: "Follow repositories" }))
  await user.type(
    await screen.findByRole("textbox", { name: "Follow a repository" }),
    "octo-org/glass",
  )
  await user.keyboard("{Enter}")
  const follow = await next(follows)
  await user.click(screen.getByRole("link", { name: "Reviews" }))
  await user.click(screen.getByRole("link", { name: "Settings" }))
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Following…" }).disabled).toBe(true)
  follow.answer(Effect.fail(new SettingsError({ message: "Check free space and retry." })))
  expect((await within(await followed()).findByRole("alert")).textContent).toContain(
    "Check free space",
  )
  await user.click(screen.getByRole("link", { name: "Reviews" }))
  await user.click(screen.getByRole("link", { name: "Settings" }))
  expect(within(await followed()).getByRole("alert").textContent).toContain("Check free space")
})

it("keeps the active PR workspace, Revision, and unpublished feedback when its repository is unfollowed", async () => {
  const { user } = mount({
    seed: seedPullRequest,
    setup: (client) => client.FollowRepository({ input: "octo-org/glass" }),
  })

  await user.type(
    await screen.findByRole("textbox", { name: "Open a PR" }),
    "https://github.com/octo-org/glass/pull/42",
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

const recorded = new ActivityPullRequest({
  ref: pullRequest,
  title: "Greet the world",
  revision: new Revision({ base: "base000", head: "head001" }),
})

const startedThread = (message: string) =>
  ThreadStarted.make({
    threadId: thread.id,
    name: thread.name,
    repository: threadFields.checkout.repository,
    machine: thread.place._tag,
    harness: thread.harness,
    message,
  })

it("leads Thread Activity with the message and falls back to the event for an empty message", async () => {
  const { user } = mount({
    seed: Effect.andThen(
      seedActivity(new Date(), startedThread("   ")),
      seedActivity(new Date(), startedThread("Check the health endpoint")),
    ),
  })

  await user.click(await screen.findByRole("link", { name: "Activity" }))
  const today = await screen.findByRole("region", { name: "Today" })
  const [withMessage, blank] = within(today).getAllByRole("listitem")
  expect(withMessage?.textContent).toMatch(/^Check the health endpoint/)
  expect(withMessage?.textContent).toContain("Started Thread")
  expect(blank?.textContent).toMatch(/^Started Thread/)

  for (const row of [withMessage, blank]) {
    expect(row?.textContent).toContain("glass-demo/greeter on Local")
    expect(row?.textContent).toContain(thread.name)
  }
})

it("lists Activity by day, pages older Activity, and keeps the log on return", async () => {
  const requests: Array<{ limit: number; beforeId?: number }> = []

  const reply = ReplySent.make({ pullRequest: recorded, reviewThreadId: "PRRT_1", body: "Done." })

  const { user } = mount({
    seed: Effect.andThen(
      seedActivity(
        new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
        PullRequestOpened.make({ pullRequest: recorded }),
      ),
      Effect.forEach(Array.from({ length: ACTIVITY_PAGE_SIZE }), () =>
        seedActivity(new Date(), reply),
      ),
    ),
    handlers: { ListActivity: recording(requests) },
  })

  await user.click(await screen.findByRole("link", { name: "Activity" }))
  const today = await screen.findByRole("region", { name: "Today" })
  const replies = within(today).getAllByRole("listitem")
  expect(replies).toHaveLength(ACTIVITY_PAGE_SIZE)
  expect(replies[0]!.textContent).toContain("Replied")
  expect(replies[0]!.textContent).toContain("Done.")
  expect(screen.queryByText("Opened")).toBeNull()

  await user.click(screen.getByRole("button", { name: "Load more" }))
  await screen.findByText("Opened")
  expect(requests).toEqual([
    { limit: ACTIVITY_PAGE_SIZE },
    { limit: ACTIVITY_PAGE_SIZE, beforeId: 2 },
  ])
  expect(screen.queryByRole("button", { name: "Load more" })).toBeNull()

  await user.click(screen.getByRole("link", { name: "Reviews" }))
  await user.click(await screen.findByRole("link", { name: "Activity" }))
  await screen.findByText("Opened")
  expect(requests).toHaveLength(2)

  await user.click(screen.getByRole("button", { name: "Refresh" }))
  await waitFor(() =>
    expect(requests).toEqual([
      { limit: ACTIVITY_PAGE_SIZE },
      { limit: ACTIVITY_PAGE_SIZE, beforeId: 2 },
      { limit: ACTIVITY_PAGE_SIZE },
      { limit: ACTIVITY_PAGE_SIZE, beforeId: 2 },
    ]),
  )
})

it("starts from the newest page when the Activity viewer changes", async () => {
  const requests: Array<number | undefined> = []
  let viewer = "alice"

  const { user } = mount({
    handlers: {
      ListActivity: ({ beforeId }) => {
        requests.push(beforeId)

        const activity = ReplySent.make({
          pullRequest: recorded,
          reviewThreadId: "PRRT_1",
          body: viewer,
        })

        return Effect.succeed(
          new ActivityPage({
            viewer,
            activities: [new LoggedActivity({ id: 5, occurredAt: DateTime.nowUnsafe(), activity })],
            nextBeforeId: 5,
          }),
        )
      },
    },
  })

  await user.click(await screen.findByRole("link", { name: "Activity" }))
  await screen.findByText("alice")
  viewer = "bob"
  await user.click(screen.getByRole("button", { name: "Load more" }))
  await screen.findByText("bob")
  expect(screen.queryByText("alice")).toBeNull()
  viewer = "Bob"
  await user.click(screen.getByRole("button", { name: "Refresh" }))
  await screen.findByText("Bob")
  expect(requests).toEqual([undefined, 5, undefined, undefined])
})

const noModels = () => usableHarnesses(() => new AgentModels({ defaultModel: null, models: [] }))

const seedSession = (
  id: string,
  {
    startedAt,
    endedAt,
  }: { readonly startedAt: DateTime.Utc; readonly endedAt: DateTime.Utc | null },
  turns: ReadonlyArray<Parameters<typeof turnEvents>[0]>,
) =>
  Effect.andThen(
    seedGlobalChatSession(id, { startedAt, endedAt }),
    seedTranscript(id, turns.flatMap(turnEvents)),
  )

it("starts the Global chat fresh once confirmed and reads an earlier Session", async () => {
  const at = DateTime.makeUnsafe("2026-11-05T12:00:00Z")

  const pastTurn = (id: string, reply: string) => ({
    id,
    message: "Old question",
    context: null,
    sentAt: at,
    ended: { at, ending: TurnDone.make({}) },
    parts: [TextPart.make({ text: reply })],
  })

  const { user } = mount({
    seed: seedSession("past-1", { startedAt: at, endedAt: at }, [
      pastTurn("turn-0", "Older reply"),
      ...Array.from({ length: RECENT_TURNS - 1 }, (_, index) =>
        pastTurn(`turn-${index + 1}`, `Reply ${index + 1}`),
      ),
      pastTurn(`turn-${RECENT_TURNS}`, "Old reply"),
    ]),
    handlers: { WatchHarnesses: noModels },
  })

  await user.click(await screen.findByRole("button", { name: "Global chat" }))
  const chat = await screen.findByRole("dialog", { name: "Global chat" })

  const startFresh = within(chat).getByRole("button", { name: "Start fresh" })
  await waitFor(() => expect(startFresh.hasAttribute("data-disabled")).toBe(false))
  await user.click(startFresh)
  const confirm = await screen.findByRole("alertdialog", { name: "Start fresh?" })
  await user.click(within(confirm).getByRole("button", { name: "Start fresh" }))

  await user.click(within(chat).getByRole("button", { name: "Earlier Sessions" }))
  const past = await screen.findByRole("dialog", { name: "Earlier Sessions" })
  await waitFor(() => expect(within(past).getAllByRole("listitem")).toHaveLength(2))
  await user.click(within(within(past).getAllByRole("listitem").at(-1)!).getByRole("button"))

  await screen.findByText("Old reply")
  expect(screen.queryByText("Older reply")).toBeNull()
  expect(within(chat).queryByRole("textbox")).toBeNull()

  await user.click(await screen.findByRole("button", { name: "Show earlier Turns" }))
  await screen.findByText("Older reply")
  expect(screen.queryByRole("button", { name: "Show earlier Turns" })).toBeNull()
})

it("marks the rail while a Global chat reply is unseen, and still shows an Update it got before as from Glass", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true)
  const at = DateTime.makeUnsafe("2026-11-05T12:00:00Z")
  const ended = { at, ending: TurnDone.make({}) }
  const seen: Array<{ endedAt: DateTime.Utc }> = []

  const { user } = mount({
    seed: seedSession("current-1", { startedAt: at, endedAt: null }, [
      {
        id: "report-1",
        message: "",
        context: Update.make({
          subscriptions: [
            {
              subscriptionId: "review-42",
              subject: AgentReviewSubject.make({ pullRequest }),
              note: "Review #42",
              events: [
                new LoggedEvent({
                  id: 1,
                  source: "glass",
                  occurredAt: at,
                  event: AgentReviewFinishedEvent.make({ pullRequest, writtenAt: at }),
                }),
              ],
            },
          ],
        }),
        sentAt: at,
        ended,
        parts: [TextPart.make({ text: "The review on #42 is in." })],
      },
    ]),
    handlers: { WatchHarnesses: noModels, MarkGlobalTurnSeen: recording(seen) },
  })

  const rail = await screen.findByRole("button", { name: /Global chat/ })
  await within(rail).findByText("Unread reply")

  await user.click(rail)

  const chat = await screen.findByRole("dialog", { name: "Global chat" })
  await within(chat).findByText("The review on #42 is in.")
  expect(within(chat).getByRole("list", { name: "Update from Glass" })).toBeTruthy()
  expect(within(chat).getByText("Agent review on octo-org/glass#42: finished")).toBeTruthy()
  await waitFor(() => expect(within(rail).queryByText("Unread reply")).toBeNull())
  expect(seen.map(({ endedAt }) => DateTime.formatIso(endedAt))).toEqual([DateTime.formatIso(at)])
})

it("dots Threads while a Thread, or a Lead about one, needs you, and the closed Global chat while it waits on you", async () => {
  const at = DateTime.makeUnsafe("2026-11-05T12:00:00Z")

  const failed = NeedsYouThread.make({ thread, requests: [], since: at })

  const asked = NeedsYouLeadQuestion.make({
    leadId: "lead-1",
    id: "agent-2",
    name: "Edit a Schedule's note",
    question: { decision: { questions: [{ ask: "Keep the note?" }] }, askedAt: at },
  })

  const needsYou = await run(SubscriptionRef.make<NeedsYouItems>([failed]))

  const { user } = mount({
    handlers: {
      WatchHarnesses: noModels,
      WatchNeedsYou: () => SubscriptionRef.changes(needsYou),
    },
  })

  const dotted = { name: "Threads", description: "Needs you" }
  await screen.findByRole("link", dotted)
  expect(screen.getByRole("link", { name: "Inbox" }).textContent).toBe("")

  await run(SubscriptionRef.set(needsYou, []))
  await waitFor(() => expect(screen.queryByRole("link", dotted)).toBeNull())

  await run(SubscriptionRef.set(needsYou, [asked]))
  await screen.findByRole("link", dotted)

  await run(SubscriptionRef.set(needsYou, [NeedsYouGlobalChat.make({})]))

  const chat = await screen.findByRole("button", {
    name: "Global chat",
    description: "Waiting on you",
  })

  expect(screen.queryByRole("link", dotted)).toBeNull()

  await user.click(chat)
  await waitFor(() => expect(within(chat).queryByText("Waiting on you")).toBeNull())
})

const piVersion = (installed: string): HarnessVersions => ({
  pi: { installed, latest: "1.12.0", upgrade: UpgradeIdle.make({}) },
})

it("dots Settings in the rail while an Agent harness is outdated, and opens it there", async () => {
  const versions = await run(SubscriptionRef.make(piVersion("1.9.0")))

  const { user } = mount({
    handlers: {
      WatchHarnesses: noModels,
      WatchHarnessVersions: () => SubscriptionRef.changes(versions),
    },
  })

  const dotted = { name: "Settings", description: "Agent harness upgrade available" }
  await user.click(await screen.findByRole("link", dotted))
  await screen.findByRole("region", { name: "Agent harnesses" })

  await run(SubscriptionRef.set(versions, piVersion("1.12.0")))
  await waitFor(() => expect(screen.queryByRole("link", dotted)).toBeNull())
})
