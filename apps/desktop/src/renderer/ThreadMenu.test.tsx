// @vitest-environment happy-dom
import {
  PullRequestMerged,
  PullRequestRef,
  StandingIdle,
  StandingSettled,
  StandingWorking,
  TextPart,
  Thread,
  ThreadError,
  ThreadPullRequest,
  type ThreadStanding,
  TurnDone,
  TurnFailed,
} from "@glass/contracts"
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react"
import { DateTime, Deferred, Effect, Exit, Stream } from "effect"
import { expect, it, onTestFinished, vi } from "vite-plus/test"
import { findToast } from "../../test/toast"
import {
  idle,
  otherThread,
  settleThreads,
  standingOf,
  thread,
  threadFields,
  turnEvents,
} from "../../test/thread"
import { mount } from "../../test/threadApp"
import {
  hold,
  next,
  seedThreads,
  seedTranscript,
  type HeldCall,
  type TestBackend,
} from "../../test/testBackend"
import { openWith } from "../../../server/test/openWith"

type User = ReturnType<typeof mount>["user"]

const lead = new Thread({
  ...threadFields,
  id: "lead-1",
  name: "Greeter",
  lead: { mark: "rocket", color: "rose" },
})

const started = new Thread({ ...threadFields, id: "started-1", name: "Say hi", startedBy: lead.id })

const list = () => screen.findByRole("navigation", { name: "Threads list" })

const row = async (name: string) => within(await list()).findByRole("link", { name })

const openMenu = async (user: User, name: string) => {
  await user.pointer({ keys: "[MouseRight]", target: await row(name) })

  return screen.findByRole("menu", { name: "Thread actions" })
}

const separator = "---"

const itemsOf = (menu: HTMLElement) =>
  Array.from(menu.querySelectorAll("[role=menuitem], [role=separator]")).map((item) =>
    item.role === "separator" ? separator : item.textContent,
  )

const edit = async (user: User, name: string) => {
  await openMenu(user, name)
  await user.click(screen.getByRole("menuitem", { name: "Rename" }))
  const input = await screen.findByRole<HTMLInputElement>("textbox", { name: "Thread name" })
  await waitFor(() => expect(document.activeElement).toBe(input))

  return input
}

it.each([lead, started, thread])(
  "renames $name from its row, everywhere it shows",
  async (target) => {
    const { user } = mount({ seed: seedThreads([lead, started]) }, `/threads/${target.id}`)

    const input = await edit(user, target.name)
    expect(input.value.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0)).toBe(target.name)

    await user.keyboard("Better name{Enter}")

    const renamed = await row("Better name")
    expect(await screen.findAllByRole("heading", { name: /Better name/ })).not.toHaveLength(0)
    expect(within(await list()).queryByText(target.name)).toBeNull()
    expect(document.activeElement?.closest("li")).toBe(renamed.closest("li"))
  },
)

it("opens on the focused row, as the context menu key does, and copies the Thread's full ID", async () => {
  const { user } = mount({}, "/threads")

  const link = await row(thread.name)
  link.focus()
  fireEvent.contextMenu(link)
  const menu = await screen.findByRole("menu", { name: "Thread actions" })
  await user.click(within(menu).getByRole("menuitem", { name: "Copy Thread ID" }))

  await findToast("Thread ID copied")
  expect(await navigator.clipboard.readText()).toBe(thread.id)
})

it("saves on clicking away, and changes nothing on Escape or an empty or unchanged name", async () => {
  const renames: Array<HeldCall<"RenameThread">> = []
  const { user } = mount({ handlers: { RenameThread: hold(renames) } }, "/threads")

  await edit(user, thread.name)
  await user.keyboard("Dropped{Escape}")
  await row(thread.name)

  const emptied = await edit(user, thread.name)
  await user.clear(emptied)
  await user.keyboard("   {Enter}")

  await edit(user, thread.name)
  await user.keyboard("{Enter}")
  await row(thread.name)

  await edit(user, thread.name)
  await user.keyboard("Kept")
  await user.click(screen.getByRole("heading", { name: "Threads" }))

  const rename = await next(renames)
  expect(rename.payload).toEqual({ threadId: thread.id, name: "Kept" })
  expect(renames).toHaveLength(0)
  rename.answer(Effect.fail(new ThreadError({ message: "The disk is full." })))

  await findToast(`Couldn't rename ${thread.name}`)
  await row(thread.name)
})

it("keeps clicks and shortcuts in the name being edited, and its row in place when work starts", async () => {
  const working = Deferred.makeUnsafe<void>()

  const { user } = mount(
    {
      handlers: {
        WatchThreadStandings: () =>
          Stream.make([standingOf(thread, StandingIdle.make({ ended: null, unseen: false }))]).pipe(
            Stream.concat(
              Stream.fromEffect(
                Deferred.await(working).pipe(
                  Effect.as([standingOf(thread, StandingWorking.make({}))]),
                ),
              ),
            ),
          ),
      },
    },
    "/threads",
  )

  const input = await edit(user, thread.name)
  await user.keyboard("Half ")
  await user.click(input)
  fireEvent.keyDown(input, { key: "k", ctrlKey: true })
  fireEvent.keyDown(input, { key: "b", ctrlKey: true })
  Deferred.doneUnsafe(working, Exit.void)
  await within(screen.getByRole("region", { name: "Local" })).findByText("Working")
  await user.keyboard("typed")

  expect(screen.queryByRole("dialog")).toBeNull()
  expect(screen.getByRole("button", { name: "Hide Threads panel" })).toBeTruthy()
  expect(input.isConnected).toBe(true)
  expect(input.value).toBe("Half typed")

  await user.keyboard("{Escape}")
  await screen.findByRole("button", { name: "Working 1" })
  expect(document.activeElement).toBe(await list())
})

it("returns focus to the row where it moved while its name was edited", async () => {
  const working = Deferred.makeUnsafe<void>()

  const { user } = mount(
    {
      seed: seedThreads([otherThread]),
      handlers: {
        WatchThreadStandings: () =>
          Stream.make([
            standingOf(thread, StandingIdle.make({ ended: null, unseen: false })),
            standingOf(otherThread, StandingWorking.make({})),
          ]).pipe(
            Stream.concat(
              Stream.fromEffect(
                Deferred.await(working).pipe(
                  Effect.as(
                    [thread, otherThread].map((of) => standingOf(of, StandingWorking.make({}))),
                  ),
                ),
              ),
            ),
          ),
      },
    },
    "/threads",
  )

  await user.click(await screen.findByRole("button", { name: "Working 1" }))
  await edit(user, thread.name)
  Deferred.doneUnsafe(working, Exit.void)
  await within(screen.getByRole("region", { name: "Local" })).findByText("Working")
  await user.keyboard("{Escape}")

  await screen.findByRole("button", { name: "Working 2" })
  expect(document.activeElement).toBe(await row(thread.name))
})

it("offers several selected Settled Threads only their removal, and an unselected one its own menu", async () => {
  const third = new Thread({
    ...threadFields,
    id: "agent-3",
    name: "agent/third",
    createdAt: DateTime.subtract(threadFields.createdAt, { minutes: 1 }),
  })

  const { user } = mount(
    {
      seed: seedThreads([otherThread, third]).pipe(
        Effect.andThen(settleThreads([thread.id, otherThread.id, third.id])),
      ),
    },
    "/threads",
  )

  await user.click(await screen.findByRole("button", { name: "Settled 3" }))
  await user.keyboard("{Control>}")
  await user.click(await row(thread.name))
  await user.click(await row(otherThread.name))
  await user.keyboard("{/Control}")

  expect(itemsOf(await openMenu(user, third.name))).toContain("Remove Thread")
  await user.keyboard("{Escape}")
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())

  expect(itemsOf(await openMenu(user, thread.name))).toEqual(["Remove 2 Threads"])
})

const endedAt = DateTime.add(threadFields.createdAt, { seconds: 3 })

const done = { ended: { at: endedAt, ending: TurnDone.make({}) }, unseen: false }

const pullRequest = (number: number, state: ThreadPullRequest["state"]) =>
  new ThreadPullRequest({
    threadId: thread.id,
    ref: new PullRequestRef({ owner: "glass-demo", repo: "greeter", number }),
    url: `https://github.com/glass-demo/greeter/pull/${number}`,
    title: `Change ${number}`,
    state,
  })

const noBranch = new Thread({ ...threadFields, id: "agent-3", name: "Plain folder", branch: null })

const showing = (target: Thread, standing: ThreadStanding): TestBackend => ({
  seed: seedThreads([lead, started, noBranch]),
  handlers: {
    WatchThreadStandings: () =>
      Stream.make([
        ...(target === lead ? [] : [standingOf(lead, idle)]),
        standingOf(target, standing),
      ]),
    WatchThreadPullRequests: () => Stream.make([]),
  },
})

it.each([
  {
    what: "an active Thread with a finished Turn",
    target: thread,
    standing: StandingIdle.make(done),
    items: [
      "Settle",
      "Mark unread",
      separator,
      "Rename",
      "Add to group…",
      separator,
      "Copy Thread ID",
      "Copy branch name",
    ],
  },
  {
    what: "a working Thread without a branch",
    target: noBranch,
    standing: StandingWorking.make({}),
    foldedUnder: "Working 1",
    items: ["Settle", separator, "Rename", "Add to group…", separator, "Copy Thread ID"],
  },
  {
    what: "a Thread already unread",
    target: noBranch,
    standing: StandingIdle.make({ ...done, unseen: true }),
    items: ["Settle", separator, "Rename", "Add to group…", separator, "Copy Thread ID"],
  },
  {
    what: "a Settled Thread",
    target: thread,
    standing: StandingSettled.make(done),
    foldedUnder: "Settled 1",
    items: [
      "Bring back",
      "Mark unread",
      separator,
      "Rename",
      separator,
      "Copy Thread ID",
      "Copy branch name",
      separator,
      "Remove Thread",
    ],
  },
  {
    what: "a finished Thread under its Lead, whose row never shows it unread",
    target: started,
    standing: StandingIdle.make(done),
    items: ["Settle", separator, "Rename", separator, "Copy Thread ID", "Copy branch name"],
  },
  {
    what: "a Lead with a finished Turn",
    target: lead,
    standing: StandingIdle.make(done),
    items: [
      "Settle",
      "Mark unread",
      separator,
      "Rename",
      separator,
      "Copy Thread ID",
      "Copy branch name",
    ],
  },
  {
    what: "a Lead with nothing to mark",
    target: lead,
    standing: idle,
    items: ["Settle", separator, "Rename", separator, "Copy Thread ID", "Copy branch name"],
  },
  {
    what: "a Settled Lead",
    target: lead,
    standing: StandingSettled.make({ ended: null, unseen: false }),
    foldedUnder: "Settled",
    items: [
      "Bring back",
      separator,
      "Rename",
      separator,
      "Copy Thread ID",
      "Copy branch name",
      separator,
      "Remove Lead",
    ],
  },
])("offers $what what applies to it", async ({ target, standing, foldedUnder, items }) => {
  const { user } = mount(showing(target, standing), "/threads")

  if (foldedUnder !== undefined)
    await user.click(await screen.findByRole("button", { name: foldedUnder }))

  expect(itemsOf(await openMenu(user, target.name))).toEqual(items)
})

it("copies the branch name, and the link of the PR its row shows first", async () => {
  const { user } = mount(
    {
      handlers: {
        WatchThreadPullRequests: () =>
          Stream.make([
            pullRequest(1, openWith("passing")),
            pullRequest(2, PullRequestMerged.make({ mergedAt: endedAt })),
          ]),
      },
    },
    "/threads",
  )

  await openMenu(user, thread.name)
  await user.click(screen.getByRole("menuitem", { name: "Copy branch name" }))
  await findToast("Branch name copied")
  expect(await navigator.clipboard.readText()).toBe(thread.branch)

  expect((await row(thread.name)).textContent).toContain("#1 +1")
  await openMenu(user, thread.name)
  await user.click(screen.getByRole("menuitem", { name: "Copy PR link" }))
  await findToast("PR link copied")
  expect(await navigator.clipboard.readText()).toBe("https://github.com/glass-demo/greeter/pull/1")
})

const marked = async () => within(await row(thread.name)).queryByText("Failed") !== null

it("keeps the open Thread unread once marked, until the user comes back to it", async () => {
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true)
  onTestFinished(() => focused.mockRestore())

  const failed = turnEvents({
    id: "turn-1",
    message: "Run echo",
    context: null,
    sentAt: threadFields.createdAt,
    parts: [TextPart.make({ text: "It says hi." })],
    ended: { at: endedAt, ending: TurnFailed.make({ reason: "Out of tokens" }) },
  })

  const { user } = mount({ seed: seedTranscript(thread.id, failed) })
  await screen.findByText("It says hi.")

  await waitFor(async () => expect(await marked()).toBe(false))

  await openMenu(user, thread.name)
  await user.click(await screen.findByRole("menuitem", { name: "Mark unread" }))
  await waitFor(async () => expect(await marked()).toBe(true))
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
  expect(await marked()).toBe(true)

  focused.mockReturnValue(false)
  act(() => void window.dispatchEvent(new Event("blur")))
  focused.mockReturnValue(true)
  act(() => void window.dispatchEvent(new Event("focus")))

  await waitFor(async () => expect(await marked()).toBe(false))
})
