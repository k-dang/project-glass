// @vitest-environment happy-dom
import { RegistryContext } from "@effect/atom-react"
import { AutoMergeNotOn, type MergeUnderWay, PullRequest } from "@glass/contracts"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { Effect } from "effect"
import { expect, it, vi } from "vite-plus/test"
import { Toaster } from "@/components/ui/toast"
import { base } from "../../test/pullRequests"
import {
  callBackend,
  FakeGitHub,
  fakePullRequest,
  type Handlers,
  testRegistry,
} from "../../test/testBackend"
import { findToast } from "../../test/toast"
import { pullRequestFields, revision } from "../../test/workspace"
import { StatusChips } from "./PullRequestStatus"

const mount = async (mergeUnderWay: MergeUnderWay | null, handlers: Partial<Handlers> = {}) => {
  const registry = testRegistry({
    seed: Effect.map(FakeGitHub, (github) => {
      const pr = github.seedPullRequest({
        number: pullRequestFields.ref.number,
        mergeStateStatus: "BLOCKED",
        base: base(revision.base),
        head: base(revision.head),
      })

      pr.autoMerge = true
    }),
    handlers,
  })

  const pullRequest = await callBackend(registry, () => fakePullRequest())
  const onReload = vi.fn<() => void>()

  render(
    <RegistryContext.Provider value={registry}>
      <StatusChips
        pullRequest={new PullRequest({ ...pullRequestFields, id: pullRequest.id, mergeUnderWay })}
        onReload={onReload}
      />
      <Toaster />
    </RegistryContext.Provider>,
  )

  return { onReload, pullRequest, user: userEvent.setup() }
}

it("turns off auto-merge from its status, then hides it and reloads the PR", async () => {
  const { onReload, pullRequest, user } = await mount("auto-merge")

  await user.click(screen.getByRole("button", { name: "Auto-merge on" }))
  await user.click(await screen.findByRole("button", { name: "Turn off auto-merge" }))

  await findToast("Auto-merge off #42")
  expect(pullRequest.autoMerge).toBe(false)
  expect(screen.queryByText("Auto-merge on")).toBeNull()
  expect(onReload).toHaveBeenCalledOnce()
})

it("offers no control without auto-merge, and leaves the merge queue a plain status", async () => {
  await mount("merge-queue")

  expect(screen.getByText("In merge queue")).toBeDefined()
  expect(screen.queryByRole("button", { name: /merge/i })).toBeNull()
})

it("says so when the PR merged first", async () => {
  const { onReload, user } = await mount("auto-merge", {
    TurnOffAutoMerge: () => Effect.fail(new AutoMergeNotOn({ now: "merged" })),
  })

  await user.click(screen.getByRole("button", { name: "Auto-merge on" }))
  await user.click(await screen.findByRole("button", { name: "Turn off auto-merge" }))

  await findToast("The pull request already merged (#42)")
  expect(onReload).not.toHaveBeenCalled()
})
