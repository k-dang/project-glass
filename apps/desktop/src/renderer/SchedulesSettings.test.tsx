// @vitest-environment happy-dom
import {
  ListedSchedule,
  OnceSchedule,
  ScheduleSubject,
  GlobalChatSubscriber,
  ThreadSubscriber,
} from "@glass/contracts"
import { cleanup, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { DateTime, Effect, SubscriptionRef } from "effect"
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test"
import { backendLayerAtom } from "./backend"
import { SchedulesSettings } from "./SchedulesSettings"
import { testLayer } from "../../test/testBackend"
import { RegistryProvider } from "../../test/registry"

afterEach(cleanup)

beforeEach(() => {
  vi.stubEnv("TZ", "America/Los_Angeles")
})

const listed = (id: string, note: string, at: string, subscriber: ListedSchedule["subscriber"]) =>
  new ListedSchedule({
    id,
    subscriber,
    schedule: ScheduleSubject.make({
      id: `schedule-${id}`,
      when: OnceSchedule.make({ at: DateTime.makeUnsafe(at) }),
    }),
    note,
    nextDue: DateTime.makeUnsafe(at),
  })

const checkCi = listed(
  "ci",
  "Check whether CI is through\nThen tell me what failed",
  "2026-11-28T17:20:00Z",
  ThreadSubscriber.make({ id: "thread-1", name: "agent/fix-greeting" }),
)

const goThroughPrs = listed(
  "prs",
  "Go through my open PRs",
  "2026-11-29T17:00:00Z",
  GlobalChatSubscriber.make({ id: "global-chat" }),
)

const mountSettings = (schedules: ReadonlyArray<ListedSchedule>) => {
  const watched = Effect.runSync(SubscriptionRef.make(schedules))
  const ended: Array<{ subscriber: string; subscriptionId: string }> = []

  render(
    <RegistryProvider
      initialValues={[
        [
          backendLayerAtom,
          testLayer({
            WatchSchedules: () => SubscriptionRef.changes(watched),
            EndSubscription: (payload) =>
              Effect.sync(() => ended.push(payload)).pipe(
                Effect.andThen(
                  SubscriptionRef.update(watched, (all) =>
                    all.filter(({ id }) => id !== payload.subscriptionId),
                  ),
                ),
              ),
          }),
        ],
      ]}
    >
      <SchedulesSettings />
    </RegistryProvider>,
  )

  return { user: userEvent.setup(), ended }
}

const shownSchedules = async () =>
  within(await screen.findByRole("list", { name: "Schedules" }))
    .getAllByRole("listitem")
    .map((item) => item.textContent)

it("lists every Schedule with its note's first line, its subscriber, and when it is next due", async () => {
  mountSettings([checkCi, goThroughPrs])

  expect(await shownSchedules()).toEqual([
    expect.stringMatching(/^Check whether CI is throughagent\/fix-greeting · Due Nov 28, 9:20\b/),
    expect.stringMatching(/^Go through my open PRsGlobal chat · Due Nov 29, 9:00\b/),
  ])
})

it("ends a Schedule from Settings, given its subscriber", async () => {
  const { user, ended } = mountSettings([checkCi, goThroughPrs])

  await user.click(
    await screen.findByRole("button", { name: "End the Schedule Go through my open PRs" }),
  )

  await waitFor(async () => expect(await shownSchedules()).toHaveLength(1))
  expect(ended).toEqual([{ subscriber: "global-chat", subscriptionId: "prs" }])
})

it("shows nothing to end when there are no Schedules", async () => {
  mountSettings([])

  expect(await screen.findByText("No Schedules.")).toBeTruthy()
  expect(screen.queryByRole("button")).toBeNull()
})
