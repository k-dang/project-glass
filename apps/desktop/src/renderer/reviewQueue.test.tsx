// @vitest-environment happy-dom
import {
  type Activity,
  ActivityPullRequest,
  PullRequestOpened,
  PullRequestRef,
  referenceKey,
  Revision,
  TourFailure,
  type TourState,
} from "@glass/contracts"
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  waitForElementToBeRemoved,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { DateTime, Effect, Predicate, Stream, SubscriptionRef } from "effect"
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test"
import { findToast } from "../../test/toast"
import { openReview } from "../../test/finishReview"
import { ago, base, diff, known, type Known } from "../../test/pullRequests"
import {
  combined,
  FakeGitHub,
  type HeldCall,
  hold,
  next,
  type TestBackend,
  recording,
} from "../../test/testBackend"
import { mountApp } from "../../test/app"

const greet = known({ owner: "octo-org", repo: "glass" }, 42, "Greet the world")

const wave = known({ owner: "mona", repo: "elsewhere" }, 7, "Wave at the world")

const fibers = known({ owner: "effect-ts", repo: "effect" }, 9, "Speed up fibers")

const revisionOf = (pr: Known) => new Revision({ base: "base000", head: `head-${pr.ref.number}` })

const seedPullRequests = (states: ReadonlyMap<Known, "CLOSED" | "MERGED"> = new Map()) =>
  Effect.map(FakeGitHub, (github) => {
    for (const pr of [greet, wave, fibers])
      github.seedPullRequest({
        owner: pr.ref.owner,
        repo: pr.ref.repo,
        number: pr.ref.number,
        title: pr.title,
        state: states.get(pr) ?? "OPEN",
        updatedAt: ago(60 * 60 * 1000),
        base: base(revisionOf(pr).base),
        ...diff(revisionOf(pr).head),
      })
  })

const openedActivity = (pr: Known) =>
  PullRequestOpened.make({
    pullRequest: new ActivityPullRequest({
      ref: pr.ref,
      title: pr.title,
      revision: revisionOf(pr),
    }),
  })

const mount = (
  queued: ReadonlyArray<Known>,
  {
    states,
    openedSinceQueued = [],
    ...backend
  }: TestBackend & {
    readonly states?: ReadonlyMap<Known, "CLOSED" | "MERGED">
    readonly openedSinceQueued?: ReadonlyArray<Known>
  } = {},
) => {
  return mountApp(
    combined(
      {
        seed: seedPullRequests(states),
        setup: (client) =>
          Effect.gen(function* () {
            yield* client.AddToReviewQueue({ references: queued.map(({ ref }) => ref) })

            for (const pr of openedSinceQueued) yield* client.RecordActivity(openedActivity(pr))
          }),
      },
      backend,
    ),
  )
}

beforeEach(() => {
  window.history.replaceState(null, "", "#/reviews")
})

afterEach(() => {
  vi.useRealTimers()
  cleanup()
  window.history.replaceState(null, "", "#/")
})

const openQueue = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await screen.findByRole("tab", { name: /^Review queue/ }))

  return screen.findByRole("tabpanel", { name: /^Review queue/ })
}

const field = () =>
  screen.getByRole<HTMLInputElement>("textbox", { name: "Add to the Review queue" })

const note = () => screen.getByRole("status", { name: "Review queue field status" })

const rows = (panel: HTMLElement) =>
  within(within(panel).getByRole("list", { name: "Review queue" }))
    .getAllByRole("button", { name: /world|fibers/ })
    .map((row) => row.textContent)

it("queues every PR in a paste at once, and reports duplicates and problems", async () => {
  const { user } = mount([])
  const tab = await screen.findByRole("tab", { name: /^Review queue/ })
  expect(tab.textContent).toBe("Review queue")
  const panel = await openQueue(user)
  await within(panel).findByText("Your Review queue is empty")

  await user.click(field())
  await user.paste(`Could you look at ${greet.url} and mona/elsewhere#7 today?`)
  await waitFor(() => expect(field().value).toBe(""))
  expect(note().textContent).toBe("")
  await waitFor(() =>
    expect(rows(panel)).toEqual([
      expect.stringMatching(/Greet the worldglass#42/),
      expect.stringMatching(/Wave at the worldelsewhere#7/),
    ]),
  )
  expect(tab.textContent).toBe("Review queue2")

  await user.paste(`OCTO-ORG/Glass#42 and ${fibers.url}`)
  await waitFor(() => expect(note().textContent).toBe("1 already queued"))
  await user.paste("octo-org/glass#42")
  await waitFor(() => expect(note().textContent).toBe("Already queued"))

  await user.type(field(), "nobody/nothing#1{Enter}")
  await waitFor(() => expect(note().textContent).toBe("Couldn't find nobody/nothing#1"))
  expect(field().value).toBe("nobody/nothing#1")

  await user.clear(field())
  await user.type(field(), "just some words{Enter}")
  expect(note().textContent).toBe("Not a PR link")
  expect(rows(panel)).toHaveLength(3)
})

it("marks unopened and finished PRs, and Undo puts a removed PR back in its place", async () => {
  window.history.replaceState(null, "", "#/reviews?list=queue")

  const { user } = mount([greet, wave, fibers], {
    states: new Map([
      [wave, "MERGED"],
      [fibers, "CLOSED"],
    ]),
    openedSinceQueued: [greet, fibers],
  })

  const panel = await screen.findByRole("tabpanel", { name: /^Review queue/ })
  await within(panel).findByRole("button", { name: /Greet the world/ })
  expect(rows(panel)).toEqual([
    expect.not.stringMatching(/Not opened|Merged|Closed/),
    expect.stringMatching(/Not opened.*Wave at the world.*Merged/),
    expect.stringMatching(/^(?!.*Not opened).*Speed up fibers.*Closed/),
  ])

  await user.click(
    screen.getByRole("button", { name: "Remove mona/elsewhere#7 from the Review queue" }),
  )
  await waitFor(() => expect(rows(panel)).toHaveLength(2))
  await user.click(await screen.findByRole("button", { name: "Undo" }))
  await waitFor(() =>
    expect(rows(panel)).toEqual([
      expect.stringContaining("Greet the world"),
      expect.stringContaining("Wave at the world"),
      expect.stringContaining("Speed up fibers"),
    ]),
  )
})

const savedTour = (head: string): TourState => ({
  tour: {
    revision: new Revision({ base: "base000", head }),
    writtenAt: DateTime.makeUnsafe("2026-10-01T00:00:00Z"),
    intent: "Explain the change.",
    chapters: [],
    everythingElse: [],
  },
  job: { status: "finished" },
})

it("shows where each queued PR's Tour stands as it changes", async () => {
  window.history.replaceState(null, "", "#/reviews?list=queue")

  const greetTour = Effect.runSync(
    SubscriptionRef.make<TourState>({ tour: null, job: { status: "waiting" } }),
  )

  const failed: TourState = {
    tour: null,
    job: {
      status: "failed",
      reason: new TourFailure({
        reason: "not-ready",
        message: "Claude Code is not signed in.",
        runner: null,
      }),
    },
  }

  const states = new Map([
    [referenceKey(greet.ref), SubscriptionRef.changes(greetTour)],
    [referenceKey(wave.ref), Stream.make(failed)],
    [referenceKey(fibers.ref), Stream.make(savedTour("older-head"))],
  ])

  mount([greet, wave, fibers], {
    handlers: { WatchTour: ({ pullRequest }) => states.get(referenceKey(pullRequest))! },
  })

  const panel = await screen.findByRole("tabpanel", { name: /^Review queue/ })

  const row = async (name: RegExp) =>
    expect(await within(panel).findByRole("button", { name })).toBeTruthy()

  await row(/Tour waiting Greet the world/)
  await row(/Tour failed: Claude Code is not signed in\. Wave at the world/)
  await row(/Tour outdated Speed up fibers/)

  const startedAt = Date.now()
  await Effect.runPromise(
    SubscriptionRef.set(greetTour, {
      tour: null,
      job: { status: "writing", startedAt, runner: null },
    }),
  )
  await row(/Writing Tour.* Greet the world/)
  await Effect.runPromise(SubscriptionRef.set(greetTour, savedTour(revisionOf(greet).head)))
  await row(/Tour ready Greet the world/)
})

const bar = () => screen.getByRole("region", { name: "Review queue" })

const showing = (title: string) =>
  screen.findByRole("heading", { level: 1, name: new RegExp(`^${title} #`) })

it("steps through the Review queue with ⌘] and ⌘}, and Back to PRs returns to the Review queue tab", async () => {
  window.history.replaceState(null, "", "#/reviews?list=queue")
  const { user } = mount([greet, wave, fibers])

  await user.click(await screen.findByRole("button", { name: /Wave at the world/ }))
  await showing("Wave at the world")
  expect(bar().textContent).toContain("2 of 3")
  const dots = within(bar()).getByRole("list", { name: "Review queue order" })

  expect(
    within(dots)
      .getAllByRole("button")
      .map((dot) => [dot.getAttribute("aria-label"), dot.getAttribute("aria-current")]),
  ).toEqual([
    ["Greet the world", null],
    ["Wave at the world", "true"],
    ["Speed up fibers", null],
  ])

  await user.click(within(dots).getByRole("button", { name: "Greet the world" }))
  await showing("Greet the world")
  expect(bar().textContent).toContain("1 of 3")
  await user.click(within(bar()).getByRole("button", { name: "Next PR" }))
  await showing("Wave at the world")

  await user.keyboard("{Meta>}{Shift>}[BracketRight]{/Shift}{/Meta}")
  await showing("Speed up fibers")
  fireEvent.keyDown(window, {
    key: "}",
    code: "BracketRight",
    metaKey: true,
    shiftKey: true,
  })
  await showing("Greet the world")
  expect(bar().textContent).toContain("1 of 3")

  await user.click(within(bar()).getByRole("button", { name: "Remove & next" }))
  await showing("Wave at the world")
  await waitFor(() => expect(bar().textContent).toContain("1 of 2"))

  await user.keyboard("{Meta>}]{/Meta}")
  await showing("Speed up fibers")
  await waitFor(() => expect(bar().textContent).toContain("1 of 1"))
  expect(within(bar()).queryByRole("button", { name: "Next PR" })).toBeNull()

  await user.click(within(bar()).getByRole("button", { name: /^Remove/ }))
  await waitFor(() => expect(screen.queryByRole("region", { name: "Review queue" })).toBeNull())
  await showing("Speed up fibers")

  await user.click(screen.getByRole("button", { name: "Back to PRs" }))
  const tab = await screen.findByRole("tab", { name: /^Review queue/ })
  expect(tab.getAttribute("aria-selected")).toBe("true")
  await screen.findByText("Your Review queue is empty")
})

it("loads the next queued PR while the user reviews one, keeps it however long that takes, and records it opened only once shown", async () => {
  window.history.replaceState(null, "", "#/reviews?list=queue")
  const loads: Array<{ pullRequest: PullRequestRef }> = []
  const activities: Array<Activity> = []

  const { user } = mount([greet, wave], {
    handlers: { LoadPullRequest: recording(loads), RecordActivity: recording(activities) },
  })

  const loaded = () => loads.map(({ pullRequest }) => pullRequest.number)

  const opened = () =>
    activities.flatMap((activity) =>
      Predicate.isTagged(activity, "PullRequestOpened") ? [activity.pullRequest.title] : [],
    )

  await user.click(await screen.findByRole("button", { name: /Greet the world/ }))
  await showing("Greet the world")
  await waitFor(() => expect(loaded()).toEqual([greet.ref.number, wave.ref.number]))
  expect(opened()).toEqual(["Greet the world"])

  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(Date.now() + 60 * 60_000)

  await user.click(within(bar()).getByRole("button", { name: "Next PR" }))
  await showing("Wave at the world")
  await waitFor(() => expect(opened()).toEqual(["Greet the world", "Wave at the world"]))
  await waitFor(() =>
    expect(loaded()).toEqual([greet.ref.number, wave.ref.number, greet.ref.number]),
  )
})

it.each(["Review queue", "Review"])(
  "keeps the next PR when the %s arrives first",
  async (first) => {
    window.history.replaceState(null, "", "#/reviews?list=queue")
    const submissions: Array<HeldCall<"SubmitReview">> = []

    const { user, call } = mount([greet, wave, fibers], {
      handlers: { SubmitReview: hold(submissions) },
    })

    await user.click(await screen.findByRole("button", { name: /Wave at the world/ }))
    await showing("Wave at the world")
    const queueBar = bar()

    await user.type(await openReview(user), "Looks good")
    await user.click(screen.getByRole("button", { name: /^Submit Review/ }))
    const submission = await next(submissions)

    const remove = () => call((client) => client.RemoveFromReviewQueue({ reference: wave.ref }))

    if (first === "Review queue") {
      const removed = waitForElementToBeRemoved(queueBar)

      await remove()
      await removed
      submission.answer(Effect.void)
    } else {
      submission.answer(Effect.void)
      await findToast("Review submitted")
      await remove()
    }

    await waitFor(() => expect(bar().textContent).toContain("Reviewed · out of the Review queue"))
    await user.click(within(bar()).getByRole("button", { name: "Next PR" }))
    await showing("Speed up fibers")
  },
)

it("keeps the bar while a reviewed PR stays open, offering the next one, until the user leaves it", async () => {
  window.history.replaceState(null, "", "#/reviews?list=queue")
  const { user } = mount([greet, wave])

  await user.click(await screen.findByRole("button", { name: /Greet the world/ }))
  await showing("Greet the world")
  await user.type(await openReview(user), "Looks good")
  await user.click(screen.getByRole("button", { name: /^Submit Review/ }))
  await waitFor(() => expect(bar().textContent).toContain("Reviewed · out of the Review queue"))

  await user.click(screen.getByRole("link", { name: "Settings" }))
  await user.click(screen.getByRole("link", { name: "Reviews" }))
  await showing("Greet the world")
  expect(bar().textContent).toContain("Reviewed · out of the Review queue")

  await user.click(within(bar()).getByRole("button", { name: "Next PR" }))
  await showing("Wave at the world")
  expect(bar().textContent).toContain("1 of 1")
  await user.click(within(bar()).getByRole("button", { name: /^Remove/ }))
  await waitFor(() => expect(screen.queryByRole("region", { name: "Review queue" })).toBeNull())

  await user.click(screen.getByRole("button", { name: "Back to PRs" }))
  await user.click(await screen.findByRole("textbox", { name: "Add to the Review queue" }))
  await user.paste(greet.url)
  await user.click(await screen.findByRole("button", { name: /Greet the world/ }))
  await showing("Greet the world")
  expect(bar().textContent).toContain("1 of 1")
  await user.click(within(bar()).getByRole("button", { name: /^Remove/ }))
  await waitFor(() => expect(screen.queryByRole("region", { name: "Review queue" })).toBeNull())
})

it("adds PRs to the Review queue from the bar without leaving the PR under review", async () => {
  window.history.replaceState(null, "", "#/reviews?list=queue")
  const { user } = mount([greet])

  await user.click(await screen.findByRole("button", { name: /Greet the world/ }))
  await showing("Greet the world")
  expect(bar().textContent).toContain("1 of 1")

  await user.click(within(bar()).getByRole("button", { name: "Add" }))
  await user.click(await screen.findByRole("textbox", { name: "Add to the Review queue" }))
  await user.paste(greet.url)
  await waitFor(() => expect(note().textContent).toBe("Already queued"))

  await user.paste(`${wave.url} ${fibers.url}`)
  await waitFor(() => expect(bar().textContent).toContain("1 of 3"))
  await waitFor(() =>
    expect(screen.queryByRole("textbox", { name: "Add to the Review queue" })).toBeNull(),
  )
  await showing("Greet the world")
})

it("offers the open PR's Review queue actions in the Command menu, and drops them after leaving", async () => {
  window.history.replaceState(null, "", "#/reviews?list=queue")
  const { user } = mount([greet, wave, fibers])

  await user.click(await screen.findByRole("button", { name: /Wave at the world/ }))
  await showing("Wave at the world")
  await user.keyboard("{Control>}k{/Control}")
  const menu = await screen.findByRole("dialog", { name: "Command menu" })
  expect(
    within(menu).getByRole("option", { name: /Remove from Review queue & open the next PR/ }),
  ).toBeTruthy()
  await user.keyboard("next queued{Enter}")
  await showing("Speed up fibers")

  await user.click(screen.getByRole("button", { name: "Back to PRs" }))
  await screen.findByRole("tab", { name: /^Review queue/ })
  await user.keyboard("{Control>}k{/Control}")
  const list = await screen.findByRole("dialog", { name: "Command menu" })
  expect(within(list).queryByRole("option", { name: /Next queued PR/ })).toBeNull()
  expect(within(list).getByRole("option", { name: /Inbox/ })).toBeTruthy()
})

it("queues PRs pasted into the Command menu in any area: Mod Enter for one, Enter for several", async () => {
  window.history.replaceState(null, "", "#/settings")
  const { user } = mount([greet])

  await screen.findByRole("heading", { name: "Settings" })
  await user.keyboard("{Control>}l{/Control}")
  await user.paste(wave.url)
  await user.keyboard("{Control>}{Enter}{/Control}")
  await findToast("Queued mona/elsewhere#7")
  expect(screen.getByRole("heading", { name: "Settings" })).toBeTruthy()

  await user.keyboard("{Control>}l{/Control}")
  await user.paste(`${greet.url} ${fibers.url}`)
  await screen.findByText(/Queue 2 PRs/)
  await user.keyboard("{Enter}")
  const added = within(await findToast("Queued effect-ts/effect#9"))
  expect(added.getByText("1 already queued")).toBeTruthy()

  await user.click(added.getByRole("button", { name: "View Review queue" }))
  const panel = await screen.findByRole("tabpanel", { name: /^Review queue/ })
  await waitFor(() => expect(rows(panel)).toHaveLength(3))
})

it("opens the PR last added to the Review queue with Enter in an empty Command menu", async () => {
  const { user } = mount([greet])
  const panel = await openQueue(user)

  const lastAdded = async (title: string) => {
    await waitFor(() => expect(rows(panel).at(-1)).toContain(title))
    await user.keyboard("{Control>}k{/Control}")
    const recent = await screen.findByRole("group", { name: "Recent" })

    return within(recent).getAllByRole("option")[0]?.textContent
  }

  await user.click(field())
  await user.paste(wave.url)
  expect(await lastAdded("Wave at the world")).toContain("Wave at the world")

  await user.paste(fibers.url)
  await user.keyboard("{Control>}{Enter}{/Control}")
  await findToast("Queued effect-ts/effect#9")
  expect(await lastAdded("Speed up fibers")).toContain("Speed up fibers")

  await user.keyboard("{Enter}")
  await waitFor(() => expect(window.location.hash).toContain("/reviews/effect-ts/effect/9"))
})
