// @vitest-environment happy-dom
import {
  PullRequestMerged,
  PullRequestRef,
  Thread,
  ThreadPullRequest,
  ThreadsRemoved,
  type ThreadGroup,
} from "@glass/contracts"
import { screen, waitFor, within } from "@testing-library/react"
import { Effect, Stream } from "effect"
import { expect, it } from "vite-plus/test"
import { otherThread, settleThreads, thread, threadFields } from "../../test/thread"
import { mount } from "../../test/threadApp"
import { hold, next, seedThreads, type HeldCall } from "../../test/testBackend"

type User = ReturnType<typeof mount>["user"]

const group: ThreadGroup = { id: "group-1", name: "Greeting cleanup" }

const starter = new Thread({ ...threadFields, id: "starter-1", name: "Plan greeting", group })

const child = new Thread({
  ...threadFields,
  id: "child-1",
  name: "Write greeting",
  startedBy: starter.id,
  group,
})

const lead = new Thread({
  ...threadFields,
  id: "lead-1",
  name: "Greeter",
  lead: { mark: "rocket", color: "rose" },
})

const ofLead = new Thread({ ...threadFields, id: "started-1", name: "Say hi", startedBy: lead.id })

const list = async () => within(await screen.findByRole("navigation", { name: "Threads list" }))

const chooseFor = async (user: User, name: string, item: string) => {
  await user.pointer({
    keys: "[MouseRight]",
    target: await (await list()).findByRole("link", { name }),
  })
  const menu = await screen.findByRole("menu", { name: "Thread actions" })
  await user.click(within(menu).getByRole("menuitem", { name: item }))
}

const chooseForGroup = async (user: User, name: string, item: string) => {
  await user.click(
    await (await list()).findByRole("button", { name: `Actions for the group ${name}` }),
  )
  const menu = await screen.findByRole("menu", { name: "Group actions" })
  await user.click(within(menu).getByRole("menuitem", { name: item }))
}

const pullRequest = (threadId: string, number: number) =>
  new ThreadPullRequest({
    threadId,
    ref: new PullRequestRef({ owner: "octo-org", repo: "hello-world", number }),
    url: `https://github.com/octo-org/hello-world/pull/${number}`,
    title: "Greet by name",
    state: PullRequestMerged.make({ mergedAt: threadFields.createdAt }),
  })

const mountSettledGroup = async (
  handlers: NonNullable<Parameters<typeof mount>[0]>["handlers"] = {},
) => {
  const mounted = mount(
    {
      seed: seedThreads([starter, child]).pipe(
        Effect.andThen(settleThreads([starter.id, child.id])),
      ),
      handlers,
    },
    "/threads",
  )

  await mounted.user.click(await screen.findByRole("button", { name: "Settled 2" }))

  return mounted
}

const membersOf = async (name: string) =>
  within(await (await list()).findByRole("list", { name: `Threads in ${name}` }))
    .getAllByRole("link")
    .map((link) => link.textContent)

it("groups Threads from their menu, renames the group, and takes a Thread out again", async () => {
  const { user } = mount({ seed: seedThreads([otherThread]) }, "/threads")

  await chooseFor(user, thread.name, "Add to group…")
  await user.type(await screen.findByRole("textbox", { name: "Group name" }), "Greeting{Enter}")
  await (await list()).findByRole("button", { name: "Greeting 1 Thread" })

  await chooseFor(user, otherThread.name, "Add to group…")
  await user.click(
    within(await screen.findByRole("list", { name: "Thread groups" })).getByRole("button", {
      name: "Greeting",
    }),
  )
  await (await list()).findByRole("button", { name: "Greeting 2 Threads" })

  await chooseForGroup(user, "Greeting", "Rename group")
  const name = await screen.findByRole("textbox", { name: "Group name" })
  await user.clear(name)
  await user.type(name, "Hello{Enter}")
  await (await list()).findByRole("button", { name: "Hello 2 Threads" })

  await chooseFor(user, thread.name, "Move to another group…")
  await user.type(await screen.findByRole("textbox", { name: "Group name" }), "hello{Enter}")
  await (await list()).findByRole("button", { name: "Hello 2 Threads" })

  await chooseFor(user, thread.name, "Remove from group")
  await (await list()).findByRole("button", { name: "Hello 1 Thread" })
  expect(await membersOf("Hello")).toEqual([expect.stringContaining(otherThread.name)])
  await (await list()).findByRole("link", { name: thread.name })
})

it("reopens a settled group with only the Thread brought back", async () => {
  const { user } = await mountSettledGroup()

  const heading = await (await list()).findByRole("button", { name: "Greeting cleanup 2 Threads" })
  expect(heading.getAttribute("aria-expanded")).toBe("false")
  await user.click(heading)
  await user.click(await screen.findByRole("button", { name: `Bring back ${child.name}` }))

  const settled = within(await screen.findByRole("region", { name: "Settled" }))
  await settled.findByRole("link", { name: starter.name })
  await waitFor(async () =>
    expect(await membersOf(group.name)).toEqual([expect.stringContaining(child.name)]),
  )
  expect(settled.queryByRole("button", { name: /Greeting cleanup/ })).toBeNull()
})

it("removes a settled group's Threads once confirmed", async () => {
  const removals: Array<HeldCall<"RemoveSettledThreads">> = []
  const { user } = await mountSettledGroup({ RemoveSettledThreads: hold(removals) })

  await chooseForGroup(user, group.name, "Remove 2 Threads")

  const dialog = within(
    await screen.findByRole("alertdialog", { name: "Remove 2 Settled Threads?" }),
  )

  await user.click(dialog.getByRole("button", { name: "Remove Threads" }))

  const removal = await next(removals)
  expect(removal.payload).toEqual({ threadIds: [starter.id, child.id], force: false })
  removal.answer(
    Effect.succeed(new ThreadsRemoved({ removed: removal.payload.threadIds, kept: [] })),
  )
})

it("counts a PR that two of the group's Threads share once", async () => {
  mount(
    {
      seed: seedThreads([starter, child]),
      handlers: {
        WatchThreadPullRequests: () =>
          Stream.succeed([
            pullRequest(starter.id, 1),
            pullRequest(child.id, 1),
            pullRequest(child.id, 2),
          ]),
      },
    },
    "/threads",
  )

  expect(
    await (await list()).findByRole("button", { name: "Greeting cleanup 2 PRs 2 Threads" }),
  ).toBeTruthy()
})

it.each([lead, ofLead])("offers no group for $name, which a Lead owns", async ({ name }) => {
  const { user } = mount({ seed: seedThreads([lead, ofLead]) }, "/threads")

  await user.pointer({
    keys: "[MouseRight]",
    target: await (await list()).findByRole("link", { name }),
  })
  const menu = within(await screen.findByRole("menu", { name: "Thread actions" }))
  menu.getByRole("menuitem", { name: "Rename" })
  expect(menu.queryByRole("menuitem", { name: /group/ })).toBeNull()
})

it("keeps the folded group that holds the open Thread in a long list", async () => {
  const threads = Array.from(
    { length: 20 },
    (_, index) =>
      new Thread({
        ...threadFields,
        id: `member-${index}`,
        name: `Member ${index}`,
        group: { id: `group-${index}`, name: `Group ${index}` },
      }),
  )

  const { user } = mount(
    {
      seed: seedThreads(threads).pipe(Effect.andThen(settleThreads(threads.map(({ id }) => id)))),
    },
    "/threads/member-14",
  )

  await user.click(await screen.findByRole("button", { name: "Settled 20" }))

  const heading = await screen.findByRole("button", { name: "Group 14 1 Thread" })
  expect(heading.getAttribute("aria-current")).toBe("true")
  expect(screen.queryByRole("button", { name: "Group 12 1 Thread" })).toBeNull()
})
