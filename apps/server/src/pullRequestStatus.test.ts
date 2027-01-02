import { assert, it } from "@effect/vitest"
import { GitHubUnavailable, PullRequestStatus, Revision } from "@glass/contracts"
import { DateTime, Deferred, Effect, Fiber, Stream } from "effect"
import { TestClock } from "effect/testing"
import { clientWith } from "../test/gitHubClient"
import { until } from "../test/until"
import { GitHubClient } from "./github/GitHubClient"
import { PullRequestStatuses } from "./pullRequestStatus"

it.effect(
  "shares in-flight refreshes, skips unchanged values and stops polling with the last watcher",
  () =>
    Effect.gen(function* () {
      const github = yield* clientWith(() => Promise.reject(new Error("Unexpected fetch")))
      const first = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()
      const revision = new Revision({ base: "base", head: "head" })
      const updatedAt = yield* DateTime.now
      let calls = 0

      const read = Effect.gen(function* () {
        calls++

        if (calls === 1) {
          yield* Deferred.succeed(first, undefined)
          yield* Deferred.await(release)
        }

        if (calls === 3) return yield* new GitHubUnavailable({ message: "offline" })

        return {
          revision: calls < 4 ? revision : new Revision({ base: "base", head: "next" }),
          updatedAt,
          merged: null,
          status: new PullRequestStatus({
            state: "open",
            approval: null,
            reviewers: [],
            checks: [],
            mergeable: "checking",
            mergeAction: null,
            mergeUnderWay: null,
          }),
        }
      })

      yield* Effect.gen(function* () {
        const statuses = yield* PullRequestStatuses
        const pullRequestId = "pr"

        const watch = statuses.watch({
          pullRequestId,
          workspace: { revision, updatedAt, requestedReviewers: [] },
        })

        const seen: boolean[] = []

        const watcher = yield* until(
          watch.pipe(
            Stream.tap((value) =>
              Effect.sync(() => {
                seen.push(value.changed)
              }),
            ),
          ),
          (value) => value.changed,
        ).pipe(Effect.forkChild)

        yield* Deferred.await(first)
        yield* statuses.refresh(pullRequestId)
        yield* statuses.refresh(pullRequestId)
        yield* Deferred.succeed(release, undefined)
        yield* TestClock.adjust("30 seconds")
        assert.strictEqual(calls, 2)
        yield* TestClock.adjust("60 seconds")
        yield* Fiber.join(watcher)
        assert.deepStrictEqual(seen, [false, true])

        const current = yield* until(
          statuses.watch({
            pullRequestId,
            workspace: {
              revision: new Revision({ base: "base", head: "next" }),
              updatedAt,
              requestedReviewers: [],
            },
          }),
        )

        assert.isFalse(current.changed)
        yield* statuses.refresh(pullRequestId)
        yield* TestClock.adjust("1 minute")
        assert.strictEqual(calls, 4)
      }).pipe(
        Effect.provide(PullRequestStatuses.layer),
        Effect.provideService(GitHubClient, { ...github, pullRequestStatus: () => read }),
      )
    }),
)

it.effect("discards a pre-merge read and immediately retries a failed observation on return", () =>
  Effect.gen(function* () {
    const github = yield* clientWith(() => Promise.reject(new Error("Unexpected fetch")))
    const started = yield* Deferred.make<void>()
    const release = yield* Deferred.make<void>()
    let calls = 0

    const read = Effect.gen(function* () {
      const call = ++calls

      if (call === 1) {
        yield* Deferred.succeed(started, undefined)
        yield* Deferred.await(release)
      }

      if (call === 3) return yield* new GitHubUnavailable({ message: "offline" })

      return {
        revision: new Revision({ base: "base", head: "head" }),
        updatedAt: yield* DateTime.now,
        merged: null,
        status: new PullRequestStatus({
          state: call === 1 ? "open" : "merged",
          approval: null,
          reviewers: [],
          checks: [],
          mergeable: "checking",
          mergeAction: null,
          mergeUnderWay: null,
        }),
      }
    })

    yield* Effect.gen(function* () {
      const statuses = yield* PullRequestStatuses

      const watch = statuses.watch({
        pullRequestId: "pr",
        workspace: {
          revision: new Revision({ base: "base", head: "head" }),
          updatedAt: yield* DateTime.now,
          requestedReviewers: [],
        },
      })

      const seen: string[] = []

      const watcher = yield* until(
        watch.pipe(
          Stream.tap(({ status }) =>
            Effect.sync(() => {
              if (status) seen.push(status.state)
            }),
          ),
        ),
        (value) => value.status?.state === "merged",
      ).pipe(Effect.forkChild)

      yield* Deferred.await(started)
      yield* TestClock.adjust("1 second")
      yield* statuses.reread("pr")
      yield* Deferred.succeed(release, undefined)
      yield* Fiber.join(watcher)
      assert.deepStrictEqual(seen, ["merged"])
      const active = yield* Stream.runDrain(watch).pipe(Effect.forkChild)
      yield* TestClock.adjust("30 seconds")
      assert.strictEqual(calls, 3)
      yield* Fiber.interrupt(active)
      yield* until(watch)
      assert.strictEqual(calls, 4)
    }).pipe(
      Effect.provide(PullRequestStatuses.layer),
      Effect.provideService(GitHubClient, { ...github, pullRequestStatus: () => read }),
    )
  }),
)
