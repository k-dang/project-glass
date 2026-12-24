import { assert, describe, it } from "@effect/vitest"
import { GitHubUnavailable, Revision, StaleRevision } from "@glass/contracts"
import { Deferred, Effect, Fiber, Redacted, Schema } from "effect"
import { TestClock } from "effect/testing"
import { clientWith } from "../../test/gitHubClient"
import { GitHubAuth } from "./GitHubAuth"

const Operation = Schema.Struct({
  operationName: Schema.String,
  variables: Schema.Struct({ id: Schema.String }),
})

describe("GitHub request deadlines", () => {
  for (const stall of ["credentials", "headers", "body"] as const) {
    it.effect(`times out stalled ${stall}, aborting the request and releasing the next write`, () =>
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>()
        const aborted = yield* Deferred.make<void>()
        const operations: Array<typeof Operation.Type> = []
        let held = true

        const auth = GitHubAuth.of({
          resolveToken: Effect.suspend(() => {
            if (stall === "credentials" && held) {
              held = false

              return Deferred.succeed(started, undefined).pipe(
                Effect.andThen(Effect.never),
                Effect.onInterrupt(() => Deferred.succeed(aborted, undefined)),
              )
            }

            return Effect.succeed({ token: Redacted.make("test-token"), source: "gh" as const })
          }),
          forgetToken: Effect.void,
        })

        const fetch: typeof globalThis.fetch = async (input, init) => {
          const request = new Request(input, init)
          const operation = Schema.decodeUnknownSync(Operation)(await request.json())
          operations.push(operation)

          if (held) {
            held = false

            const abort = (stop: (error: Error) => void) => {
              request.signal.addEventListener(
                "abort",
                () => {
                  Deferred.doneUnsafe(aborted, Effect.void)
                  stop(new Error("Request aborted"))
                },
                { once: true },
              )
            }

            return new Promise<Response>((resolve, reject) => {
              if (stall === "body") {
                resolve(
                  new Response(
                    new ReadableStream({
                      start(controller) {
                        abort((error) => controller.error(error))
                        controller.enqueue(new TextEncoder().encode('{"data":'))
                      },
                    }),
                  ),
                )
              } else {
                abort(reject)
              }

              Deferred.doneUnsafe(started, Effect.void)
            })
          }

          return Response.json({
            data:
              operation.operationName === "DraftState"
                ? { node: { state: "PENDING" } }
                : { updatePullRequestReviewComment: { clientMutationId: null } },
          })
        }

        const github = yield* clientWith(fetch, auth)

        const first = yield* github
          .updateDraft("D1", "First")
          .pipe(Effect.flip, Effect.forkChild({ startImmediately: true }))

        yield* Deferred.await(started)

        const next = yield* github
          .updateDraft("D2", "Next")
          .pipe(Effect.forkChild({ startImmediately: true }))

        assert.isUndefined(first.pollUnsafe())
        assert.isUndefined(next.pollUnsafe())

        yield* TestClock.adjust("31 seconds")
        assert.deepStrictEqual(
          yield* Fiber.join(first),
          new GitHubUnavailable({
            message: "GitHub took too long answering. Reload before trying again.",
          }),
        )
        yield* Deferred.await(aborted)
        yield* Fiber.join(next)

        assert.deepStrictEqual(
          operations.map(({ variables }) => variables.id),
          stall === "credentials" ? ["D2", "D2"] : ["D1", "D2", "D2"],
        )
      }),
    )
  }
})

describe("GitHub requests", () => {
  it.live("a second connection check can succeed even when the first one fails", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>()
      const first = Promise.withResolvers<Response>()

      const github = yield* clientWith(async () =>
        Deferred.doneUnsafe(started, Effect.void)
          ? first.promise
          : Response.json({ login: "octocat" }),
      )

      const checking = yield* Effect.forkChild(Effect.flip(github.viewer))
      yield* Deferred.await(started)
      const next = yield* github.viewer
      first.resolve(new Response(null, { status: 500 }))

      assert.instanceOf(yield* Fiber.join(checking), GitHubUnavailable)
      assert.strictEqual(next.login, "octocat")
    }),
  )

  it.live("a mutation checks the Revision again even if an older read is pending", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>()
      const old = Promise.withResolvers<Response>()
      const revision = new Revision({ base: "base", head: "old" })

      const response = (headRefOid: string) =>
        Response.json({
          data: {
            node: {
              baseRefOid: revision.base,
              headRefOid,
              updatedAt: "2026-01-01T00:00:00Z",
              reviews: { nodes: [] },
            },
          },
        })

      const operations: Array<string> = []

      const github = yield* clientWith(async (input, init) => {
        const { operationName } = Schema.decodeUnknownSync(
          Schema.Struct({ operationName: Schema.String }),
        )(await new Request(input, init).json())

        operations.push(operationName)

        if (operations.length === 1) {
          Deferred.doneUnsafe(started, Effect.void)

          return old.promise
        }

        return response("new")
      })

      const earlier = yield* Effect.forkChild(
        github.setFileViewed("pr", revision, "src/greet.ts", true),
      )

      yield* Deferred.await(started)

      const error = yield* Effect.flip(github.setFileViewed("pr", revision, "README.md", true))

      old.resolve(response("old"))

      yield* Fiber.join(earlier)
      assert.deepStrictEqual(error, new StaleRevision())
      assert.deepStrictEqual(operations, [
        "PullRequestRevision",
        "PullRequestRevision",
        "MarkFileAsViewed",
      ])
    }),
  )

  it.live("a GraphQL throttle pauses later REST reads and writes without replaying feedback", () =>
    Effect.gen(function* () {
      let requests = 0

      const github = yield* clientWith(async () => {
        requests++

        return Response.json(
          { errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded" }] },
          {
            headers: { "retry-after": "120" },
          },
        )
      })

      const error = yield* Effect.flip(github.updateDraft("D1", "Feedback"))
      assert.instanceOf(error, GitHubUnavailable)
      assert.include(error.message, "paused until")
      assert.instanceOf(yield* Effect.flip(github.viewer), GitHubUnavailable)
      assert.instanceOf(yield* Effect.flip(github.updateDraft("D1", "Feedback")), GitHubUnavailable)
      assert.strictEqual(requests, 1)
    }),
  )
})
