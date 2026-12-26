import { assert, describe, it } from "@effect/vitest"
import {
  DescriptionChanged,
  DescriptionRejected,
  PullRequestRef,
  SavedDescription,
} from "@glass/contracts"
import { Effect } from "effect"
import { startSignedInBackend } from "../../test/harness"

const seed = {
  base: { sha: "b0", files: { "greet.ts": "hello\n" } },
  head: { sha: "h1", files: { "greet.ts": "hello\nworld\n" } },
  body: "Old",
}

describe("Updating a PR's description", () => {
  it.live("saves it, and saves it again when the first answer was lost", () =>
    Effect.gen(function* () {
      const { github, client } = yield* startSignedInBackend
      const pr = github.seedPullRequest(seed)
      const change = { pullRequestId: pr.id, previous: "Old", description: "New" }
      const expected = new SavedDescription({ description: "New", descriptionHtml: "<p>New</p>" })

      assert.deepStrictEqual(yield* client.UpdatePullRequestDescription(change), expected)
      assert.deepStrictEqual(yield* client.UpdatePullRequestDescription(change), expected)

      const { pullRequest } = yield* client.LoadPullRequest({ pullRequest: new PullRequestRef(pr) })
      assert.strictEqual(pullRequest.description, "New")
    }),
  )

  it.live("leaves a description someone else changed, and says what it is now", () =>
    Effect.gen(function* () {
      const { github, client } = yield* startSignedInBackend
      const pr = github.seedPullRequest(seed)
      pr.describe("Theirs")

      const error = yield* Effect.flip(
        client.UpdatePullRequestDescription({
          pullRequestId: pr.id,
          previous: "Old",
          description: "Mine",
        }),
      )

      assert.deepStrictEqual(error, new DescriptionChanged({ current: "Theirs" }))
      assert.strictEqual(pr.body, "Theirs")
    }),
  )

  it.live("passes on why GitHub refused it", () =>
    Effect.gen(function* () {
      const { github, client } = yield* startSignedInBackend
      const pr = github.seedPullRequest(seed)

      const error = yield* Effect.flip(
        client.UpdatePullRequestDescription({
          pullRequestId: pr.id,
          previous: "Old",
          description: "x".repeat(65_537),
        }),
      )

      assert.deepStrictEqual(
        error,
        new DescriptionRejected({ message: "Body is too long (maximum is 65536 characters)" }),
      )
    }),
  )
})
