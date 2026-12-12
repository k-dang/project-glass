// @vitest-environment happy-dom
import { RegistryContext } from "@effect/atom-react"
import { GitHubUnavailable } from "@glass/contracts"
import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { createAgent } from "@ui-sdk/react/agent"
import { Effect } from "effect"
import { afterEach, expect, it } from "vite-plus/test"
import { ReviewThread } from "./ReviewThreads"
import { ReplyStore } from "./useReplies"
import { createReactions, createResolutions } from "./workspaceFeedback"
import { seedGreeting } from "../../test/pullRequests"
import { type HeldCall, hold, loadWorkspace, next, testRegistry } from "../../test/testBackend"
import { hunks, recordedPullRequest } from "../../test/workspace"

afterEach(cleanup)

const agent = createAgent()

const renderReviewThread = async () => {
  const calls: Array<HeldCall<"SetReviewThreadResolved">> = []

  const registry = testRegistry({
    seed: Effect.map(seedGreeting(), (pullRequest) => {
      for (const line of [2, 3])
        pullRequest.addReviewThread({
          path: "greet.ts",
          line,
          diffHunk: hunks,
          comments: [{ author: "hubot", bodyHtml: "<p>Why there?</p>" }],
        })
    }),
    handlers: { SetReviewThreadResolved: hold(calls) },
  })

  const { lineReviewThreads } = await loadWorkspace(registry)

  const resolutions = createResolutions(registry)

  render(
    <RegistryContext.Provider value={registry}>
      <ReviewThread
        reviewThread={lineReviewThreads[0]!}
        replies={new ReplyStore(registry, recordedPullRequest, () => {})}
        resolutions={resolutions}
        reactions={createReactions(registry)}
      />
    </RegistryContext.Provider>,
  )

  return { calls, resolutions, ids: lineReviewThreads.map(({ id }) => id) }
}

const offline = () => new GitHubUnavailable({ message: "Offline" })

it("keeps an unresolved Review thread unresolved until GitHub confirms, then retries a failed resolve", async () => {
  const {
    calls,
    ids: [reviewThreadId],
  } = await renderReviewThread()

  const user = userEvent.setup()
  const resolve = { name: "Resolve Review thread on greet.ts line +2" }

  expect(screen.getByText(/Unresolved Review thread/)).toBeTruthy()
  await user.click(screen.getByRole("button", resolve))

  const failed = await next(calls)

  expect(failed.payload).toEqual({ reviewThreadId, resolved: true })
  expect(screen.getByText("Resolving…")).toBeTruthy()
  expect(screen.getByText(/Unresolved Review thread/)).toBeTruthy()
  failed.answer(Effect.fail(offline()))

  await screen.findByText(/Couldn't resolve this Review thread/)
  expect(screen.getByText(/Unresolved Review thread/)).toBeTruthy()
  expect(screen.queryByRole("button", resolve)).toBeNull()

  await user.click(
    screen.getByRole("button", { name: "Retry resolving Review thread on greet.ts line +2" }),
  )
  const retry = await next(calls)

  expect(retry.payload).toEqual({ reviewThreadId, resolved: true })
  expect(screen.getByText("Resolving…")).toBeTruthy()
  retry.proceed()

  await screen.findByRole("button", { name: "Unresolve Review thread on greet.ts line +2" })
  expect(screen.getByText(/Resolved Review thread/)).toBeTruthy()
  expect(screen.queryByText(/Couldn't resolve this Review thread/)).toBeNull()
})

it("ignores duplicate writes to the same Review thread while other Review threads can resolve", async () => {
  const {
    calls,
    resolutions,
    ids: [shown, other],
  } = await renderReviewThread()

  resolutions.set(shown!, true)
  const first = await next(calls)
  resolutions.set(shown!, false)
  resolutions.set(other!, true)

  const second = await next(calls)
  expect(second.payload).toEqual({ reviewThreadId: other, resolved: true })
  expect(calls).toHaveLength(0)
  second.proceed()
  first.proceed()

  await screen.findByRole("button", { name: "Unresolve Review thread on greet.ts line +2" })
})

it("lets an agent expand a resolved Review thread to read its comments", async () => {
  const {
    calls,
    resolutions,
    ids: [reviewThreadId],
  } = await renderReviewThread()

  resolutions.set(reviewThreadId!, true)
  ;(await next(calls)).proceed()
  await screen.findByRole("button", { name: "Unresolve Review thread on greet.ts line +2" })
  expect(screen.queryByText("Why there?")).toBeNull()

  const label = "Resolved Review thread on line +2"
  expect(agent.snapshot().filter((entry) => entry.component === "collapsible")).toEqual([
    expect.objectContaining({ label: expect.stringContaining(label), open: false }),
  ])

  const result = await agent.act({ steps: [{ ref: label, action: "setOpen", args: [true] }] })

  expect(result.error).toBeUndefined()
  expect(screen.getByText("Why there?")).toBeTruthy()
})
