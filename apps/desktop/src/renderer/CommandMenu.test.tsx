// @vitest-environment happy-dom
import {
  FollowedRepository,
  PullRequestRef,
  PullRequestSummary,
  QueuedPullRequest,
  type SwarmDestination,
  Thread,
  type ThreadDestination,
} from "@glass/contracts"
import { cleanup, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { DateTime } from "effect"
import { AsyncResult, type Atom } from "effect/reactivity"
import { afterEach, expect, it, vi } from "vite-plus/test"
import { type Action, useActions } from "./actions"
import { CommandMenu, JUMP_LIMIT, pastedRows, rankJumps } from "./CommandMenu"
import { savedQueueAtom } from "./queue"
import { threadsAtom } from "./threadsArea"
import { RegistryProvider } from "../../test/registry"
import { threadFields } from "../../test/thread"

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function Registers(props: { actions: ReadonlyArray<Action> }) {
  useActions(props.actions)

  return null
}

function mount(
  props: {
    actions?: ReadonlyArray<Action>
    extra?: ReadonlyArray<Action>
    initialValues?: ReadonlyArray<readonly [Atom.Atom<any>, any]>
  } = {},
) {
  const user = userEvent.setup()
  const onOpen = vi.fn<(ref: PullRequestRef) => void>()
  const onOpenThread = vi.fn<(destination: ThreadDestination | SwarmDestination) => void>()
  const onStartThread = vi.fn<(message: string) => void>()

  const view = render(
    <RegistryProvider initialValues={props.initialValues ?? []}>
      <button>Opener</button>
      <Registers actions={props.actions ?? []} />
      {props.extra && <Registers actions={props.extra} />}
      <CommandMenu
        current={undefined}
        onOpen={onOpen}
        onOpenThread={onOpenThread}
        onStartThread={onStartThread}
        onViewQueue={() => {}}
      />
    </RegistryProvider>,
  )

  return { user, onOpen, onOpenThread, onStartThread, ...view }
}

const action = (id: string, title: string, group: Action["group"], run = () => {}): Action => ({
  id,
  title,
  group,
  run,
})

const options = () =>
  within(screen.getByRole("listbox"))
    .queryAllByRole("option")
    .map((option) => option.textContent)

it("runs the chosen action once the menu closes, and returns focus to where it was", async () => {
  const run = vi.fn<() => void>()
  const { user } = mount({ actions: [action("inbox", "Inbox", "Go to", run)] })
  const opener = screen.getByRole("button", { name: "Opener" })
  await user.click(opener)

  await user.keyboard("{Control>}k{/Control}")
  const input = await screen.findByRole("combobox", { name: "Search actions, or paste a PR" })
  await waitFor(() => expect(document.activeElement).toBe(input))
  await user.keyboard("inb{Enter}")

  await waitFor(() => expect(run).toHaveBeenCalledOnce())
  expect(screen.queryByRole("dialog")).toBeNull()
  expect(document.activeElement).toBe(opener)
})

it("lists only mounted actions, in group order", async () => {
  const { user, rerender } = mount({
    actions: [action("settings", "Settings", "Go to")],
    extra: [action("agent-review", "Open the Agent review", "Pull request")],
  })

  await user.keyboard("{Control>}k{/Control}")
  await screen.findByRole("dialog", { name: "Command menu" })
  expect(options()).toEqual(["Open the Agent review", "Settings"])

  await user.keyboard("{Escape}")
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  rerender(
    <RegistryProvider>
      <Registers actions={[action("settings", "Settings", "Go to")]} />
      <CommandMenu
        current={undefined}
        onOpen={() => {}}
        onOpenThread={() => {}}
        onStartThread={() => {}}
        onViewQueue={() => {}}
      />
    </RegistryProvider>,
  )
  await user.keyboard("{Control>}k{/Control}")
  await screen.findByRole("dialog", { name: "Command menu" })
  expect(options()).toEqual(["Settings"])
})

it("offers to start a Thread from the search without taking Enter from a match", async () => {
  const run = vi.fn<() => void>()

  const { user, onStartThread } = mount({
    actions: [
      action("inbox", "Inbox", "Go to"),
      action("next-queued", "Next queued PR", "Pull request", run),
    ],
  })

  await user.keyboard("{Control>}k{/Control}")
  await user.keyboard("nqp")
  await waitFor(() => expect(options()).toEqual(["Next queued PR", "nqp"]))
  expect(screen.getByRole("group", { name: "Start a Thread" })).toBeTruthy()
  await user.keyboard("{Enter}")
  await waitFor(() => expect(run).toHaveBeenCalledOnce())
  expect(onStartThread).not.toHaveBeenCalled()
})

it("starts a Thread with the typed text when nothing else matches", async () => {
  const { user, onStartThread } = mount({ actions: [action("inbox", "Inbox", "Go to")] })

  await user.keyboard("{Control>}k{/Control}")
  await user.keyboard("fix the flaky queue test{Enter}")

  await waitFor(() => expect(onStartThread).toHaveBeenCalledWith("fix the flaky queue test"))
})

it("opens a PR reference typed or pasted into the search with Enter", async () => {
  const { user, onOpen } = mount({ actions: [action("inbox", "Inbox", "Go to")] })

  await user.keyboard("{Control>}k{/Control}")
  await user.keyboard("https://github.com/octo-org/glass/pull/42")
  expect(options()).toEqual([
    "Open octo-org/glass#42",
    expect.stringMatching(/^Add octo-org\/glass#42 to the Queue/),
  ])
  await user.keyboard("{Enter}")

  await waitFor(() =>
    expect(onOpen).toHaveBeenCalledWith(
      new PullRequestRef({ owner: "octo-org", repo: "glass", number: 42 }),
    ),
  )
})

it("lists recently run actions first while the search is empty", async () => {
  const { user } = mount({
    actions: [action("inbox", "Inbox", "Go to"), action("settings", "Settings", "Go to")],
  })

  await user.keyboard("{Control>}k{/Control}")
  expect(options()).toEqual(["Inbox", "Settings"])
  await user.keyboard("sett{Enter}")
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

  await user.keyboard("{Control>}k{/Control}")
  await screen.findByRole("dialog", { name: "Command menu" })
  expect(options()).toEqual(["Settings", "Inbox", "Settings"])
  expect(screen.getByRole("group", { name: "Recent" })).toBeTruthy()
})

it("offers only Add to the Queue for a pasted PR that is already open", () => {
  const { open, queue } = pastedRows(
    "octo-org/glass#42",
    new PullRequestRef({ owner: "octo-org", repo: "glass", number: 42 }),
    () => {},
    () => {},
  )

  expect(open).toBeNull()
  expect(queue?.title).toBe("Add octo-org/glass#42 to the Queue")
})

it("ranks jump matches best-first, supports keywords, and caps results while keeping total count", () => {
  const rows = [
    { id: "subseq", title: "s_e_s_s_i_o_n cleanup", keywords: [] },
    { id: "keyword", title: "Unrelated title", keywords: ["scale/session-fix"] },
    { id: "word", title: "fix session timeout", keywords: [] },
    { id: "prefix", title: "session-timeout-500", keywords: [] },
    { id: "exact", title: "session", keywords: [] },
    { id: "miss", title: "totally different", keywords: ["nope"] },
  ]

  expect(rankJumps(rows, "   ")).toEqual({ rows: [], total: 0 })

  const ranked = rankJumps(rows, "session", 4)

  expect(ranked.total).toBe(5)
  expect(ranked.rows.map((row) => row.id)).toEqual(["exact", "prefix", "word", "keyword"])
})

const queuedPullRequest = (ref: PullRequestRef, title: string) =>
  new QueuedPullRequest({
    id: `queue-${ref.owner}-${ref.repo}-${ref.number}`,
    queuedAt: DateTime.makeUnsafe("2026-10-26T12:00:00Z"),
    pullRequest: new PullRequestSummary({
      ref,
      url: `https://github.com/${ref.owner}/${ref.repo}/pull/${ref.number}`,
      title,
      author: "octocat",
      isDraft: false,
      checks: "passing",
      updatedAt: DateTime.makeUnsafe("2026-10-26T12:00:00Z"),
    }),
    state: "open",
    revision: null,
    openedSinceQueued: false,
    problem: null,
  })

it("caps mounted PR and Thread options for large jump lists and ranks best matches first", async () => {
  const repo = new FollowedRepository({ owner: "acme", repo: "glass" })

  const pullRequests = Array.from({ length: 60 }, (_, index) =>
    queuedPullRequest(
      new PullRequestRef({ owner: "acme", repo: "glass", number: index + 1 }),
      index === 47 ? "session" : `Update session handler ${index + 1}`,
    ),
  )

  const threads = Array.from({ length: 500 }, (_, index) => {
    const number = index + 1

    return new Thread({
      ...threadFields,
      id: `thread-${number}`,
      name: number === 420 ? "session" : `scale/session-timeout-${number}`,
      branch: `branch/session-${number}`,
      repository: repo,
    })
  })

  const { user, onOpen, onOpenThread } = mount({
    initialValues: [
      [savedQueueAtom, AsyncResult.success(pullRequests)],
      [threadsAtom, AsyncResult.success(threads)],
    ],
  })

  await user.keyboard("{Control>}k{/Control}")
  await screen.findByRole("dialog", { name: "Command menu" })
  expect(within(screen.getByRole("listbox")).queryAllByRole("option")).toHaveLength(0)

  await user.keyboard("session")

  const prsGroup = await screen.findByRole("group", { name: "PRs" })
  const threadsGroup = await screen.findByRole("group", { name: "Threads" })

  const prOptions = within(prsGroup).getAllByRole("option")
  const threadOptions = within(threadsGroup).getAllByRole("option")

  expect(prOptions).toHaveLength(JUMP_LIMIT)
  expect(threadOptions).toHaveLength(JUMP_LIMIT)
  expect(within(prsGroup).getByText(`Top ${JUMP_LIMIT} of 60`)).toBeTruthy()
  expect(within(threadsGroup).getByText(`Top ${JUMP_LIMIT} of 500`)).toBeTruthy()
  expect(prOptions[0]?.textContent).toContain("session")
  expect(prOptions[0]?.textContent).toContain("acme/glass#48")
  expect(threadOptions[0]?.textContent).toContain("session")

  await user.keyboard("{Enter}")
  await waitFor(() =>
    expect(onOpen).toHaveBeenCalledWith(
      new PullRequestRef({ owner: "acme", repo: "glass", number: 48 }),
    ),
  )

  await user.keyboard("{Control>}k{/Control}")
  await screen.findByRole("dialog", { name: "Command menu" })
  await user.keyboard("session-timeout-499")

  await waitFor(() => {
    const group = screen.getByRole("group", { name: "Threads" })
    const items = within(group).getAllByRole("option")

    expect(items).toHaveLength(1)
    expect(items[0]?.textContent).toContain("scale/session-timeout-499")
    expect(within(group).queryByText(/^Top /)).toBeNull()
  })

  await user.keyboard("{Enter}")
  await waitFor(() =>
    expect(onOpenThread).toHaveBeenCalledWith({ area: "threads", threadId: "thread-499" }),
  )
})

it("matches PRs and Threads by keyword and keeps keyboard navigation working across sections", async () => {
  const pullRequests = [
    queuedPullRequest(
      new PullRequestRef({ owner: "octo", repo: "billing", number: 77 }),
      "Refactor cache invalidation",
    ),
  ]

  const threads = [
    new Thread({
      ...threadFields,
      id: "thread-kw",
      name: "Investigate flaky test",
      branch: "feat/nebula-77",
      repository: new FollowedRepository({ owner: "octo", repo: "service" }),
    }),
  ]

  const { user, onOpen, onOpenThread } = mount({
    actions: [action("settings", "Settings", "Go to")],
    initialValues: [
      [savedQueueAtom, AsyncResult.success(pullRequests)],
      [threadsAtom, AsyncResult.success(threads)],
    ],
  })

  await user.keyboard("{Control>}k{/Control}")
  await user.keyboard("77")

  await waitFor(() => {
    expect(within(screen.getByRole("group", { name: "PRs" })).getAllByRole("option")).toHaveLength(
      1,
    )
    expect(
      within(screen.getByRole("group", { name: "Threads" })).getAllByRole("option"),
    ).toHaveLength(1)
  })

  await user.keyboard("{ArrowDown}{Enter}")
  await waitFor(() =>
    expect(onOpenThread).toHaveBeenCalledWith({ area: "threads", threadId: "thread-kw" }),
  )
  expect(onOpen).not.toHaveBeenCalled()

  await user.keyboard("{Control>}k{/Control}")
  await screen.findByRole("dialog", { name: "Command menu" })
  await user.keyboard("billing")

  await waitFor(() => {
    expect(within(screen.getByRole("group", { name: "PRs" })).getAllByRole("option")).toHaveLength(
      1,
    )
    expect(screen.queryByRole("group", { name: "Threads" })).toBeNull()
  })

  await user.keyboard("{Escape}")

  await waitFor(() => {
    expect(screen.queryByRole("group", { name: "PRs" })).toBeNull()
    expect(screen.getByRole("group", { name: "Recent" })).toBeTruthy()
    expect(options()).toEqual(["Investigate flaky testocto/service", "Settings"])
  })

  await user.keyboard("billing{Enter}")
  await waitFor(() =>
    expect(onOpen).toHaveBeenCalledWith(
      new PullRequestRef({ owner: "octo", repo: "billing", number: 77 }),
    ),
  )
})
