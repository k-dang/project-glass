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
import type { FakePullRequestSeed } from "../../../server/test/desktopTests"
import { holdMerged } from "../../test/mergedHold"
import { base } from "../../test/pullRequests"
import {
  combined,
  FakeGitHub,
  hold,
  type HeldCall,
  next,
  seedIssues,
  seedThreads,
} from "../../test/testBackend"
import { threadFields } from "../../test/thread"
import { mount } from "../../test/threadApp"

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
        ]),
        Effect.map(FakeGitHub, (github) => {
          for (const number of [1, 2, 3])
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

it("shows a request as merging, then merged, before the next one takes its place", async () => {
  const merges: Array<HeldCall<"MergePullRequest">> = []
  const merged = holdMerged()

  const { user } = mount(
    combined(askingForMerges(), { handlers: { MergePullRequest: hold(merges) } }),
    `/threads/${lead.id}`,
  )

  const dock = await dockOf(/Greet in French/)
  await waitFor(() => expect(enabled(dock.getByRole("button", { name: "Merge" }))).toBe(true))
  await user.click(dock.getByRole("button", { name: "Merge" }))

  const merge = await next(merges)
  expect(enabled(dock.getByRole("button", { name: "Merging…" }))).toBe(false)

  merge.proceed()
  expect(await dock.findByText("Merged #1")).toBeTruthy()
  await waitFor(() =>
    expect(
      within(screen.getByRole("region", { name: "Done" })).getByText("Greet in French"),
    ).toBeTruthy(),
  )
  expect(dock.getByRole("button", { name: /Greet in French/ })).toBeTruthy()
  expect(dock.queryByRole("button", { name: "Merge" })).toBeNull()
  expect(dock.queryByText("Needs you")).toBeNull()

  await merged.end()
  expect(await dock.findByRole("button", { name: /Greet in Dutch/ })).toBeTruthy()
  expect(dock.getByText("Needs you")).toBeTruthy()
  expect(dock.queryByText("Merged #1")).toBeNull()
})

it("brings a request's Merge back when GitHub refuses", async () => {
  const merges: Array<HeldCall<"MergePullRequest">> = []

  const { user } = mount(
    combined(askingForMerges(), { handlers: { MergePullRequest: hold(merges) } }),
    `/threads/${lead.id}`,
  )

  const dock = await dockOf(/Greet in French/)
  await waitFor(() => expect(enabled(dock.getByRole("button", { name: "Merge" }))).toBe(true))
  await user.click(dock.getByRole("button", { name: "Merge" }))
  ;(await next(merges)).answer(Effect.fail(new StaleRevision()))

  expect(await screen.findByRole("button", { name: "Reload" })).toBeTruthy()
  expect(enabled(dock.getByRole("button", { name: "Merge" }))).toBe(true)
  expect(dock.getByText("merge #1")).toBeTruthy()
})

it("says auto-merge is on without taking the request for merged", async () => {
  const { user } = mount(askingForMerges({ mergeStateStatus: "BLOCKED" }), `/threads/${lead.id}`)

  const dock = await dockOf(/Greet in French/)
  await user.click(await dock.findByRole("button", { name: "Merge when ready" }))

  expect(await dock.findByText("Auto-merge on")).toBeTruthy()
  expect(dock.getByText("merge #1")).toBeTruthy()
  expect(dock.getByText("Needs you")).toBeTruthy()
  expect(dock.queryByRole("button", { name: /^Merge/ })).toBeNull()
})

it("brings Merge back when Glass fails unexpectedly, rather than merging forever", async () => {
  const merges: Array<HeldCall<"MergePullRequest">> = []

  const { user } = mount(
    combined(askingForMerges(), { handlers: { MergePullRequest: hold(merges) } }),
    `/threads/${lead.id}`,
  )

  const dock = await dockOf(/Greet in French/)
  await waitFor(() => expect(enabled(dock.getByRole("button", { name: "Merge" }))).toBe(true))
  await user.click(dock.getByRole("button", { name: "Merge" }))
  ;(await next(merges)).answer(Effect.die("boom"))

  await waitFor(() => expect(enabled(dock.getByRole("button", { name: "Merge" }))).toBe(true))
})

it("moves on to the request after the merged one, not back to the first", async () => {
  const merged = holdMerged()
  const { user } = mount(askingForMerges(), `/threads/${lead.id}`)
  const dock = await dockOf(/Greet in French/)
  await user.click(dock.getByRole("button", { name: "Next request" }))
  await dock.findByRole("button", { name: /Greet in Dutch/ })
  await waitFor(() => expect(enabled(dock.getByRole("button", { name: "Merge" }))).toBe(true))
  await user.click(dock.getByRole("button", { name: "Merge" }))

  expect(await dock.findByText("Merged #2")).toBeTruthy()
  await merged.end()
  expect(await dock.findByRole("button", { name: /Greet in Welsh/ })).toBeTruthy()
})
