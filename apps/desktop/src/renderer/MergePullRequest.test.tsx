// @vitest-environment happy-dom
import { RegistryContext } from "@effect/atom-react"
import { Merge, type MergeAction, MergeWhenReady, PullRequest } from "@glass/contracts"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { Effect } from "effect"
import { expect, it, vi } from "vite-plus/test"
import { findToast } from "../../test/toast"
import { Toaster } from "@/components/ui/toast"
import type { FakePullRequestSeed } from "../../../server/test/desktopTests"
import { MergePullRequest } from "./MergePullRequest"
import {
  callBackend,
  FakeGitHub,
  fakePullRequest,
  type Handlers,
  type HeldCall,
  hold,
  next,
  testRegistry,
} from "../../test/testBackend"
import { pullRequestFields, revision } from "../../test/workspace"
import { base } from "../../test/pullRequests"

const mount = async (
  mergeAction: MergeAction | null,
  {
    seed = {},
    handlers = {},
  }: {
    readonly seed?: Partial<FakePullRequestSeed>
    readonly handlers?: Partial<Handlers>
  } = {},
) => {
  const registry = testRegistry({
    seed: Effect.map(FakeGitHub, (github) =>
      github.seedPullRequest({
        number: pullRequestFields.ref.number,
        base: base(revision.base),
        head: base(revision.head),
        ...seed,
      }),
    ),
    handlers,
  })

  const pullRequest = await callBackend(registry, () => fakePullRequest())
  const onReload = vi.fn<() => void>()

  const view = (action: MergeAction | null) => (
    <RegistryContext.Provider value={registry}>
      <MergePullRequest
        pullRequest={
          new PullRequest({ ...pullRequestFields, id: pullRequest.id, mergeAction: action })
        }
        revision={revision}
        onReload={onReload}
      />
      <Toaster />
    </RegistryContext.Provider>
  )

  const { rerender } = render(view(mergeAction))

  return {
    onReload,
    pullRequest,
    user: userEvent.setup(),
    changeAction: (action: MergeAction | null) => rerender(view(action)),
  }
}

it("merges in one click, then hides Merge and reloads the PR", async () => {
  const { onReload, user, pullRequest } = await mount(Merge.make({ method: "squash" }))

  await user.click(screen.getByRole("button", { name: "Merge" }))

  await findToast("Merged #42")
  expect(pullRequest.mergedWith).toBe("SQUASH")
  expect(screen.queryByRole("button", { name: "Merge" })).toBeNull()
  expect(onReload).toHaveBeenCalledOnce()
})

it("keeps Merge disabled while sending, even when GitHub's merge action changes", async () => {
  const merges: Array<HeldCall<"MergePullRequest">> = []

  const { user, changeAction } = await mount(MergeWhenReady.make({ method: "squash" }), {
    handlers: { MergePullRequest: hold(merges) },
  })

  await user.click(screen.getByRole("button", { name: "Merge when ready" }))
  await next(merges)
  changeAction(Merge.make({ method: "squash" }))

  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Turning on auto-merge…" }).disabled,
  ).toBe(true)
})

it("shows GitHub's reason when it won't merge, leaving Merge in place", async () => {
  const { onReload, user, pullRequest } = await mount(Merge.make({ method: "squash" }), {
    seed: { mergeMethods: ["MERGE"] },
  })

  await user.click(screen.getByRole("button", { name: "Merge" }))

  const error = await findToast("GitHub didn't merge the pull request (#42)")
  expect(error.textContent).toContain("Merge method is not allowed for this repository")
  expect(screen.getByRole("button", { name: "Merge" })).toBeDefined()
  expect(onReload).not.toHaveBeenCalled()
  expect(pullRequest.state).toBe("OPEN")
})
