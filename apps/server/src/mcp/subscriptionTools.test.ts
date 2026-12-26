import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import { assert, it } from "@effect/vitest"
import { Context, Effect, Layer, Predicate, Schema } from "effect"
import type { Tool } from "effect/ai"
import { startFakeGitHub } from "../../test/fakeGitHub"
import { VIEWER } from "../../test/fakePullRequest"
import { fakeAuth } from "../../test/gitHubClient"
import { isolatedHome } from "../../test/harness"
import { fail, failed } from "../../test/pullRequestUpdates"
import {
  callTool,
  databaseWithAThread,
  startUsersTurn,
  subscriptionServices,
} from "../../test/subscriptionStore"
import { testConfig } from "../../test/testConfig"
import { greeterPullRequest } from "../../test/threadWithPullRequest"
import { EventLog } from "../EventLog"
import { FollowedRepositories } from "../FollowedRepositories"
import { GitHubAuth } from "../github/GitHubAuth"
import { GitHubClient } from "../github/GitHubClient"
import { GitHubSource } from "../GitHubSource"
import { PullRequestMirror } from "../PullRequestMirror"
import { SettingsStore } from "../SettingsStore"
import { Subscriptions } from "../Subscriptions"
import { TrackedRepositories } from "../TrackedRepositories"
import { SubscriptionToolHandlers, SubscriptionTools } from "./subscriptionTools"

type Tools = typeof SubscriptionTools.tools

const decodeSubscribed = Schema.decodeUnknownSync(SubscriptionTools.tools.subscribe.successSchema)

const decodeListed = Schema.decodeUnknownSync(
  SubscriptionTools.tools.list_subscriptions.successSchema,
)

const followingGreeter = Effect.gen(function* () {
  const github = yield* startFakeGitHub()

  const running = yield* Layer.build(
    SubscriptionToolHandlers.pipe(
      Layer.provide(GitHubSource.layer),
      Layer.provide(TrackedRepositories.layer),
      Layer.provideMerge(PullRequestMirror.layer),
      Layer.provideMerge(subscriptionServices),
      Layer.provideMerge(FollowedRepositories.layer),
      Layer.provide(SettingsStore.layer),
      Layer.provide(GitHubClient.layer),
      Layer.provide(Layer.succeed(GitHubAuth, fakeAuth(VIEWER.token))),
      Layer.provide(Layer.succeedContext(yield* databaseWithAThread)),
      Layer.provide(
        testConfig({
          GLASS_TOKEN: "test-launch-token",
          GLASS_HOME: yield* isolatedHome,
          GLASS_GITHUB_API_URL: github.url,
        }),
      ),
      Layer.provide(NodeFileSystem.layer),
    ),
  )

  const followed = Context.get(running, FollowedRepositories)
  const mirror = Context.get(running, PullRequestMirror)
  const repositories = yield* followed.follow("glass-demo/greeter")
  const turnId = yield* startUsersTurn.pipe(Effect.provide(running))

  const call = <Name extends keyof Tools>(
    name: Name,
    input: Tool.ParametersEncoded<Tools[Name]>,
    threadId = "thread",
  ) => callTool(SubscriptionTools, { threadId, turnId }, name, input).pipe(Effect.provide(running))

  return {
    github,
    call,
    events: Context.get(running, EventLog).list({ limit: 50 }),
    saved: Context.get(running, Subscriptions).list("thread"),
    sync: mirror.sync(VIEWER.login, repositories, () => []),
  }
})

const greeter = (number: number, repo = "greeter") => ({
  _tag: "PullRequest" as const,
  pullRequest: { owner: "glass-demo", repo, number },
})

it.live(
  "records standing CI, rejects a replacement head and leaves an ordinary Subscription alone",
  () =>
    Effect.gen(function* () {
      const { github, call, saved, events, sync } = yield* followingGreeter
      const head = "a".repeat(40)

      const pr = github.seedPullRequest({
        ...greeterPullRequest(7, "feature/greet"),
        head: { sha: head, files: {} },
        checks: "FAILURE",
      })

      const input = {
        pullRequest: greeter(7).pullRequest,
        head,
        deadline: "2099-01-01T00:00:00Z",
        note: "Check this commit",
      }

      yield* call("subscribe", { subject: greeter(7), note: "Keep it green" })
      yield* call("wait_for_checks", input)
      pr.checks = "SUCCESS"
      yield* call("wait_for_checks", { ...input, head: "b".repeat(40) })
      pr.checks = "PENDING"
      const listed = decodeListed(yield* call("list_subscriptions", {})).subscriptions
      assert.lengthOf(listed, 3)

      const { subscription } = Schema.decodeUnknownSync(
        SubscriptionTools.tools.wait_for_checks.successSchema,
      )(yield* call("wait_for_checks", input))

      yield* call("end_subscription", { subscriptionId: subscription.id })
      pr.checks = "SUCCESS"
      yield* sync
      assert.lengthOf(yield* saved, 3)
      assert.deepStrictEqual(
        (yield* events).events
          .flatMap(({ event }) =>
            Predicate.isTagged(event, "ChecksWaitEnded") ? [event.outcome] : [],
          )
          .toSorted(),
        ["failed", "head_changed"],
      )
    }),
)

it.live("subscribes to a PR for the default kinds, and replaces them when asked again", () =>
  Effect.gen(function* () {
    const { github, call, saved } = yield* followingGreeter
    github.seedPullRequest(greeterPullRequest(7, "feature/greet"))

    yield* call("subscribe", { subject: greeter(7), note: "Keep it green" })
    const first = yield* saved

    yield* call("subscribe", {
      subject: greeter(7),
      note: "Only rebase",
      kinds: ["MergeConflict"],
    })
    const replaced = yield* saved

    assert.deepStrictEqual(
      first.map(({ kinds, note }) => ({ kinds, note })),
      [
        {
          kinds: [
            "ChecksFailed",
            "ReviewFeedback",
            "UserComment",
            "ChangesRequested",
            "MergeConflict",
          ],
          note: "Keep it green",
        },
      ],
    )
    assert.deepStrictEqual(
      replaced.map(({ kinds, note }) => ({ kinds, note })),
      [{ kinds: ["MergeConflict"], note: "Only rebase" }],
    )
  }),
)

it.live(
  "refuses a PR outside the Followed repositories, one GitHub lacks, and one that ended",
  () =>
    Effect.gen(function* () {
      const { github, call, saved } = yield* followingGreeter
      github.seedPullRequest({ ...greeterPullRequest(7, "feature/done"), state: "MERGED" })
      github.seedPullRequest({ ...greeterPullRequest(8, "feature/dropped"), state: "CLOSED" })
      github.seedPullRequest({ ...greeterPullRequest(3, "feature/elsewhere"), repo: "other" })

      const refusals = yield* Effect.forEach(
        [greeter(3, "other"), greeter(99), greeter(7), greeter(8)],
        (subject) =>
          call("subscribe", { subject, note: "Go on once it merges" }).pipe(
            Effect.flip,
            Effect.map(({ message }) => message),
          ),
      )

      assert.deepStrictEqual(refusals, [
        "Glass only knows PRs in the repositories the user follows or a Thread works in, and glass-demo/other is neither. Ask the user to follow it in Glass.",
        "GitHub has no PR glass-demo/greeter#99, or the user's GitHub login can't see it.",
        "PR glass-demo/greeter#7 has already merged, so there's nothing left to tell you about.",
        "PR glass-demo/greeter#8 has already closed, so there's nothing left to tell you about.",
      ])
      assert.isEmpty(yield* saved)
    }),
)

it.live("replies with what already stands on a PR that Glass already reads in detail", () =>
  Effect.gen(function* () {
    const { github, call, sync } = yield* followingGreeter
    fail(github.seedPullRequest(greeterPullRequest(7, "feature/greet")), failed("lint"))
    const asking = { subject: greeter(7), note: "Keep it green" }

    yield* sync
    const before = decodeSubscribed(yield* call("subscribe", asking))
    yield* sync
    const after = decodeSubscribed(yield* call("subscribe", asking))

    assert.isNull(before.standing)
    assert.deepStrictEqual(
      after.standing?.map(({ _tag }) => _tag),
      ["ChecksFailed"],
    )
  }),
)

it.live("lists a Thread's Subscriptions to its agent, which alone can end one by its id", () =>
  Effect.gen(function* () {
    const { github, call, saved } = yield* followingGreeter
    github.seedPullRequest(greeterPullRequest(7, "feature/greet"))
    yield* call("subscribe", { subject: greeter(7), note: "Keep it green" })

    const { subscriptions } = decodeListed(yield* call("list_subscriptions", {}))
    const ending = { subscriptionId: subscriptions[0]!.id }
    const byAnother = yield* call("end_subscription", ending, "another-thread").pipe(Effect.flip)
    const kept = yield* saved
    yield* call("end_subscription", ending)
    const left = yield* saved
    const again = yield* call("end_subscription", ending).pipe(Effect.flip)

    const unknown =
      "You have no Subscription with that id. list_subscriptions names the ones you have."

    assert.deepStrictEqual(
      subscriptions.map(({ note }) => note),
      ["Keep it green"],
    )
    assert.strictEqual(byAnother.message, unknown)
    assert.lengthOf(kept, 1)
    assert.isEmpty(left)
    assert.strictEqual(again.message, unknown)
  }),
)
