// @vitest-environment happy-dom
import {
  ChangesRequestedEvent,
  ChecksFailedEvent,
  ChecksPassedEvent,
  CronSchedule,
  defaultSubscriptionKinds,
  EverySchedule,
  type Event,
  LoggedEvent,
  MergeConflictEvent,
  OnceSchedule,
  PullRequestMergedEvent,
  PullRequestOpen,
  PullRequestRef,
  PullRequestSubject,
  ReviewFeedbackEvent,
  ScheduleDueEvent,
  ScheduleSubject,
  type ScheduleWhen,
  Subscription,
  TextPart,
  ThreadPullRequest,
  TurnDone,
  Update,
} from "@glass/contracts"
import { screen, waitFor, within } from "@testing-library/react"
import { DateTime, Duration, Effect, Stream, SubscriptionRef } from "effect"
import { beforeEach, expect, it, vi } from "vite-plus/test"
import { turnEvents, thread } from "../../test/thread"
import { mount } from "../../test/threadApp"
import { seedSubscriptions, seedTranscript } from "../../test/testBackend"

const own = new PullRequestRef({ owner: "glass-demo", repo: "greeter", number: 264 })

const dependencyRef = new PullRequestRef({ owner: "glass-demo", repo: "greeter", number: 7 })

const ownSubscription = new Subscription({
  id: "own",
  subscriber: thread.id,
  source: "github",
  subject: PullRequestSubject.make({ pullRequest: own }),
  kinds: [...defaultSubscriptionKinds, "ChecksPassed"],
  note: "Keep it green",
})

const dependency = new Subscription({
  id: "dependency",
  subscriber: thread.id,
  source: "github",
  subject: PullRequestSubject.make({ pullRequest: dependencyRef }),
  kinds: ["PullRequestMerged"],
  note: "Go on once it merges",
})

const schedule = new Subscription({
  id: "schedule",
  subscriber: thread.id,
  source: "clock",
  subject: ScheduleSubject.make({
    id: "schedule-1",
    when: OnceSchedule.make({ at: DateTime.makeUnsafe("2094-11-28T17:20:00Z") }),
  }),
  kinds: ["ScheduleDue"],
  note: "Check whether CI is through\nThen tell me what failed",
})

beforeEach(() => {
  vi.stubEnv("TZ", "America/Los_Angeles")
})

const repeating = (id: string, when: ScheduleWhen, note: string) =>
  new Subscription({
    id,
    subscriber: thread.id,
    source: "clock",
    subject: ScheduleSubject.make({ id: `${id}-schedule`, when }),
    kinds: ["ScheduleDue"],
    note,
  })

const subscribed = (subscriptions: ReadonlyArray<Subscription>) =>
  seedSubscriptions(subscriptions, {
    createdAt: thread.createdAt,
    dueAfter: DateTime.makeUnsafe("2094-11-28T17:00:00Z"),
  })

const mountSubscribed = (
  shown: ReadonlyArray<Subscription> = [ownSubscription, dependency, schedule],
) => mount({ seed: subscribed(shown) })

const shownSubscriptions = async () => {
  const list = await screen.findByRole("list", { name: "Subscriptions" })

  return within(list)
    .getAllByRole("listitem")
    .map((item) => item.textContent)
}

it("shows a Thread's Subscriptions in its details: each PR on one line with its kinds in a tooltip, and each Schedule with its note's first line, how it repeats, and when it is next due", async () => {
  const { user } = mountSubscribed([
    ownSubscription,
    dependency,
    schedule,
    repeating("every", EverySchedule.make({ interval: Duration.minutes(90) }), "Check the deploy"),
    repeating("cron", CronSchedule.make({ line: "0 9 * * 1-5" }), "Go through my PRs"),
  ])

  await user.click(await screen.findByRole("button", { name: "Details" }))

  await waitFor(async () => expect(await shownSubscriptions()).toHaveLength(5))
  expect(await shownSubscriptions()).toEqual([
    "glass-demo/greeter#264",
    "glass-demo/greeter#7",
    expect.stringMatching(/^Check whether CI is throughDue Nov 28, 9:20\b/),
    expect.stringMatching(/^Check the deployEvery 1h 30m · Due Nov 28, 10:30\b/),
    expect.stringMatching(/^Go through my PRsCron 0 9 \* \* 1-5 · Due Nov 29, 9:00\b/),
  ])

  await user.hover(screen.getByText("glass-demo/greeter#7"))
  await screen.findByText("merged")
})

it("subscribes the Thread to its open PR, and ends that, with only the toggle beside the PR, whatever its kinds", async () => {
  const subscriptions = await Effect.runPromise(
    SubscriptionRef.make<ReadonlyArray<Subscription>>([dependency]),
  )

  const { user } = mount({
    handlers: {
      WatchThreadPullRequests: () =>
        Stream.succeed([
          new ThreadPullRequest({
            threadId: thread.id,
            ref: own,
            url: "https://github.com/glass-demo/greeter/pull/264",
            title: "Greet by name",
            state: PullRequestOpen.make({ checks: "failing" }),
          }),
        ]),
      WatchSubscriptions: () => SubscriptionRef.changes(subscriptions),
      SubscribeToPullRequest: () =>
        SubscriptionRef.set(subscriptions, [dependency, ownSubscription]),
      EndSubscription: ({ subscriptionId }) =>
        SubscriptionRef.update(subscriptions, (all) =>
          all.filter(({ id }) => id !== subscriptionId),
        ),
    },
  })

  await user.click(await screen.findByRole("button", { name: "Details" }))
  const toggle = await screen.findByRole("button", { name: "Subscribe this Thread to #264" })
  expect(toggle.getAttribute("aria-pressed")).toBe("false")

  await user.click(toggle)
  await waitFor(() => expect(toggle.getAttribute("aria-pressed")).toBe("true"))
  expect(await shownSubscriptions()).toEqual(["glass-demo/greeter#7"])
  await user.unhover(toggle)
  await user.hover(toggle)
  await screen.findByText(/^Tells this Thread about .*, passing checks$/)

  await user.click(toggle)
  await waitFor(() => expect(toggle.getAttribute("aria-pressed")).toBe("false"))
})

it("ends a Subscription from the Thread's details", async () => {
  const { user } = mountSubscribed()
  await user.click(await screen.findByRole("button", { name: "Details" }))

  await user.click(
    await screen.findByRole("button", { name: "End the Subscription to glass-demo/greeter#7" }),
  )

  await waitFor(async () => expect(await shownSubscriptions()).toHaveLength(2))
  expect((await shownSubscriptions())[0]).toContain("glass-demo/greeter#264")
})

it("shows an Update as a Turn Glass started, listing each PR with its Events and each Schedule with its note's first line and whether it came due late", async () => {
  const at = DateTime.makeUnsafe("2026-11-25T12:00:00Z")
  const comment = { id: "PRRC_1", author: "alice", body: "Rename this." }

  const logged = (id: number, event: Event) =>
    new LoggedEvent({ id, source: "github", occurredAt: at, event })

  mount({
    seed: seedTranscript(
      thread.id,
      turnEvents({
        id: "update-1",
        message: "",
        context: Update.make({
          subscriptions: [
            {
              subscriptionId: ownSubscription.id,
              subject: ownSubscription.subject,
              note: ownSubscription.note,
              events: [
                logged(
                  1,
                  ChecksFailedEvent.make({
                    pullRequest: own,
                    head: "h1",
                    checks: [
                      { name: "lint", url: "https://ci.test/lint/1" },
                      { name: "test", url: null },
                    ],
                  }),
                ),
                logged(2, ChecksPassedEvent.make({ pullRequest: own, head: "h1" })),
                logged(
                  3,
                  ReviewFeedbackEvent.make({
                    pullRequest: own,
                    reviewThreads: [
                      { id: "PRRT_1", path: "src/greet.ts", line: 12, comments: [comment] },
                    ],
                  }),
                ),
                logged(4, ChangesRequestedEvent.make({ pullRequest: own, reviewers: ["alice"] })),
                logged(5, MergeConflictEvent.make({ pullRequest: own, base: "b0" })),
              ],
            },
            {
              subscriptionId: dependency.id,
              subject: dependency.subject,
              note: dependency.note,
              events: [
                logged(
                  6,
                  PullRequestMergedEvent.make({ pullRequest: dependencyRef, mergedAt: at }),
                ),
              ],
            },
            {
              subscriptionId: schedule.id,
              subject: schedule.subject,
              note: schedule.note,
              events: [
                new LoggedEvent({
                  id: 7,
                  source: "clock",
                  occurredAt: at,
                  event: ScheduleDueEvent.make({ dueAt: at, late: true }),
                }),
              ],
            },
          ],
        }),
        sentAt: at,
        ended: { at, ending: TurnDone.make({}) },
        parts: [TextPart.make({ text: "Fixed lint and renamed it." })],
      }),
    ),
  })

  await screen.findByText("Fixed lint and renamed it.")
  const update = within(screen.getByRole("list", { name: "Update from Glass" }))

  expect(update.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    "glass-demo/greeter#264: 2 checks failed, checks passed, 1 Review thread waits for a reply, alice requested changes, a merge conflict",
    "glass-demo/greeter#7: merged",
    "Check whether CI is through: came due late",
  ])
  expect(screen.queryByText("Rename this.")).toBeNull()
})
