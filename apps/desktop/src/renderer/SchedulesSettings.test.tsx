// @vitest-environment happy-dom
import { OnceSchedule, ScheduleSubject, scheduleEventKinds, Subscription } from "@glass/contracts"
import { cleanup, screen, waitFor, within } from "@testing-library/react"
import { DateTime, Effect } from "effect"
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test"
import { SchedulesSettings } from "./SchedulesSettings"
import { thread } from "../../test/thread"
import { seedGlobalChat, seedSubscriptions, seedThreads } from "../../test/testBackend"
import { renderWithBackend } from "../../test/app"

afterEach(cleanup)

beforeEach(() => {
  vi.stubEnv("TZ", "America/Los_Angeles")
})

const globalChat = "global-chat"

const schedule = (id: string, subscriber: string, note: string, at: string) =>
  new Subscription({
    id,
    subscriber,
    source: "clock",
    subject: ScheduleSubject.make({
      id: `schedule-${id}`,
      when: OnceSchedule.make({ at: DateTime.makeUnsafe(at) }),
    }),
    kinds: scheduleEventKinds,
    note,
  })

const created = DateTime.makeUnsafe("2026-11-01T00:00:00.000Z")

const mountSettings = () =>
  renderWithBackend(<SchedulesSettings />, {
    seed: Effect.gen(function* () {
      yield* seedThreads([thread])
      yield* seedGlobalChat(globalChat)
      yield* seedSubscriptions(
        [
          schedule(
            "ci",
            thread.id,
            "Check whether CI is through\nThen tell me what failed",
            "2027-11-28T17:20:00Z",
          ),
          schedule("prs", globalChat, "Go through my open PRs", "2027-11-29T17:00:00Z"),
        ],
        { createdAt: created, dueAfter: created },
      )
    }),
  })

const shownSchedules = async () =>
  within(await screen.findByRole("list", { name: "Schedules" }))
    .getAllByRole("listitem")
    .map((item) => item.textContent)

it("lists every Schedule with its note's first line, its subscriber, and when it is next due", async () => {
  mountSettings()

  expect(await shownSchedules()).toEqual([
    expect.stringMatching(/^Check whether CI is throughagent\/swift-otter · Due Nov 28, 9:20\b/),
    expect.stringMatching(/^Go through my open PRsGlobal chat · Due Nov 29, 9:00\b/),
  ])
})

it("ends a Schedule from Settings, given its subscriber", async () => {
  const { user } = mountSettings()

  await user.click(
    await screen.findByRole("button", { name: "End the Schedule Go through my open PRs" }),
  )

  await waitFor(async () =>
    expect(await shownSchedules()).toEqual([expect.stringMatching(/^Check whether CI is through/)]),
  )
})
