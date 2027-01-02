// @vitest-environment happy-dom
import {
  ListedSchedule,
  OnceSchedule,
  ScheduleSubject,
  StandingIdle,
  StandingSettled,
  StandingWaiting,
  StandingWorking,
  Thread,
  ThreadError,
  type ThreadStanding,
} from "@glass/contracts"
import { screen, waitFor, within } from "@testing-library/react"
import { DateTime, Effect, Stream } from "effect"
import { expect, it } from "vite-plus/test"
import {
  asksUser,
  idle,
  settleThreads,
  standingOf,
  thread,
  threadFields,
  askedAbout,
} from "../../test/thread"
import { mount } from "../../test/threadApp"
import { hold, next, seedThreads, type HeldCall, type TestBackend } from "../../test/testBackend"

const lead = new Thread({
  ...threadFields,
  id: "lead-1",
  name: "Greeter",
  lead: { mark: "rocket", color: "rose" },
})

const started = new Thread({ ...threadFields, id: "started-1", name: "Say hi", startedBy: lead.id })

const earlier = new Thread({ ...threadFields, id: "started-2", name: "Wave", startedBy: lead.id })

const due = DateTime.makeUnsafe("2026-12-01T09:00:00Z")

const scheduleOn = ({ id, name }: Thread, note: string) =>
  new ListedSchedule({
    id: `schedule-${id}`,
    thread: { id, name },
    schedule: ScheduleSubject.make({ id: `schedule-${id}`, when: OnceSchedule.make({ at: due }) }),
    note,
    nextDue: due,
  })

const settled = StandingSettled.make({ ended: null, unseen: false })

const standings = (of: Partial<Record<"lead" | "started" | "other", ThreadStanding>>) => () =>
  Stream.make([
    standingOf(lead, of.lead ?? idle),
    standingOf(started, of.started ?? idle),
    standingOf(earlier, settled),
    standingOf(thread, of.other ?? idle),
  ])

type User = ReturnType<typeof mount>["user"]

const mountLead = (handlers: TestBackend["handlers"]) =>
  mount(
    { seed: seedThreads([lead, started, earlier]), handlers: { ...handlers } },
    `/threads/${lead.id}`,
  )

const settleFromHome = async (user: User) => {
  const home = await screen.findByRole("tabpanel", { name: "Lead" })
  await user.click(await within(home).findByRole("button", { name: "Settle Greeter" }))
}

const openMenu = async (user: User) => {
  const list = await screen.findByRole("navigation", { name: "Threads list" })
  await user.pointer({
    keys: "[MouseRight]",
    target: await within(list).findByRole("link", { name: lead.name }),
  })

  return screen.findByRole("menu", { name: "Thread actions" })
}

it.each(["Home", "its menu"])(
  "names what settling a Lead from %s stops, and settles it once confirmed",
  async (from) => {
    const settles: Array<HeldCall<"SettleThread">> = []

    const { user } = mountLead({
      SettleThread: hold(settles),
      WatchThreadStandings: standings({
        lead: StandingWorking.make({}),
        started: StandingWaiting.make({}),
        other: StandingWorking.make({}),
      }),
      WatchSchedules: () =>
        Stream.make([scheduleOn(lead, "Look at the PRs"), scheduleOn(thread, "Not the Lead's")]),
    })

    if (from === "Home") await settleFromHome(user)
    else {
      const menu = await openMenu(user)
      await user.click(within(menu).getByRole("menuitem", { name: "Settle" }))
    }

    const dialog = await screen.findByRole("alertdialog", { name: "Settle Greeter?" })
    expect(dialog.textContent).toContain("The chat, Notes and branches stay")
    expect(
      within(dialog)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([
      "GreeterWorking",
      "Say hiWaiting on you",
      expect.stringMatching(/^Look at the PRsDue /),
    ])
    expect(settles).toHaveLength(0)

    await user.click(within(dialog).getByRole("button", { name: "Settle Lead" }))
    expect((await next(settles)).payload).toEqual({ threadId: lead.id })
  },
)

it("settles a Lead with nothing going right away", async () => {
  const settles: Array<HeldCall<"SettleThread">> = []

  const { user } = mountLead({
    SettleThread: hold(settles),
    WatchThreadStandings: standings({ other: StandingWorking.make({}) }),
    WatchSchedules: () =>
      Stream.make([scheduleOn(earlier, "Already Settled"), scheduleOn(thread, "Not the Lead's")]),
  })

  await settleFromHome(user)
  expect((await next(settles)).payload).toEqual({ threadId: lead.id })
  expect(screen.queryByRole("alertdialog")).toBeNull()
})

it("names a command that settling a Lead stops in a Thread that already replied", async () => {
  const { user } = mountLead({
    WatchThreadStandings: standings({
      started: StandingIdle.make({ ended: null, unseen: false, commandRunning: true }),
    }),
    WatchSchedules: () => Stream.make([]),
  })

  await settleFromHome(user)
  const dialog = await screen.findByRole("alertdialog", { name: "Settle Greeter?" })
  expect(within(dialog).getByRole("listitem").textContent).toBe("Say hiCommand running")
})

it("still asks when it can't read the Schedules", async () => {
  const settles: Array<HeldCall<"SettleThread">> = []

  const { user } = mountLead({
    SettleThread: hold(settles),
    WatchThreadStandings: standings({}),
    WatchSchedules: () => Stream.fail(new ThreadError({ message: "No Schedules" })),
  })

  await settleFromHome(user)
  const dialog = await screen.findByRole("alertdialog", { name: "Settle Greeter?" })
  expect(within(dialog).getByRole("listitem").textContent).toBe("Any SchedulesCouldn't check")
  expect(settles).toHaveLength(0)
})

const settledLead: TestBackend = {
  seed: Effect.all([
    seedThreads([lead, askedAbout(started, { ...asksUser("Pick a greeting"), askedAt: due })]),
    settleThreads([lead.id, thread.id]),
  ]),
}

const openSettled = async (user: User) => {
  await user.click(await screen.findByRole("button", { name: /^Settled/ }))

  return screen.findByRole("region", { name: "Settled" })
}

it("lists a Settled Lead above the Settled Threads, outside what is counted and removed", async () => {
  const { user } = mount(settledLead, "/threads")
  const section = await openSettled(user)

  expect(
    within(section)
      .getAllByRole("link")
      .map((link) => link.getAttribute("aria-label")),
  ).toEqual([lead.name, thread.name])
  expect(within(section).getByRole("button", { name: "Settled 1" })).toBeTruthy()
  expect(
    within(await screen.findByRole("region", { name: "Leads" })).queryByRole("link"),
  ).toBeNull()
  expect(
    await screen.findByRole("link", { name: started.name, description: /^Greeter / }),
  ).toBeTruthy()

  await user.click(within(section).getByRole("button", { name: "Remove Settled Threads" }))
  expect(await screen.findByRole("alertdialog", { name: "Remove 1 Settled Thread?" })).toBeTruthy()
})

it("offers no bulk removal when only a Lead is Settled", async () => {
  const { user } = mount(
    { seed: Effect.all([seedThreads([lead]), settleThreads([lead.id])]) },
    "/threads",
  )

  const section = await openSettled(user)
  expect(within(section).getByRole("button", { name: "Settled" })).toBeTruthy()
  expect(within(section).queryByRole("button", { name: "Remove Settled Threads" })).toBeNull()
})

it("keeps a Settled Lead's Decisions out of Needs you until it is brought back", async () => {
  const { user } = mount(settledLead, `/threads/${lead.id}`)
  const pane = await screen.findByRole("tabpanel", { name: "Lead" })
  const bringBack = await within(pane).findByRole("button", { name: "Bring back Greeter" })

  expect(await within(pane).findByRole("region", { name: "In progress" })).toBeTruthy()
  expect(screen.queryByText("Needs you")).toBeNull()
  expect(screen.queryByText("Pick a greeting")).toBeNull()

  await user.click(bringBack)
  expect(await screen.findByRole("button", { name: "Settle Greeter" })).toBeTruthy()
  expect((await screen.findAllByText("Pick a greeting")).length).toBeGreaterThan(0)
})

it("removes a Settled Lead from its menu, saying what goes with it, and leaves its page", async () => {
  const { user } = mount(settledLead, `/threads/${lead.id}`)
  await openSettled(user)
  const menu = await openMenu(user)
  await user.click(within(menu).getByRole("menuitem", { name: "Remove Lead" }))

  const dialog = await screen.findByRole("alertdialog", { name: "Remove Greeter?" })
  expect(dialog.textContent).toContain("deletes its transcript and its Squad's Notes")
  expect(dialog.textContent).toContain("along with its worktree")
  expect(dialog.textContent).toContain("The Threads it started stay.")

  await user.click(within(dialog).getByRole("button", { name: "Remove Lead" }))
  await waitFor(() => expect(screen.queryByRole("link", { name: lead.name })).toBeNull())
  await waitFor(() => expect(window.location.hash).not.toContain(lead.id))
  expect(await screen.findByRole("link", { name: started.name })).toBeTruthy()
})
