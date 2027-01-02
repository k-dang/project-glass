// @vitest-environment happy-dom
import {
  type ConnectionError,
  FollowedRepository,
  type GitHubConnection,
  GitHubUnavailable,
  type LatestPullRequestListings,
  NoCredentials,
  PullRequestNotFound,
  type PullRequestRef,
} from "@glass/contracts"
import { act, cleanup, screen, waitFor, within } from "@testing-library/react"
import { Effect, Stream } from "effect"
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity"
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test"
import type { FakePullRequest } from "../../../server/test/desktopTests"
import {
  confirmLeave,
  discardPromptAtom,
  openPullRequest,
  openWorkspaceAtom,
  reloadPullRequest,
  targetAtom,
} from "./reviewsArea"
import { refreshReviewQueueAtom, savedReviewQueueAtom, watchedReviewQueueAtom } from "./reviewQueue"
import { backendReachableAtom } from "./backend"
import { eventually } from "../../test/eventually"
import { openReview } from "../../test/finishReview"
import { ago, base, diff, known, type Known } from "../../test/pullRequests"
import {
  callBackend,
  type Client,
  combined,
  FakeGitHub,
  fakePullRequest,
  type Handlers,
  hold,
  next,
  passThrough,
  passThroughStream,
  seedFollowedRepositories,
  type TestBackend,
  testRegistry,
  VIEWER,
  recording,
  recordingStream,
  type HeldCall,
} from "../../test/testBackend"
import { hunks } from "../../test/workspace"
import { mountApp } from "../../test/app"

const glass = new FollowedRepository({ owner: "octo-org", repo: "glass" })

const effect = new FollowedRepository({ owner: "effect-ts", repo: "effect" })

const quiet = new FollowedRepository({ owner: "octo-org", repo: "quiet" })

const hours = 60 * 60 * 1000

const greet = known(glass, 42, "Greet the world")

const wave = known(glass, 43, "Wave at the world")

const myDraft = known(glass, 50, "Sketch the inbox")

const revisited = known(effect, 9, "Trim the scheduler")

const files = ["greet.ts", "wave.ts"]

type DraftSeed = NonNullable<
  Parameters<FakeGitHub["Service"]["seedPullRequest"]>[0]["pendingReview"]
>["drafts"][number]

const savedDraft: DraftSeed = {
  path: "greet.ts",
  line: 2,
  side: "RIGHT",
  diffHunk: hunks,
  body: "Private feedback",
}

const at = ({ ref, title }: Known) => ({
  owner: ref.owner,
  repo: ref.repo,
  number: ref.number,
  title,
})

interface Seed {
  readonly drafts?: ReadonlyArray<DraftSeed> | undefined
  readonly reviewThread?: boolean | undefined
  readonly following?: ReadonlyArray<FollowedRepository> | undefined
}

const seedGitHub = ({ drafts = [], reviewThread = false }: Seed) =>
  Effect.map(FakeGitHub, (github) => {
    const requested = { requestedReviewers: [VIEWER.login] }

    const greeting = github.seedPullRequest({
      ...at(greet),
      ...requested,
      checks: "SUCCESS",
      updatedAt: ago(2 * hours + 60_000),
      base: base("base000", files),
      ...diff("head001", files),
      ...(drafts.length > 0 && { pendingReview: { drafts } }),
    })

    github.seedPullRequest({
      ...at(wave),
      ...requested,
      author: "mona",
      checks: "FAILURE",
      updatedAt: ago(2 * hours),
      base: base("base000"),
      ...diff("head002"),
    })

    github.seedPullRequest({
      ...at(known(effect, 7, "Speed up fibers")),
      ...requested,
      updatedAt: ago(3 * 24 * hours),
      base: base("base000"),
      ...diff("head007"),
    })

    github.seedPullRequest({
      ...at(myDraft),
      author: VIEWER.login,
      isDraft: true,
      base: base("base000"),
      ...diff("head050"),
    })

    github
      .seedPullRequest({
        ...at(revisited),
        author: "mona",
        base: base("base000"),
        ...diff("head009"),
      })
      .addReview({ author: VIEWER.login, state: "COMMENTED" })

    github.seedPullRequest({
      ...at(known(quiet, 1, "Hush")),
      base: base("base000"),
      ...diff("head-quiet"),
    })

    if (reviewThread) {
      const added = greeting.addReviewThread({
        path: "greet.ts",
        line: 2,
        comments: [{ author: "hubot", bodyHtml: "<p>Why there?</p>" }],
      })

      greeting.reviewThreads[greeting.reviewThreads.indexOf(added)] = { ...added, outdated: true }
    }
  })

const backend = ({
  drafts,
  reviewThread,
  following = [glass, effect, quiet],
  ...rest
}: TestBackend & Seed = {}): TestBackend =>
  combined(
    {
      seed: Effect.andThen(
        seedGitHub({ drafts, reviewThread }),
        seedFollowedRepositories(following),
      ),
    },
    rest,
  )

const mount = (options: TestBackend & Seed = {}) => mountApp(backend(options))

const reviewAlert = async () =>
  within(await screen.findByRole("main", { name: "Reviews" })).findByRole("alert")

const onGitHub = (change: (pullRequest: FakePullRequest) => void) =>
  Effect.map(fakePullRequest(greet.ref), change)

const pushHead = (head: string) => onGitHub((greeting) => greeting.push(diff(head, files)))

const unrequest = (pullRequest: FakePullRequest) => {
  pullRequest.requestedReviewers.clear()
  pullRequest.edit({})
}

const seededReviewThread = Effect.map(
  fakePullRequest(greet.ref),
  ({ reviewThreads }) => reviewThreads[0]!.id,
)

const counted =
  (watchers: { count: number }): Handlers["WatchPullRequests"] =>
  (payload, options) =>
    passThroughStream<void, LatestPullRequestListings, never>(payload, options).pipe(
      Stream.onStart(
        Effect.sync(() => {
          watchers.count++
        }),
      ),
      Stream.ensuring(
        Effect.sync(() => {
          watchers.count--
        }),
      ),
    )

const failNextSync = Effect.map(FakeGitHub, (github) => github.failNext("/user", 503))

const syncInBackground = (client: Client) => client.FollowRepository({ input: "octo-org/glass" })

const notReached = "GitHub had a problem answering (HTTP 503). Try again in a moment."

type Opens = Array<HeldCall<"LoadPullRequest">>

beforeEach(() => {
  window.history.replaceState(null, "", "#/reviews?list=needs-review")
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.history.replaceState(null, "", "#/")
})

const rowFor = (title: string) => screen.findByRole("button", { name: new RegExp(`^${title}`) })

const listNotRefreshed = async (detail: string) =>
  expect((await screen.findByRole("status", { name: "List status" })).textContent).toContain(
    `Not refreshed: Couldn't reach GitHub. ${detail}`,
  )

it("lists PRs that need review from every repository in one list, newest first", async () => {
  mount()

  const list = await screen.findByRole("tabpanel", { name: "Needs review" })
  await within(list).findByRole("button", { name: /^Greet the world/ })

  const rows = within(list).getAllByRole("button", { name: /world|fibers/ })
  expect(rows.map((row) => row.textContent)).toEqual([
    expect.stringMatching(/^Wave at the worldglass#43mona2hChecks failing/i),
    expect.stringMatching(/^Greet the worldglass#42hubot2hChecks passing/i),
    expect.stringMatching(/^Speed up fibers.*effect#7hubot3dChecks unavailable/i),
  ])
  within(within(list).getByRole("region", { name: "Past week" })).getByRole("button", {
    name: /^Speed up fibers/,
  })
})

it("distinguishes no followed repositories, no PRs needing review, and a failed load", async () => {
  const syncs: Array<HeldCall<"ListPullRequests">> = []
  const follows: Array<HeldCall<"FollowRepository">> = []

  const { user, call } = mount({
    following: [],
    handlers: { ListPullRequests: hold(syncs), FollowRepository: hold(follows) },
  })

  await user.click(await screen.findByRole("link", { name: "Follow repositories" }))
  await user.type(
    await screen.findByRole("textbox", { name: "Follow a repository" }),
    "octo-org/quiet{Enter}",
  )
  const follow = await next(follows)
  await call(() => failNextSync)
  follow.proceed()
  await screen.findByRole("button", { name: "Unfollow octo-org/quiet" })
  await user.click(screen.getByRole("link", { name: "Reviews" }))

  expect((await reviewAlert()).textContent).toContain("Try again in a moment.")
  expect(screen.queryByText("No PRs need your review")).toBeNull()

  await user.click(screen.getByRole("button", { name: "Retry" }))
  ;(await next(syncs)).proceed()
  await screen.findByText("No PRs need your review")
  expect(screen.queryByRole("link", { name: "Follow repositories" })).toBeNull()
  expect(syncs).toHaveLength(0)
})

it("opens another PR from a PR workspace with ⌘L or Open another PR", async () => {
  const { user } = mount()

  await user.click(await rowFor("Greet the world"))
  await screen.findByText("head001")
  const trigger = screen.getByRole("button", { name: "Open another PR" })
  await user.click(trigger)
  await screen.findByRole("dialog", { name: "Command menu" })
  await user.keyboard("{Escape}")
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(document.activeElement).toBe(trigger)

  await user.keyboard("{Meta>}l{/Meta}")

  const input = await screen.findByRole<HTMLInputElement>("combobox", {
    name: "Search actions, or paste a PR",
  })

  await waitFor(() => expect(document.activeElement).toBe(input))
  await user.type(input, "owner/repo#123")
  await user.keyboard("{Control>}l{/Control}")

  expect(input.selectionStart).toBe(0)
  expect(input.selectionEnd).toBe("owner/repo#123".length)
  await user.keyboard(`${wave.url}{Enter}`)
  await screen.findByText("head002")
  expect(screen.queryByRole("dialog")).toBeNull()
})

it("scopes Copy to the open PR's tabs, and Escape closes it before going Back to PRs", async () => {
  const { user } = mount()
  await user.click(await rowFor("Greet the world"))
  await screen.findByText("head001")

  for (const tab of ["Overview", "Changes", "Repository"]) {
    await user.click(screen.getByRole("tab", { name: tab }))
    await user.keyboard("c")
    await screen.findByRole("dialog", { name: "Copy" })
    await user.keyboard("{Escape}")
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(screen.getByRole("button", { name: "Back to PRs" })).toBeTruthy()
  }

  await user.keyboard("{Escape}")
  await screen.findByRole("tabpanel", { name: "Needs review" })
  await user.keyboard("c")
  expect(screen.queryByRole("dialog", { name: "Copy" })).toBeNull()
})

it("jumps to a listed PR by searching its title in the Command menu", async () => {
  const { user } = mount()
  await rowFor("Greet the world")

  await user.click(screen.getByRole("link", { name: "Settings" }))
  await user.keyboard("{Control>}k{/Control}")
  await user.keyboard("greet the")
  const row = await screen.findByRole("option", { name: /Greet the world/ })
  expect(row.textContent).toContain(`${greet.ref.owner}/${greet.ref.repo}#${greet.ref.number}`)
  await user.keyboard("{Enter}")
  await screen.findByText("head001")
})

const setDocumentVisible = (visible: boolean) => {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(visible ? "visible" : "hidden")
  document.dispatchEvent(new Event("visibilitychange"))
}

it("shows each sync while Reviews is visible, and asks for one only on Refresh", async () => {
  const syncs: Array<HeldCall<"ListPullRequests">> = []
  const watchers = { count: 0 }

  const { user, call } = mount({
    handlers: { ListPullRequests: hold(syncs), WatchPullRequests: counted(watchers) },
  })

  const fibers = { owner: effect.owner, repo: effect.repo, number: 7 }

  await rowFor("Greet the world")
  expect(watchers.count).toBe(1)
  await call((client) =>
    Effect.andThen(
      Effect.map(FakeGitHub, (github) => {
        unrequest(github.pullRequest(greet.ref))
        unrequest(github.pullRequest(fibers))
      }),
      syncInBackground(client),
    ),
  )
  await waitFor(() => expect(screen.queryByRole("button", { name: /^Greet/ })).toBeNull())

  act(() => void window.dispatchEvent(new Event("focus")))
  await user.click(screen.getByRole("button", { name: "Refresh" }))
  const refresh = await next(syncs)
  await call(() =>
    Effect.map(FakeGitHub, (github) => {
      github.pullRequest(greet.ref).requestReview(VIEWER.login)
      github.pullRequest(fibers).requestReview(VIEWER.login)
    }),
  )
  refresh.proceed()
  await rowFor("Greet the world")
  expect(syncs).toHaveLength(0)

  act(() => setDocumentVisible(false))
  await eventually(() => expect(watchers.count).toBe(0))
  act(() => setDocumentVisible(true))
  await eventually(() => expect(watchers.count).toBe(1))

  await user.click(screen.getByRole("link", { name: "Inbox" }))
  await eventually(() => expect(watchers.count).toBe(0))
  await user.click(screen.getByRole("link", { name: "Reviews" }))
  await eventually(() => expect(watchers.count).toBe(1))
  expect(syncs).toHaveLength(0)
})

it("keeps healthy repositories usable and a failed repository's rows marked not refreshed until a refresh", async () => {
  const syncs: Array<HeldCall<"ListPullRequests">> = []
  const { user, call } = mount({ handlers: { ListPullRequests: hold(syncs) } })

  await rowFor("Greet the world")
  await rowFor("Speed up fibers")

  await user.click(screen.getByRole("button", { name: "Refresh" }))
  const refresh = await next(syncs)
  await call(() =>
    Effect.map(FakeGitHub, (github) => {
      unrequest(github.pullRequest({ owner: effect.owner, repo: effect.repo, number: 7 }))
      github.seedPullRequest({
        ...at(known(effect, 8, "Speed up streams")),
        requestedReviewers: [VIEWER.login],
        base: base("base000"),
        ...diff("head008"),
      })
      github.unavailableRepositories.add("octo-org/glass")
    }),
  )
  refresh.proceed()

  const notRefreshedRows = await screen.findAllByRole("button", { name: /world.*Not refreshed/ })
  expect(notRefreshedRows.map((row) => row.textContent)).toEqual([
    expect.stringContaining(
      "Not refreshed: Couldn't reach GitHub. Checks couldn't refresh. GitHub couldn't find one of these PRs, or your login can't see it.",
    ),
    expect.stringContaining(
      "Not refreshed: Couldn't reach GitHub. Checks couldn't refresh. GitHub couldn't find one of these PRs, or your login can't see it.",
    ),
  ])
  expect((await rowFor("Speed up streams")).textContent).not.toContain("Not refreshed")
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull()

  await user.click(screen.getByRole("button", { name: "Refresh" }))
  const retry = await next(syncs)
  expect(screen.getByRole("button", { name: /^Speed up streams/ })).toBeTruthy()
  await call(() =>
    Effect.map(FakeGitHub, (github) => {
      github.unavailableRepositories.delete("octo-org/glass")
      unrequest(github.pullRequest(wave.ref))
    }),
  )
  retry.proceed()
  await waitFor(() => expect(screen.queryByRole("button", { name: /^Wave/ })).toBeNull())
  await waitFor(() => expect(screen.queryByText(/Not refreshed/)).toBeNull())
  await rowFor("Greet the world")
})

it("shows a failed repository without rows instead of an empty list, and keeps rows through a failed refresh", async () => {
  const syncs: Array<HeldCall<"ListPullRequests">> = []

  const { user, call } = mount({
    following: [glass, quiet],
    seed: Effect.map(FakeGitHub, (github) => github.unavailableRepositories.add("octo-org/glass")),
    handlers: { ListPullRequests: hold(syncs) },
  })

  await screen.findByText("Couldn't load octo-org/glass")
  expect(screen.queryByText("No PRs need your review")).toBeNull()
  expect(screen.queryByRole("region", { name: "octo-org/quiet" })).toBeNull()

  await user.click(screen.getByRole("button", { name: "Retry" }))
  const retry = await next(syncs)
  await call(() =>
    Effect.map(FakeGitHub, (github) => {
      github.unavailableRepositories.delete("octo-org/glass")
      unrequest(github.pullRequest(greet.ref))
    }),
  )
  retry.proceed()
  await rowFor("Wave at the world")
  await user.click(screen.getByRole("button", { name: "Refresh" }))
  const failing = await next(syncs)
  await call(() => failNextSync)
  failing.proceed()
  await listNotRefreshed(notReached)
  expect(screen.getByRole("button", { name: /^Wave at the world/ }).textContent).not.toContain(
    "Not refreshed",
  )

  await user.click(screen.getByRole("button", { name: "Refresh" }))
  const emptied = await next(syncs)
  await call(() => Effect.map(fakePullRequest(wave.ref), unrequest))
  emptied.proceed()
  await screen.findByText("No PRs need your review")
  await user.click(screen.getByRole("button", { name: "Refresh" }))
  const failingAgain = await next(syncs)
  await call(() => failNextSync)
  failingAgain.proceed()
  await listNotRefreshed(notReached)
  expect(screen.queryByText("No PRs need your review")).toBeNull()
})

it("opens nothing without GitHub credentials, showing the problem once until Try again", async () => {
  const opens: Array<{ pullRequest: PullRequestRef }> = []
  const connections: Array<void> = []
  let credentials = false

  window.history.replaceState(null, "", "#/reviews/octo-org/glass/42")

  const { user } = mount({
    handlers: {
      GetConnection: (payload, options) =>
        credentials
          ? recording<void, GitHubConnection, ConnectionError>(connections)(payload, options)
          : Effect.fail(new NoCredentials()),
      LoadPullRequest: recording(opens),
    },
  })

  expect((await reviewAlert()).textContent).toContain("No GitHub credentials found")
  screen.getByRole("button", { name: "Copy gh auth login" })
  expect(opens).toEqual([])

  credentials = true
  await user.click(screen.getByRole("button", { name: "Try again" }))

  await screen.findByText("head001")
  expect(opens).toEqual([{ pullRequest: greet.ref }])
})

it("names the PR while it opens, and Back to PRs leaves before it arrives", async () => {
  const opens: Opens = []
  const { user } = mount({ handlers: { LoadPullRequest: hold(opens) } })

  await user.click(await rowFor("Greet the world"))
  await next(opens)
  const loading = await screen.findByRole("status", { name: "Loading pull request" })
  expect(loading.textContent).toContain("octo-org/glass")
  expect(loading.textContent).toContain("#42")

  await user.click(within(loading).getByRole("button", { name: "Back to PRs" }))
  await screen.findByRole("tabpanel", { name: "Needs review" })
})

it("starts loading a hovered PR and opens it from that same load", async () => {
  const opens: Opens = []
  const { user } = mount({ handlers: { LoadPullRequest: hold(opens) } })

  await user.hover(await rowFor("Greet the world"))
  const preload = await next(opens)
  expect(preload.payload.pullRequest).toEqual(greet.ref)

  await user.click(await rowFor("Greet the world"))
  await screen.findByRole("status", { name: "Loading pull request" })
  preload.proceed()
  await screen.findByText("head001")
  expect(opens).toHaveLength(0)
})

it("keeps the open PR's checks current as GitHub runs them", async () => {
  const opens: Opens = []

  const { user, call } = mount({
    handlers: { LoadPullRequest: hold(opens) },
  })

  await user.click(await rowFor("Greet the world"))
  const open = await next(opens)
  await call(() =>
    onGitHub((greeting) => {
      greeting.checks = "PENDING"
      greeting.checkContexts = [{ kind: "CheckRun", name: "test", status: "IN_PROGRESS" }]
    }),
  )
  open.proceed()
  await screen.findByText("1 running")

  await call(() =>
    onGitHub((greeting) => {
      greeting.checks = "SUCCESS"
      greeting.checkContexts = [
        { kind: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" },
      ]
    }),
  )
  act(() => void window.dispatchEvent(new Event("focus")))
  expect(await screen.findByText("Checks passed")).toBeTruthy()
})

const deleteDraft = () =>
  screen.getByRole<HTMLButtonElement>("button", { name: /Delete Draft on greet.ts/ })

const reloadHint = () => screen.getByRole("tooltip").textContent

it("reopens a PR as Glass last loaded it, marking Reload once GitHub says it changed", async () => {
  const opens: Opens = []

  const { user, call } = mount({
    drafts: [savedDraft],
    handlers: { LoadPullRequest: hold(opens) },
  })

  await user.click(await rowFor("Greet the world"))
  ;(await next(opens)).proceed()
  await screen.findByText("Private feedback")
  await user.click(screen.getByRole("button", { name: "Back to PRs" }))

  await user.click(await rowFor("Greet the world"))
  await screen.findByText("head001")
  expect(deleteDraft().hasAttribute("data-disabled")).toBe(false)
  await user.hover(screen.getByRole("button", { name: "Reload" }))
  await screen.findByRole("tooltip")
  expect(reloadHint()).not.toContain("Changed on GitHub")

  await call(() => pushHead("head002"))
  act(() => void window.dispatchEvent(new Event("focus")))
  await waitFor(() => expect(reloadHint()).toContain("Changed on GitHub"))
  expect(opens).toHaveLength(0)

  await user.click(screen.getByRole("button", { name: "Reload" }))
  ;(await next(opens)).proceed()
  await screen.findByText("head002")
  await user.unhover(screen.getByRole("button", { name: "Reload" }))
  await user.hover(screen.getByRole("button", { name: "Reload" }))
  await screen.findByRole("tooltip")
  expect(reloadHint()).not.toContain("Changed on GitHub")
})

it("resumes watching a visible workspace without replacing its Revision and Drafts", async () => {
  const watches: Array<unknown> = []
  const refreshes: Array<unknown> = []
  const opens: Array<{ pullRequest: PullRequestRef }> = []

  const { user, call } = mount({
    drafts: [savedDraft],
    handlers: {
      LoadPullRequest: recording(opens),
      WatchPullRequestStatus: recordingStream(watches),
      RefreshPullRequestStatus: recording(refreshes),
    },
  })

  await user.click(await rowFor("Greet the world"))
  await screen.findByText("Private feedback")
  await next(watches)
  act(() => setDocumentVisible(false))
  act(() => void window.dispatchEvent(new Event("focus")))
  expect(refreshes).toHaveLength(0)
  await call(() => pushHead("head002"))
  act(() => setDocumentVisible(true))
  await next(watches)
  act(() => void window.dispatchEvent(new Event("focus")))
  await next(refreshes)
  await user.hover(screen.getByRole("button", { name: "Reload" }))
  await screen.findByRole("tooltip")
  await waitFor(() => expect(reloadHint()).toContain("Changed on GitHub"))
  expect(screen.getByText("head001")).toBeTruthy()
  expect(screen.getByText("Private feedback")).toBeTruthy()
  expect(opens).toEqual([{ pullRequest: greet.ref }])

  await user.click(screen.getByRole("button", { name: "Back to PRs" }))
  await screen.findByRole("tabpanel", { name: "Needs review" })
  act(() => void window.dispatchEvent(new Event("focus")))
  expect(refreshes).toHaveLength(0)
})

it("keeps saved Review queue updates separate from visible refreshes across reconnects", async () => {
  const saved: unknown[] = []
  const active: unknown[] = []
  const refreshes: Array<HeldCall<"RefreshReviewQueue">> = []

  const registry = testRegistry(
    backend({
      handlers: {
        WatchReviewQueue: recordingStream(saved),
        WatchReviewQueueRefresh: recordingStream(active),
        RefreshReviewQueue: hold(refreshes),
      },
    }),
  )

  const passive = registry.mount(savedReviewQueueAtom)
  await next(saved)
  expect(active).toHaveLength(0)
  const stop = registry.mount(watchedReviewQueueAtom)
  await next(active)
  window.dispatchEvent(new Event("focus"))
  const refresh = await next(refreshes)
  const transient = Atom.make(0)
  registry.get(transient)
  await eventually(() => expect(registry.getNodes().has(transient)).toBe(false))
  expect(registry.get(refreshReviewQueueAtom).waiting).toBe(true)
  window.dispatchEvent(new Event("focus"))
  refresh.proceed()
  await eventually(() =>
    expect(AsyncResult.isSuccess(registry.get(refreshReviewQueueAtom))).toBe(true),
  )
  setDocumentVisible(false)
  registry.set(backendReachableAtom, false)
  registry.set(backendReachableAtom, true)
  await next(saved)
  window.dispatchEvent(new Event("focus"))
  expect(refreshes).toHaveLength(0)
  expect(active).toHaveLength(0)
  setDocumentVisible(true)
  await next(active)
  registry.set(backendReachableAtom, false)
  registry.set(backendReachableAtom, true)
  await next(active)
  await next(saved)
  stop()
  passive()
})

const openedWorkspace = (registry: AtomRegistry.AtomRegistry) =>
  Effect.runPromise(AtomRegistry.getResult(registry, openWorkspaceAtom, { suspendOnWaiting: true }))

it.each(["resolution", "Viewed-file"])(
  "keeps the next PR open when a %s write finishes after leaving a pending Reload",
  async (writeKind) => {
    const resolutions: Array<HeldCall<"SetReviewThreadResolved">> = []

    const views: Array<HeldCall<"SetFileViewed">> = []

    const opened: Array<{ pullRequest: PullRequestRef }> = []

    const registry = testRegistry(
      backend({
        reviewThread: true,
        handlers: {
          LoadPullRequest: recording(opened),
          SetReviewThreadResolved: hold(resolutions),
          SetFileViewed: hold(views),
        },
      }),
    )

    openPullRequest(registry, greet.ref)
    const first = await openedWorkspace(registry)
    const thread = await callBackend(registry, () => seededReviewThread)

    if (writeKind === "resolution") first.feedback.resolutions.set(thread, true)
    else first.feedback.viewedFiles.set("greet.ts", true)

    const write = writeKind === "resolution" ? await next(resolutions) : await next(views)
    const reloading = reloadPullRequest(registry)
    expect(await confirmLeave(registry)).toBe(true)
    openPullRequest(registry, wave.ref)
    await openedWorkspace(registry)

    await reloading
    expect(first.feedback.drafts.locked()).toBe(false)
    expect(first.feedback.replies.locked()).toBe(false)
    expect(first.feedback.viewedFiles.snapshot().locked).toBe(false)
    expect(registry.get(first.feedback.resolutions.lockedAtom)).toBe(false)

    write.proceed()
    await waitFor(() => {
      expect(registry.get(first.feedback.resolutions.viewAtom(thread)).feedback).toBeNull()
      expect(first.feedback.viewedFiles.snapshot().saving.size).toBe(0)
    })

    const current = await openedWorkspace(registry)

    expect(registry.get(targetAtom)).toEqual(wave.ref)
    expect(current.workspace.pullRequest.ref).toEqual(wave.ref)
    expect(opened).toEqual([{ pullRequest: greet.ref }, { pullRequest: wave.ref }])
  },
)

it.each(["success", "failure"])(
  "waits for a resolution %s before Reload and unlocks controls if a later Reload fails",
  async (outcome) => {
    const opens: Opens = []

    const resolves: Array<HeldCall<"SetReviewThreadResolved">> = []

    const { user, call } = mount({
      reviewThread: true,
      handlers: { LoadPullRequest: hold(opens), SetReviewThreadResolved: hold(resolves) },
    })

    await user.click(await rowFor("Greet the world"))
    ;(await next(opens)).proceed()
    await user.click(await screen.findByRole("button", { name: /^Resolve Review thread/ }))
    const resolving = await next(resolves)

    await user.click(screen.getByRole("button", { name: "Reload" }))
    expect(opens).toHaveLength(0)

    if (outcome === "success") resolving.proceed()
    else resolving.answer(Effect.fail(new GitHubUnavailable({ message: "Offline." })))

    const reload = await next(opens)

    const control = await screen.findByRole<HTMLButtonElement>("button", {
      name: outcome === "success" ? /^Unresolve Review thread/ : /^Retry resolving Review thread/,
    })

    expect(control.disabled).toBe(true)
    await user.click(control)
    expect(resolves).toHaveLength(0)

    await call(() => pushHead("head002"))
    reload.proceed()
    await screen.findByText("head002")
    const name = outcome === "success" ? /^Unresolve Review thread/ : /^Resolve Review thread/
    expect(screen.getByRole<HTMLButtonElement>("button", { name }).disabled).toBe(false)
    expect(screen.queryByText(/Couldn't resolve this Review thread/)).toBeNull()

    await user.click(screen.getByRole("button", { name: "Reload" }))
    ;(await next(opens)).answer(Effect.fail(new GitHubUnavailable({ message: "Offline." })))
    expect((await reviewAlert()).textContent).toContain("Couldn't reach GitHub")
    await waitFor(() =>
      expect(screen.getByRole<HTMLButtonElement>("button", { name }).disabled).toBe(false),
    )
    await user.click(screen.getByRole("button", { name }))
    ;(await next(resolves)).proceed()
  },
)

it.each(["load failure", "target navigation"])(
  "restores the old workspace's editability after Reload ends through %s",
  async (ending) => {
    const opens: Opens = []
    const interrupted = vi.fn<() => void>()

    const registry = testRegistry(
      backend({
        reviewThread: true,
        handlers: {
          LoadPullRequest: (payload, options) =>
            hold(opens)(payload, options).pipe(Effect.onInterrupt(() => Effect.sync(interrupted))),
        },
      }),
    )

    openPullRequest(registry, greet.ref)
    const opening = openedWorkspace(registry)
    const opened = await next(opens)

    opened.proceed()
    const first = await opening
    const thread = await callBackend(registry, () => seededReviewThread)

    first.feedback.drafts.setSummary("Keep this summary")
    first.feedback.replies.edit(thread, "Keep this Reply")
    const reloading = reloadPullRequest(registry)
    const replacement = await next(opens)
    let current = first
    let recalled = first

    if (ending === "load failure") {
      replacement.answer(Effect.fail(new GitHubUnavailable({ message: "Offline" })))
      await reloading
    } else {
      openPullRequest(registry, wave.ref)
      const navigating = openedWorkspace(registry)
      const target = await next(opens)

      target.proceed()
      await reloading
      replacement.proceed()
      current = await navigating
      openPullRequest(registry, greet.ref)
      recalled = await openedWorkspace(registry)
    }

    await waitFor(() =>
      expect(interrupted).toHaveBeenCalledTimes(ending === "target navigation" ? 1 : 0),
    )
    expect(current.workspace.pullRequest.ref).toEqual(
      ending === "target navigation" ? wave.ref : greet.ref,
    )
    expect(recalled).toBe(first)
    expect(first.feedback.drafts.summary()).toBe("Keep this summary")
    expect(first.feedback.replies.view(thread).body).toBe("Keep this Reply")
    first.feedback.drafts.start("greet.ts", "new", 2)
    const draft = first.feedback.drafts.views()[0]!

    first.feedback.drafts.edit(draft.key, "Editable Draft")
    first.feedback.replies.edit(thread, "Editable Reply")
    first.feedback.viewedFiles.set("greet.ts", true)
    first.feedback.resolutions.set(thread, true)
    expect(first.feedback.drafts.view(draft.key)?.body).toBe("Editable Draft")
    expect(first.feedback.replies.view(thread).body).toBe("Editable Reply")
    expect(first.feedback.viewedFiles.snapshot().viewed.has("greet.ts")).toBe(true)
    await waitFor(() => {
      expect(registry.get(first.feedback.resolutions.viewAtom(thread)).confirmed).toBe(true)
      expect(first.feedback.viewedFiles.snapshot().saving.size).toBe(0)
    })
  },
)

it("dismisses Reload's discard prompt when the target changes, preserving the old workspace's unsent work", async () => {
  const opened: Array<{ pullRequest: PullRequestRef }> = []

  const registry = testRegistry(
    backend({
      handlers: {
        LoadPullRequest: recording(opened),
        CreateDraft: () => Effect.fail(new GitHubUnavailable({ message: "Offline" })),
      },
    }),
  )

  openPullRequest(registry, greet.ref)
  const first = await openedWorkspace(registry)

  first.feedback.drafts.start("greet.ts", "new", 2)
  const draft = first.feedback.drafts.views()[0]!

  first.feedback.drafts.edit(draft.key, "Unsent Draft")
  const reloading = reloadPullRequest(registry)

  await waitFor(() => expect(registry.get(discardPromptAtom)).not.toBeNull())
  expect(opened).toEqual([{ pullRequest: greet.ref }])
  openPullRequest(registry, wave.ref)
  await reloading

  const current = await openedWorkspace(registry)

  expect(current.workspace.pullRequest.ref).toEqual(wave.ref)
  expect(registry.get(discardPromptAtom)).toBeNull()
  expect(first.feedback.drafts.view(draft.key)?.body).toBe("Unsent Draft")
  first.feedback.drafts.edit(draft.key, "Editable Draft")
  expect(first.feedback.drafts.view(draft.key)?.body).toBe("Editable Draft")
  expect(opened).toEqual([{ pullRequest: greet.ref }, { pullRequest: wave.ref }])
})

it("declines Reload's discard prompt when leaving asks instead, so staying keeps the workspace editable", async () => {
  const registry = testRegistry(
    backend({
      handlers: { CreateDraft: () => Effect.fail(new GitHubUnavailable({ message: "Offline" })) },
    }),
  )

  openPullRequest(registry, greet.ref)
  const first = await openedWorkspace(registry)

  first.feedback.drafts.start("greet.ts", "new", 2)
  const draft = first.feedback.drafts.views()[0]!

  first.feedback.drafts.edit(draft.key, "Unsent Draft")
  const reloading = reloadPullRequest(registry)

  await waitFor(() => expect(registry.get(discardPromptAtom)).not.toBeNull())
  const reloadPrompt = registry.get(discardPromptAtom)
  const leaving = confirmLeave(registry)

  await reloading
  await waitFor(() => expect(registry.get(discardPromptAtom)).not.toBe(reloadPrompt))
  const leavePrompt = registry.get(discardPromptAtom)!

  expect(leavePrompt.description).toBe("Drafts that couldn't save to GitHub will be discarded.")
  leavePrompt.answer(false)
  expect(await leaving).toBe(false)
  first.feedback.drafts.edit(draft.key, "Editable Draft")
  expect(first.feedback.drafts.view(draft.key)?.body).toBe("Editable Draft")
})

it("deletes a discarded Draft that GitHub saved without replying, keeping the workspace", async () => {
  const registry = testRegistry(
    backend({
      handlers: {
        CreateDraft: (payload, options) =>
          passThrough(payload, options).pipe(
            Effect.ignore,
            Effect.andThen(Effect.fail(new GitHubUnavailable({ message: "Timed out" }))),
          ),
      },
    }),
  )

  openPullRequest(registry, greet.ref)
  const first = await openedWorkspace(registry)

  first.feedback.drafts.add("greet.ts", "new", 2, "Private feedback")

  const leaving = confirmLeave(registry)

  await waitFor(() => expect(registry.get(discardPromptAtom)).not.toBeNull())
  registry.get(discardPromptAtom)!.answer(true)
  expect(await leaving).toBe(true)
  openPullRequest(registry, wave.ref)
  openPullRequest(registry, greet.ref)

  expect(await openedWorkspace(registry)).toBe(first)
  await waitFor(() => expect(first.feedback.drafts.views()).toEqual([]))

  const { pendingReview } = await callBackend(registry, () => fakePullRequest(greet.ref))

  expect(pendingReview).toBeUndefined()
})

it("leaves a PR while a resolution is in flight and shows its result when returning", async () => {
  const resolves: Array<HeldCall<"SetReviewThreadResolved">> = []

  const { user } = mount({
    reviewThread: true,
    handlers: { SetReviewThreadResolved: hold(resolves) },
  })

  await user.click(await rowFor("Greet the world"))
  await user.click(await screen.findByRole("button", { name: /^Resolve Review thread/ }))
  const resolving = await next(resolves)

  await user.click(screen.getByRole("button", { name: "Back to PRs" }))
  await screen.findByRole("tabpanel", { name: "Needs review" })
  await user.click(await rowFor("Greet the world"))
  expect(await screen.findByText("Resolving…")).toBeTruthy()

  resolving.proceed()
  expect(await screen.findByRole("button", { name: /^Unresolve Review thread/ })).toBeTruthy()
})

it("reopens a PR with the Drafts GitHub saved or deleted since it loaded", async () => {
  const { user } = mount({ drafts: [savedDraft] })

  await user.click(await rowFor("Greet the world"))
  await user.click(await screen.findByRole("button", { name: /Delete Draft on greet.ts/ }))
  await waitFor(() => expect(screen.queryByText("Private feedback")).toBeNull())
  await user.click(screen.getByRole("button", { name: "Back to PRs" }))

  await user.click(await rowFor("Greet the world"))
  await screen.findByText("head001")
  expect(screen.queryByText("Private feedback")).toBeNull()
})

it("reopens a PR without discarded feedback, and keeps it open when a Reload can't reach GitHub", async () => {
  const opens: Opens = []
  const { user } = mount({ drafts: [savedDraft], handlers: { LoadPullRequest: hold(opens) } })

  await user.click(await rowFor("Greet the world"))
  ;(await next(opens)).proceed()
  await user.type(await openReview(user), "Almost there")
  await user.click(screen.getByRole("button", { name: "Back to PRs" }))
  await user.click(await screen.findByRole("button", { name: "Discard feedback" }))

  await user.click(await rowFor("Greet the world"))
  await screen.findByText("head001")
  await user.click(screen.getByRole("button", { name: "Reload" }))
  ;(await next(opens)).answer(Effect.fail(new GitHubUnavailable({ message: "Offline." })))
  expect((await reviewAlert()).textContent).toContain("Couldn't reach GitHub")
  expect(screen.getByText("head001")).toBeTruthy()
  await waitFor(() => expect(deleteDraft().hasAttribute("data-disabled")).toBe(false))
  expect((await openReview(user)).value).toBe("")
})

it("keeps summary text typed during a Reload, and holds Back to PRs until it finishes", async () => {
  const opens: Opens = []
  const { user, call } = mount({ handlers: { LoadPullRequest: hold(opens) } })

  await user.click(await rowFor("Greet the world"))
  ;(await next(opens)).proceed()

  await user.type(await openReview(user), "Looks")
  await user.click(screen.getByRole("button", { name: "Reload" }))
  const reload = await next(opens)
  await user.type(await openReview(user), " close")
  expect(screen.getByRole("button", { name: "Back to PRs" }).hasAttribute("data-disabled")).toBe(
    true,
  )

  await call(() => pushHead("head002"))
  reload.proceed()
  await screen.findByText("head002")
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Review summary" }).value).toBe(
    "Looks close",
  )
})

it("explains when a Comment needs a summary and clears the hint when the Review can be sent", async () => {
  const { user } = mount()
  await user.click(await rowFor("Greet the world"))
  const summary = await openReview(user)
  const submit = screen.getByRole<HTMLButtonElement>("button", { name: "Submit Review" })
  const hint = "Add a summary or a Draft."

  expect(submit.disabled).toBe(true)
  expect(summary.getAttribute("aria-describedby")).toBe(screen.getByText(hint).id)
  await user.click(screen.getByRole("radio", { name: /^Approve/ }))
  expect(submit.disabled).toBe(false)
  expect(screen.queryByText(hint)).toBeNull()

  await user.click(screen.getByRole("radio", { name: /^Comment/ }))
  await user.type(summary, "  ")
  expect(submit.disabled).toBe(true)
  expect(screen.getByText(hint)).toBeTruthy()
  await user.type(summary, "Looks good")
  expect(submit.disabled).toBe(false)
  expect(screen.queryByText(hint)).toBeNull()
})

it("submits a Review with ⌘↵ from the Changes tab, staying open through a stray click until it lands", async () => {
  const submits: Array<HeldCall<"SubmitReview">> = []

  const { user } = mount({ drafts: [savedDraft], handlers: { SubmitReview: hold(submits) } })

  await user.click(await rowFor("Greet the world"))
  await user.click(await screen.findByRole("tab", { name: "Changes" }))
  const summaryBox = await openReview(user)
  await waitFor(() => expect(document.activeElement).toBe(summaryBox))
  expect(screen.queryByText("Add a summary or a Draft.")).toBeNull()
  await user.click(screen.getByRole("radio", { name: /^Approve/ }))
  await user.type(summaryBox, "Ship it")
  await user.keyboard("{Meta>}{Enter}{/Meta}")
  const submit = await next(submits)
  expect(submit.payload).toMatchObject({ decision: "approve", summary: "Ship it" })

  await user.click(screen.getByRole("heading", { level: 1 }))
  expect(screen.getByRole("dialog", { name: "Finish your Review" })).toBeTruthy()

  submit.proceed()
  await screen.findByText("Approved and published 1 Draft.")
  expect(screen.queryByRole("dialog", { name: "Finish your Review" })).toBeNull()
})

it("goes back only after in-flight Draft writes finish, without asking about GitHub-saved Drafts", async () => {
  const deletes: Array<HeldCall<"DeleteDraft">> = []

  const { user } = mount({
    drafts: [
      savedDraft,
      { path: "wave.ts", line: 1, side: "RIGHT", diffHunk: hunks, body: "Kept" },
    ],
    handlers: { DeleteDraft: hold(deletes) },
  })

  await user.click(await rowFor("Greet the world"))
  await user.click(await screen.findByRole("button", { name: /Delete Draft on greet.ts/ }))
  const deletion = await next(deletes)
  await user.click(screen.getByRole("button", { name: "Back to PRs" }))
  expect(screen.queryByRole("tabpanel", { name: "Needs review" })).toBeNull()

  deletion.proceed()
  await screen.findByRole("tabpanel", { name: "Needs review" })
  expect(screen.queryByRole("alertdialog")).toBeNull()
})

it("asks before Back to PRs discards unsaved feedback, and stays on the PR when canceled", async () => {
  const opens: Opens = []
  const deletes: Array<HeldCall<"DeleteDraft">> = []

  const { user } = mount({
    drafts: [savedDraft],
    handlers: { LoadPullRequest: hold(opens), DeleteDraft: hold(deletes) },
  })

  await user.click(await rowFor("Greet the world"))
  ;(await next(opens)).proceed()
  await user.type(await openReview(user), "Almost there")
  await user.click(screen.getByRole("button", { name: /Delete Draft on greet.ts/ }))
  ;(await next(deletes)).answer(Effect.fail(new GitHubUnavailable({ message: "Offline." })))
  await screen.findByText("Couldn't delete")

  await user.click(screen.getByRole("button", { name: "Back to PRs" }))
  const dialog = await screen.findByRole("alertdialog", { name: "Discard unpublished feedback?" })
  expect(dialog.textContent).toMatch(/Drafts that couldn't save to GitHub.*Review summary/)
  const cancel = within(dialog).getByRole("button", { name: "Cancel" })
  await waitFor(() => expect(document.activeElement).toBe(cancel))
  await user.click(cancel)
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull())
  expect((await openReview(user)).value).toBe("Almost there")
  expect(
    screen.getByRole("button", { name: /Delete Draft on greet.ts/ }).hasAttribute("data-disabled"),
  ).toBe(false)

  await user.click(screen.getByRole("button", { name: "Back to PRs" }))
  await user.click(await screen.findByRole("button", { name: "Discard feedback" }))
  await user.click(await rowFor("Wave at the world"))
  ;(await next(opens)).answer(Effect.fail(new PullRequestNotFound({ ref: wave.ref })))
  expect((await reviewAlert()).textContent).toContain("Pull request not found")
  await user.click(screen.getByRole("button", { name: "Back to PRs" }))
  await screen.findByRole("tabpanel", { name: "Needs review" })
})

it("asks before history leaves another area for the list, discarding the open PR's summary", async () => {
  const { user } = mount()

  await user.click(await rowFor("Greet the world"))
  await user.type(await openReview(user), "Almost there")
  await user.click(screen.getByRole("link", { name: "Settings" }))
  await screen.findByRole("main", { name: "Settings" })

  window.history.go(-2)
  const dialog = await screen.findByRole("alertdialog", { name: "Discard unpublished feedback?" })
  expect(dialog.textContent).toMatch(/Review summary/)
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }))

  await user.click(await screen.findByRole("link", { name: "Reviews" }))
  expect((await openReview(user)).value).toBe("Almost there")
})

it("waits for the discard choice before reloading unsaved Drafts and unlocks them on Escape", async () => {
  const opens: Opens = []

  const { user, call } = mount({
    drafts: [savedDraft],
    handlers: {
      LoadPullRequest: hold(opens),
      DeleteDraft: () => Effect.fail(new GitHubUnavailable({ message: "Offline." })),
    },
  })

  await user.click(await rowFor("Greet the world"))
  ;(await next(opens)).proceed()
  await user.click(await screen.findByRole("button", { name: /Delete Draft on greet.ts/ }))
  await screen.findByText("Couldn't delete")
  await user.click(screen.getByRole("button", { name: "Reload" }))
  await screen.findByRole("alertdialog", { name: "Discard unpublished feedback?" })
  expect(opens).toHaveLength(0)

  await user.keyboard("{Escape}")
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull())
  expect(opens).toHaveLength(0)
  await waitFor(() => {
    expect(
      screen
        .getByRole("button", { name: /Delete Draft on greet.ts/ })
        .hasAttribute("data-disabled"),
    ).toBe(false)
  })

  await user.click(screen.getByRole("button", { name: "Reload" }))
  await user.click(await screen.findByRole("button", { name: "Discard feedback" }))
  await call(() => pushHead("head002"))
  ;(await next(opens)).proceed()
  await screen.findByText("head002")
  expect(screen.queryByText("Couldn't delete")).toBeNull()
  expect(screen.getByText("Private feedback")).toBeTruthy()
})

it("keeps the list arrangement when passing through the Review queue without offering to rearrange it", async () => {
  const { user } = mount()
  const byRepository = { name: "By repository" }
  await user.click(await screen.findByRole("button", byRepository))
  await user.click(screen.getByRole("tab", { name: /^Review queue/ }))
  expect(screen.queryByRole("button", byRepository)).toBeNull()
  await user.click(screen.getByRole("tab", { name: "My PRs" }))
  expect((await screen.findByRole("button", byRepository)).getAttribute("aria-pressed")).toBe(
    "true",
  )
})

it("starts on the Review queue, switches between the PR lists, opens a PR from each, and Back to PRs returns to its list", async () => {
  const opens: Array<{ pullRequest: PullRequestRef }> = []
  const subscriptions: Array<void> = []

  window.history.replaceState(null, "", "#/reviews")

  const { user } = mount({
    handlers: {
      WatchPullRequests: recordingStream(subscriptions),
      LoadPullRequest: recording(opens),
    },
  })

  const tabs = await screen.findAllByRole("tab")
  expect(tabs.map((tab) => [tab.textContent, tab.getAttribute("aria-selected")])).toEqual([
    ["Review queue", "true"],
    ["Needs review", "false"],
    ["My PRs", "false"],
    ["Reviewing", "false"],
  ])

  await user.click(screen.getByRole("tab", { name: "Needs review" }))
  await rowFor("Greet the world")
  const loaded = subscriptions.length
  await user.click(screen.getByRole("tab", { name: "My PRs" }))
  const mine = await screen.findByRole("tabpanel", { name: "My PRs" })
  expect(subscriptions).toHaveLength(loaded)
  expect(within(mine).queryByText("Greet the world")).toBeNull()
  expect(
    (await within(mine).findByRole("button", { name: /^Sketch the inbox/ })).textContent,
  ).toMatch(new RegExp(`Sketch the inbox.*Draft PR.*#50.*${VIEWER.login}`))

  await user.click(within(mine).getByRole("button", { name: /^Sketch the inbox/ }))
  await user.click(await screen.findByRole("button", { name: "Back to PRs" }))

  const returned = await screen.findByRole("tab", { name: "My PRs" })
  expect(returned.getAttribute("aria-selected")).toBe("true")
  returned.focus()
  await user.keyboard("{ArrowRight}{Enter}")
  const reviewing = await screen.findByRole("tabpanel", { name: "Reviewing" })
  const row = await within(reviewing).findByRole("button", { name: /^Trim the scheduler/ })
  expect(row.textContent).not.toMatch(/Draft PR/)

  await user.click(row)
  await waitFor(() =>
    expect(opens).toEqual([{ pullRequest: myDraft.ref }, { pullRequest: revisited.ref }]),
  )
})

it("returns to the PR's tab after another area", async () => {
  const { user } = mount()

  await user.click(await rowFor("Greet the world"))
  await user.click(await screen.findByRole("tab", { name: "Changes" }))
  await user.click(screen.getByRole("link", { name: "Settings" }))
  await screen.findByRole("main", { name: "Settings" })
  await user.click(screen.getByRole("link", { name: "Reviews" }))

  const changes = await screen.findByRole("tab", { name: "Changes" })
  expect(changes.getAttribute("aria-selected")).toBe("true")
})
