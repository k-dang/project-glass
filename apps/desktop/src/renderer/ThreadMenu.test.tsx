// @vitest-environment happy-dom
import { StandingIdle, StandingWorking, Thread, ThreadError } from "@glass/contracts"
import { fireEvent, screen, waitFor, within } from "@testing-library/react"
import { DateTime, Deferred, Effect, Exit, Stream } from "effect"
import { expect, it } from "vite-plus/test"
import { findToast } from "../../test/toast"
import { otherThread, settleThreads, standingOf, thread, threadFields } from "../../test/thread"
import { mount } from "../../test/threadApp"
import { hold, next, seedThreads, type HeldCall } from "../../test/testBackend"

type User = ReturnType<typeof mount>["user"]

const lead = new Thread({
  ...threadFields,
  id: "lead-1",
  name: "Greeter",
  lead: { mark: "rocket" },
})

const started = new Thread({ ...threadFields, id: "started-1", name: "Say hi", startedBy: lead.id })

const list = () => screen.findByRole("navigation", { name: "Threads list" })

const row = async (name: string) => within(await list()).findByRole("link", { name })

const openMenu = async (user: User, name: string) => {
  await user.pointer({ keys: "[MouseRight]", target: await row(name) })

  return screen.findByRole("menu", { name: "Thread actions" })
}

const itemsOf = (menu: HTMLElement) =>
  within(menu)
    .getAllByRole("menuitem")
    .map(({ textContent }) => textContent)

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
  expect(itemsOf(menu)).toEqual(["Rename", "Copy Thread ID", "Add to group…"])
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

it("offers a Settled Thread all three actions, and several selected ones only their removal", async () => {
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

  expect(itemsOf(await openMenu(user, third.name))).toEqual([
    "Rename",
    "Copy Thread ID",
    "Remove Thread",
  ])
  await user.keyboard("{Escape}")
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())

  expect(itemsOf(await openMenu(user, thread.name))).toEqual(["Remove 2 Threads"])
})
