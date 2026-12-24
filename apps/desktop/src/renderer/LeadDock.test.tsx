// @vitest-environment happy-dom
import {
  Issue,
  IssueNeedsYou,
  PullRequestRef,
  Revision,
  StaleRevision,
  Thread,
} from "@glass/contracts"
import { screen, waitFor, within } from "@testing-library/react"
import { DateTime, Effect } from "effect"
import { expect, it } from "vite-plus/test"
import { findToast } from "../../test/toast"
import type { FakePullRequestSeed } from "../../../server/test/desktopTests"
import { base } from "../../test/pullRequests"
import {
  combined,
  FakeGitHub,
  fakePullRequest,
  hold,
  type HeldCall,
  next,
  seedIssues,
  seedThreads,
} from "../../test/testBackend"
import { threadFields } from "../../test/thread"
import { mount } from "../../test/threadApp"
import { minimisedKey } from "./leadRequests"

const lead = new Thread({
  ...threadFields,
  id: "lead-1",
  name: "Desktop",
  lead: { mark: "compass" },
})

const mergeAsk = (number: number, title: string) =>
  new Issue({
    leadId: lead.id,
    number,
    title,
    description: `${title}, as the user asked.`,
    standing: IssueNeedsYou.make({
      what: `merge #${number}`,
      merge: {
        pullRequest: new PullRequestRef({ owner: "glass-demo", repo: "greeter", number }),
        revision: new Revision({ base: "b0", head: `h${number}` }),
      },
    }),
    pullRequests: [],
    changedAt: DateTime.makeUnsafe(`2026-10-26T12:0${number}:00Z`),
  })

const askingForMerges = (firstSeed: Partial<FakePullRequestSeed> = {}) =>
  combined(
    {
      seed: Effect.all([
        seedThreads([lead]),
        seedIssues([
          mergeAsk(1, "Greet in French"),
          mergeAsk(2, "Greet in Dutch"),
          mergeAsk(3, "Greet in Welsh"),
          mergeAsk(4, "Greet in Irish"),
        ]),
        Effect.map(FakeGitHub, (github) => {
          for (const number of [1, 2, 3, 4])
            github.seedPullRequest({
              owner: "glass-demo",
              repo: "greeter",
              number,
              base: base("b0"),
              head: base(`h${number}`),
              ...(number === 1 && firstSeed),
            })
        }),
      ]),
    },
    {
      setup: (client) =>
        Effect.andThen(
          client.FollowRepository({ input: "glass-demo/greeter" }),
          client.ListPullRequests(),
        ),
    },
  )

const enabled = (button: HTMLElement) => !button.hasAttribute("disabled")

const dockOf = async (firstTitle: RegExp) => {
  const dock = within(await screen.findByRole("region", { name: "Lead requests" }))
  await dock.findByRole("button", { name: firstTitle })

  return dock
}

type Dock = Awaited<ReturnType<typeof dockOf>>

const mergeIn = async (dock: Dock) => {
  await waitFor(() => expect(enabled(dock.getByRole("button", { name: "Merge" }))).toBe(true))

  return dock.getByRole("button", { name: "Merge" })
}

const mountHolding = async () => {
  const merges: Array<HeldCall<"MergePullRequest">> = []

  const { user, call } = mount(
    combined(askingForMerges(), { handlers: { MergePullRequest: hold(merges) } }),
    `/threads/${lead.id}`,
  )

  return { merges, user, call, dock: await dockOf(/Greet in French/) }
}

it("puts the next request in a merged one's place on press, and says it merged once GitHub has", async () => {
  const { merges, user, dock } = await mountHolding()
  await user.click(dock.getByRole("button", { name: "Next request" }))
  await dock.findByRole("button", { name: /Greet in Dutch/ })
  await user.click(await mergeIn(dock))

  expect(dock.getByRole("button", { name: /Greet in Welsh/ })).toBeTruthy()
  expect(dock.getByText("2/3")).toBeTruthy()

  const needsYou = within(screen.getByRole("region", { name: "Needs you" }))
  expect(needsYou.queryByText("Greet in Dutch")).toBeNull()
  expect(screen.queryByRole("listitem", { name: "Merged #2" })).toBeNull()

  const merge = await next(merges)
  merge.proceed()
  expect(await findToast("Merged #2")).toBeTruthy()
  expect(dock.getByRole("button", { name: /Greet in Welsh/ })).toBeTruthy()
})

it("merges only the pressed request on a double-click", async () => {
  const { merges, user, dock } = await mountHolding()
  await user.dblClick(await mergeIn(dock))

  const following = await mergeIn(dock)
  expect(dock.getByRole("button", { name: /Greet in Dutch/ })).toBeTruthy()
  expect(following.closest("[inert]")).not.toBeNull()

  const merge = await next(merges)
  expect(merge.payload.pullRequest.number).toBe(1)
  merge.proceed()
  await findToast("Merged #1")
  expect(merges).toHaveLength(0)
})

it.each([
  ["refuses", Effect.fail(new StaleRevision()), "The pull request has new commits (#1)", true],
  ["fails unexpectedly", Effect.die("boom"), /\(#1\)$/, false],
] as const)(
  "brings the request back, selected, when a merge %s",
  async (_, answer, title, reloads) => {
    const { merges, user, dock } = await mountHolding()
    await user.click(await mergeIn(dock))
    await user.click(dock.getByRole("button", { name: "Next request" }))
    await dock.findByRole("button", { name: /Greet in Welsh/ })
    ;(await next(merges)).answer(answer)

    const error = await findToast(title)
    expect(within(error).queryByRole("button", { name: "Reload" }) !== null).toBe(reloads)
    expect(dock.getByRole("button", { name: /Greet in French/ })).toBeTruthy()
    await mergeIn(dock)
  },
)

it("moves to the request after the merged one when an earlier one has already left", async () => {
  const { merges, user, call, dock } = await mountHolding()
  await user.click(dock.getByRole("button", { name: "Next request" }))
  await call((client) =>
    fakePullRequest({ owner: "glass-demo", repo: "greeter", number: 1 }).pipe(
      Effect.tap((pullRequest) => Effect.sync(() => pullRequest.edit({ state: "MERGED" }))),
      Effect.andThen(client.ListPullRequests()),
    ),
  )
  await dock.findByText("1/3")
  expect(dock.getByRole("button", { name: /Greet in Dutch/ })).toBeTruthy()

  await user.click(await mergeIn(dock))
  expect(dock.getByRole("button", { name: /Greet in Welsh/ })).toBeTruthy()
  ;(await next(merges)).proceed()
  await findToast("Merged #2")
  expect(dock.getByRole("button", { name: /Greet in Welsh/ })).toBeTruthy()
})

// Flaky: The Lead requests region did not appear in a full Windows run, then passed on the same seed.
it.skipIf(process.platform === "win32")(
  "selects a request whose merge failed while its Lead was closed",
  async () => {
    const { merges, user, dock } = await mountHolding()
    await user.click(dock.getByRole("button", { name: "Next request" }))
    await user.click(await mergeIn(dock))
    const merge = await next(merges)

    await user.click(screen.getByRole("link", { name: "Dashboard" }))
    await waitFor(() => expect(screen.queryByRole("region", { name: "Lead requests" })).toBeNull())
    merge.answer(Effect.fail(new StaleRevision()))
    await findToast("The pull request has new commits (#2)")

    window.history.back()
    await dockOf(/Greet in Dutch/)
  },
)

it("stays minimised for its Lead after you leave, and opens on the request you left", async ({
  onTestFinished,
}) => {
  onTestFinished(() => localStorage.removeItem(minimisedKey(lead.id)))
  const { user, dock } = await mountHolding()
  await user.click(dock.getByRole("button", { name: "Next request" }))
  await user.click(dock.getByRole("button", { name: "Needs you" }))
  expect(dock.queryByRole("button", { name: /Greet in Dutch/ })).toBeNull()
  expect(localStorage.getItem(minimisedKey(lead.id))).toBe("true")

  await user.click(screen.getByRole("link", { name: "Dashboard" }))
  await waitFor(() => expect(screen.queryByRole("region", { name: "Lead requests" })).toBeNull())
  window.history.back()

  const again = within(await screen.findByRole("region", { name: "Lead requests" }))
  expect(again.getByText("2/4")).toBeTruthy()
  expect(again.queryByRole("button", { name: /Greet in Dutch/ })).toBeNull()

  await user.click(again.getByRole("button", { name: "Needs you" }))
  expect(await again.findByRole("button", { name: /Greet in Dutch/ })).toBeTruthy()
})

// Flaky: The Lead requests region did not appear on Windows, then the file passed on reruns.
it.skipIf(process.platform === "win32")(
  "says auto-merge is on without taking the request for merged",
  async () => {
    const { user } = mount(askingForMerges({ mergeStateStatus: "BLOCKED" }), `/threads/${lead.id}`)

    const dock = await dockOf(/Greet in French/)
    await user.click(await dock.findByRole("button", { name: "Merge when ready" }))

    expect(await dock.findByText("Auto-merge on")).toBeTruthy()
    expect(dock.getByText("merge #1")).toBeTruthy()
    expect(dock.getByText("Needs you")).toBeTruthy()
    expect(dock.queryByRole("button", { name: /^Merge/ })).toBeNull()
  },
)

it("shows the checks that ran beside a merge ask, so the user needn't take the Lead's word", async () => {
  const { user } = mount(
    askingForMerges({
      checks: "FAILURE",
      checkContexts: [
        { kind: "CheckRun", name: "unit tests", status: "COMPLETED", conclusion: "SUCCESS" },
        { kind: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "FAILURE" },
      ],
    }),
    `/threads/${lead.id}`,
  )

  const dock = await dockOf(/Greet in French/)

  await user.click(await dock.findByRole("button", { name: "1 failing" }))

  const checks = within(await screen.findByRole("dialog", { name: "Checks" }))
  expect(checks.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    "lint",
    "unit tests",
  ])
})
