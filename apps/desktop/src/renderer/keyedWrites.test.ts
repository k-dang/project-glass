import { Effect } from "effect"
import { expect, it, vi } from "vite-plus/test"
import { eventually } from "../../test/eventually"
import { createResolutions } from "./workspaceFeedback"
import {
  callBackend,
  FakeGitHub,
  fakePullRequest,
  type HeldCall,
  hold,
  next,
  testRegistry,
} from "../../test/testBackend"
import { pullRequestRef } from "../../test/workspace"
import { base } from "../../test/pullRequests"

it("lets a write finish after its store is disposed, then releases its atom state", async () => {
  const calls: Array<HeldCall<"SetReviewThreadResolved">> = []
  const finished = vi.fn<() => void>()
  const interrupted = vi.fn<() => void>()

  const registry = testRegistry({
    seed: Effect.map(FakeGitHub, (github) =>
      github
        .seedPullRequest({ number: pullRequestRef.number, base: base("b0"), head: base("h1") })
        .addReviewThread({ path: "greet.ts", line: 2, comments: [] }),
    ),
    handlers: {
      SetReviewThreadResolved: (payload, options) =>
        hold(calls)(payload, options).pipe(
          Effect.tap(() => Effect.sync(finished)),
          Effect.onInterrupt(() => Effect.sync(interrupted)),
        ),
    },
  })

  const reviewThreadId = await callBackend(registry, () =>
    Effect.map(fakePullRequest(), ({ reviewThreads }) => reviewThreads[0]!.id),
  )

  const baseline = registry.getNodes().size

  const writes = createResolutions(registry)

  writes.set(reviewThreadId, true)
  const call = await next(calls)
  writes.dispose()
  await Promise.resolve()

  expect(interrupted).not.toHaveBeenCalled()
  call.proceed()

  await eventually(() => expect(finished).toHaveBeenCalledOnce())
  await eventually(() => expect(registry.getNodes().size).toBe(baseline))
})
