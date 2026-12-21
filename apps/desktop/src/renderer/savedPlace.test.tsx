// @vitest-environment happy-dom
import {
  type PullRequestRef,
  ResumableDestination,
  Revision,
  SavedPlaceError,
  type TourState,
} from "@glass/contracts"
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react"
import type { UserEvent } from "@testing-library/user-event"
import { Effect, Option, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { afterEach, expect, it, vi } from "vite-plus/test"
import { findToast } from "../../test/toast"
import { flushPlaces, rememberPlace, savedDestinationsAtom } from "./savedPlace"
import { thread } from "../../test/thread"
import { base, diff } from "../../test/pullRequests"
import {
  callBackend,
  combined,
  FakeGitHub,
  fakePullRequest,
  type Held,
  hold,
  next,
  recording,
  seedPullRequestJob,
  seedSavedPlaces,
  seedTour,
  type TestBackend,
  testRegistry,
  VIEWER,
  type HeldCall,
} from "../../test/testBackend"
import { pullRequestRef, revision, savedTour, tourChapter } from "../../test/workspace"
import { mountApp } from "../../test/app"

const paths = ["first.ts", "second.ts", "third.ts"]

const seedPullRequest = (files: Readonly<Record<string, string>> = {}) =>
  Effect.map(FakeGitHub, (github) =>
    github.seedPullRequest({
      owner: pullRequestRef.owner,
      repo: pullRequestRef.repo,
      number: pullRequestRef.number,
      title: "Greet the world",
      base: base(revision.base, paths),
      ...diff(revision.head, paths, files),
    }),
  )

const destination: ResumableDestination = {
  area: "reviews",
  login: VIEWER.login,
  pullRequest: pullRequestRef,
  revision,
  position: { tab: "changes", file: "second.ts", order: "path" },
}

const mount = (
  places: ReadonlyArray<ResumableDestination> = [destination],
  { files, ...backend }: TestBackend & { readonly files?: Readonly<Record<string, string>> } = {},
) =>
  mountApp(
    combined({ seed: Effect.andThen(seedPullRequest(files), seedSavedPlaces(places)) }, backend),
    "/dashboard",
  )

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  window.history.replaceState(null, "", "#/")
})

it("continues from Dashboard after visiting Settings and Activity, without saving those areas", async () => {
  const writes: Array<{ destination: ResumableDestination }> = []
  const { user } = mount([destination], { handlers: { SavePlace: recording(writes) } })

  await screen.findByRole("link", { name: "Continue octo-org/hello-world#42" })
  expect(screen.getByRole("main", { name: "Dashboard" }).textContent).toContain("second.ts")
  expect(screen.getByRole("link", { name: "Dashboard" }).getAttribute("aria-current")).toBe("page")
  await user.click(screen.getByRole("link", { name: "Settings" }))
  await screen.findByRole("main", { name: "Settings" })
  expect(screen.queryByRole("link", { name: /^Continue / })).toBeNull()
  await user.click(screen.getByRole("link", { name: "Activity" }))
  await screen.findByText("No Activity yet")
  expect(screen.queryByRole("link", { name: /^Continue / })).toBeNull()
  expect(writes).toEqual([])

  await user.click(screen.getByRole("link", { name: "Dashboard" }))
  await user.click(await screen.findByRole("link", { name: /^Continue / }))
  await waitFor(() =>
    expect(screen.getByRole("tab", { name: "Changes" }).getAttribute("aria-selected")).toBe("true"),
  )
  await waitFor(() =>
    expect(
      writes.some(
        ({ destination: value }) =>
          value.area === "reviews" &&
          value.position.tab === "changes" &&
          value.position.file === "second.ts",
      ),
    ).toBe(true),
  )
  expect(screen.queryByRole("link", { name: /^Continue / })).toBeNull()

  await user.click(screen.getByRole("link", { name: "Activity" }))
  const count = writes.length
  await screen.findByRole("heading", { name: "Activity" })
  await user.click(screen.getByRole("link", { name: "Dashboard" }))
  await screen.findByRole("link", { name: "Continue octo-org/hello-world#42" })
  expect(writes).toHaveLength(count)
})

it("selects and reveals the restored repository file when the tree finishes loading", async () => {
  const listings: Array<HeldCall<"ListRepositoryFiles">> = []

  const path = "src/components/Review.tsx"

  const { user } = mount([{ ...destination, position: { tab: "files", file: path } }], {
    files: Object.fromEntries(
      ["README.md", "src/index.ts", "src/components/Panel.tsx", path, "other/hidden.ts"].map(
        (file) => [file, `// ${file}\n`],
      ),
    ),
    handlers: { ListRepositoryFiles: hold(listings) },
  })

  await user.click(await screen.findByRole("link", { name: /^Continue / }))
  await screen.findByText("Loading files…")
  expect(screen.getByRole("tab", { name: "Repository" }).getAttribute("aria-selected")).toBe("true")

  const listing = await next(listings)
  await act(async () => listing.proceed())

  const tree = await waitFor(() => {
    const element = screen
      .getByRole("tabpanel", { name: "Repository" })
      .querySelector("file-tree-container")
      ?.shadowRoot?.querySelector<HTMLElement>('[role="tree"]')

    if (element == null) throw new Error("Repository file tree hasn't rendered")

    return element
  })

  await within(tree).findByRole("treeitem", { name: "Review.tsx", selected: true })
  expect(within(tree).getByRole("treeitem", { name: "src" }).getAttribute("aria-expanded")).toBe(
    "true",
  )
  expect(
    within(tree).getByRole("treeitem", { name: "components" }).getAttribute("aria-expanded"),
  ).toBe("true")
  expect(within(tree).getByRole("treeitem", { name: "other" }).getAttribute("aria-expanded")).toBe(
    "false",
  )
})

const mockTourGeometry = () =>
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this.getAttribute("aria-label") === "Tour Chapters") return new DOMRect(0, 0, 1000, 800)

    if (
      this.tagName === "SECTION" &&
      this.parentElement?.getAttribute("aria-label") === "Tour Chapters"
    ) {
      const index = Array.from(this.parentElement.children).indexOf(this)

      return new DOMRect(0, index * 900 - this.parentElement.scrollTop, 1000, 850)
    }

    return this.classList.contains("overflow-auto") ? new DOMRect(0, 0, 1000, 800) : new DOMRect()
  })

const chapters = [
  tourChapter("First Chapter", ["first.ts"]),
  tourChapter("Later Chapter", ["second.ts", "third.ts"]),
]

it("restores a later Chapter and file when the saved Tour arrives after the workspace", async () => {
  mockTourGeometry()

  const watches: Array<Held<{ pullRequest: PullRequestRef }, TourState, never>> = []
  const writes: Array<{ destination: ResumableDestination }> = []

  const { user } = mount(
    [{ ...destination, position: { tab: "changes", file: "third.ts", order: "tour" } }],
    {
      handlers: {
        WatchTour: (payload, options) => Stream.fromEffect(hold(watches)(payload, options)),
        SavePlace: recording(writes),
      },
    },
  )

  await user.click(await screen.findByRole("link", { name: /^Continue / }))
  const watch = await next(watches)
  expect(screen.queryByRole("tabpanel", { name: "Changes" })).toBeNull()

  await act(async () =>
    watch.answer(Effect.succeed({ tour: savedTour(chapters), job: { status: "finished" } })),
  )

  const tour = await screen.findByLabelText("Tour Chapters")
  const later = within(tour).getByRole("region", { name: "Later Chapter" })
  const navigation = within(later).getByRole("navigation", { name: "Files in Later Chapter" })
  await waitFor(() => expect(tour.scrollTop).toBe(880))
  expect(
    within(navigation)
      .getByRole("button", { name: /third.ts/ })
      .getAttribute("aria-current"),
  ).toBe("location")
  fireEvent.scroll(tour)
  await waitFor(() => expect(writes.length).toBeGreaterThan(0))
  expect(
    writes.every(
      ({ destination: value }) =>
        value.area === "reviews" &&
        value.position.tab === "changes" &&
        value.position.file === "third.ts",
    ),
  ).toBe(true)
})

it("keeps tracking the Tour after Reload removes the selected file", async () => {
  mockTourGeometry()

  const writes: Array<{ destination: ResumableDestination }> = []

  const { user, call } = mount(
    [{ ...destination, position: { tab: "changes", file: "third.ts", order: "tour" } }],
    {
      seed: Effect.andThen(
        seedTour(pullRequestRef, savedTour(chapters)),
        seedPullRequestJob("tour", pullRequestRef, { status: "finished" }),
      ),
      handlers: { SavePlace: recording(writes) },
    },
  )

  await user.click(await screen.findByRole("link", { name: /^Continue / }))
  const initial = await screen.findByLabelText("Tour Chapters")
  await waitFor(() => expect(initial.scrollTop).toBe(880))
  await call(() =>
    Effect.map(fakePullRequest(), (pullRequest) =>
      pullRequest.push(diff("h2", ["first.ts", "second.ts"])),
    ),
  )
  await user.click(screen.getByRole("button", { name: "Reload" }))
  await waitFor(() => expect(screen.getByLabelText("Tour Chapters")).not.toBe(initial))

  const tour = screen.getByLabelText("Tour Chapters")
  expect(within(tour).queryByRole("button", { name: /third.ts/ })).toBeNull()
  expect(within(tour).queryByRole("region", { name: "Everything else" })).toBeNull()
  tour.scrollTop = 900
  fireEvent.scroll(tour)

  await waitFor(() =>
    expect(writes.at(-1)?.destination).toMatchObject({
      revision: { base: revision.base, head: "h2" },
      position: { tab: "changes", file: "second.ts", order: "tour" },
    }),
  )
})

it("continues the newest work even while an older destination is still saving", async () => {
  const calls: Array<HeldCall<"SavePlace">> = []

  const { user } = mount([destination], {
    seed: Effect.map(FakeGitHub, (github) =>
      github.seedPullRequest({
        owner: pullRequestRef.owner,
        repo: pullRequestRef.repo,
        number: 43,
        title: "Another piece of work",
        base: base(revision.base, paths),
        ...diff("h43", paths),
      }),
    ),
    handlers: { SavePlace: hold(calls) },
  })

  await user.click(await screen.findByRole("link", { name: /^Continue / }))
  const first = await next(calls)
  await user.click(screen.getByRole("button", { name: "Back to PRs" }))
  await user.type(
    await screen.findByRole("textbox", { name: "Open a PR" }),
    "https://github.com/octo-org/hello-world/pull/43",
  )
  await user.keyboard("{Enter}")
  await screen.findByRole("heading", { name: "Another piece of work #43" })
  await user.click(screen.getByRole("link", { name: "Dashboard" }))
  await screen.findByRole("link", { name: "Continue octo-org/hello-world#43" })
  expect(screen.queryByRole("link", { name: "Continue octo-org/hello-world#42" })).toBeNull()

  first.proceed()
  const second = await next(calls)
  expect(second.payload.destination).toMatchObject({ pullRequest: { number: 43 } })
  await user.click(screen.getByRole("link", { name: "Continue octo-org/hello-world#43" }))
  await screen.findByRole("heading", { name: "Another piece of work #43" })
  second.proceed()
})

it("opens Overview with an explanation when the saved Revision changed", async () => {
  const { user } = mount([
    { ...destination, revision: new Revision({ base: revision.base, head: "old" }) },
  ])

  await user.click(await screen.findByRole("link", { name: /^Continue / }))
  await screen.findByText(
    "This PR changed since you last read it. Opened Overview at its current Revision.",
  )
  expect(screen.getByRole("tab", { name: "Overview" }).getAttribute("aria-selected")).toBe("true")
})

it("doesn't offer another GitHub identity's saved destination", async () => {
  mount([{ ...destination, login: "someone-else" }])

  await screen.findByRole("link", {
    name: "Browse pull requests",
    description: "No saved review for this account",
  })
  expect(screen.queryByRole("link", { name: /^Continue / })).toBeNull()
})

it("keeps Changes usable when the saved file is no longer in its diff", async () => {
  const { user } = mount([
    { ...destination, position: { tab: "changes", file: "missing.ts", order: "path" } },
  ])

  await user.click(await screen.findByRole("link", { name: /^Continue / }))
  await screen.findByText("The saved file isn't in this diff. Opened Changes from the start.")
  expect(screen.getByRole("tab", { name: "Changes" }).getAttribute("aria-selected")).toBe("true")
})

it("reports a failed position save and retries without interrupting the review", async () => {
  const saves: Array<HeldCall<"SavePlace">> = []
  const { user } = mount([destination], { handlers: { SavePlace: hold(saves) } })

  await user.click(await screen.findByRole("link", { name: /^Continue / }))
  ;(await next(saves)).answer(
    Effect.fail(new SavedPlaceError({ message: "Couldn't save your place. Try again." })),
  )
  const error = await findToast("Couldn't save your place")
  await user.click(within(error).getByRole("button", { name: "Retry" }))
  ;(await next(saves)).proceed()
  expect(screen.getByRole("tab", { name: "Changes" }).getAttribute("aria-selected")).toBe("true")
})

it("updates the Saved place immediately and writes only the latest destination after scrolling settles", async () => {
  const writes: Array<{ destination: ResumableDestination }> = []
  const registry = testRegistry({ handlers: { SavePlace: recording(writes) } })
  registry.mount(savedDestinationsAtom)
  const saved = () => Option.getOrNull(AsyncResult.value(registry.get(savedDestinationsAtom)))

  await waitFor(() => expect(saved()).toEqual([]))

  const overview: ResumableDestination = { ...destination, position: { tab: "overview" } }

  const last: ResumableDestination = {
    ...destination,
    position: { tab: "files", file: "README.md" },
  }

  rememberPlace(registry, destination)
  rememberPlace(registry, overview)
  rememberPlace(registry, last)
  expect(saved()).toEqual([last])
  expect(writes).toEqual([])

  await waitFor(() => expect(writes.map(({ destination: value }) => value)).toEqual([last]))
})

it.each([
  {
    leave: "Dashboard",
    go: (user: UserEvent) => user.click(screen.getByRole("link", { name: "Dashboard" })),
    arrived: () => screen.findByRole("main", { name: "Dashboard" }),
  },
  {
    leave: "Activity",
    go: (user: UserEvent) => user.click(screen.getByRole("link", { name: "Activity" })),
    arrived: () => screen.findByRole("main", { name: "Activity" }),
  },
  {
    leave: "Back to PRs",
    go: (user: UserEvent) => user.click(screen.getByRole("button", { name: "Back to PRs" })),
    arrived: () => screen.findByRole("textbox", { name: "Open a PR" }),
  },
])("writes the pending reviews Saved place when leaving to $leave", async ({ go, arrived }) => {
  const saves: Array<HeldCall<"SavePlace">> = []
  const { user } = mount([destination], { handlers: { SavePlace: hold(saves) } })

  await user.click(await screen.findByRole("link", { name: /^Continue / }))
  ;(await next(saves)).proceed()
  await user.click(await screen.findByRole("tab", { name: "Overview" }))
  expect(saves).toHaveLength(0)

  await go(user)
  const flushed = await next(saves)
  expect(flushed.payload.destination).toMatchObject({
    area: "reviews",
    position: { tab: "overview" },
  })
  flushed.proceed()
  await arrived()
})

it("flushes a pending Saved place without waiting for the debounce", async () => {
  const writes: Array<{ destination: ResumableDestination }> = []
  const registry = testRegistry({ handlers: { SavePlace: recording(writes) } })
  registry.mount(savedDestinationsAtom)

  await waitFor(() =>
    expect(Option.getOrNull(AsyncResult.value(registry.get(savedDestinationsAtom)))).toEqual([]),
  )
  rememberPlace(registry, destination)
  expect(writes).toEqual([])
  flushPlaces(registry)
  await waitFor(() => expect(writes.map(({ destination: value }) => value)).toEqual([destination]))
})

it("serializes saves and skips intermediate positions while an earlier save is in flight", async () => {
  const calls: Array<HeldCall<"SavePlace">> = []
  const registry = testRegistry({ handlers: { SavePlace: hold(calls) } })
  registry.mount(savedDestinationsAtom)
  const saved = () => Option.getOrNull(AsyncResult.value(registry.get(savedDestinationsAtom)))

  await waitFor(() => expect(saved()).toEqual([]))
  rememberPlace(registry, destination)
  const first = await next(calls)
  rememberPlace(registry, { ...destination, position: { tab: "overview" } })

  const last: ResumableDestination = {
    ...destination,
    position: { tab: "files", file: "README.md" },
  }

  rememberPlace(registry, last)
  expect(calls).toHaveLength(0)
  expect(saved()).toEqual([last])

  first.proceed()
  const second = await next(calls)
  expect(second.payload.destination).toEqual(last)
  expect(saved()).toEqual([last])
  second.proceed()
  await waitFor(() => expect(saved()).toEqual([last]))
})

it("keeps one destination per area, newest first", async () => {
  const registry = testRegistry()
  registry.mount(savedDestinationsAtom)
  const opened: ResumableDestination = { area: "threads", threadId: thread.id }

  const later: ResumableDestination = {
    ...destination,
    position: { tab: "files", file: "README.md" },
  }

  rememberPlace(registry, destination)
  rememberPlace(registry, opened)
  rememberPlace(registry, later)
  await waitFor(() =>
    expect(Option.getOrNull(AsyncResult.value(registry.get(savedDestinationsAtom)))).toEqual([
      later,
      opened,
    ]),
  )
  await waitFor(async () =>
    expect(
      new Set(
        (await callBackend(registry, (backend) => backend.GetSavedPlaces())).map(
          (place) => place.destination,
        ),
      ),
    ).toEqual(new Set([later, opened])),
  )
})
