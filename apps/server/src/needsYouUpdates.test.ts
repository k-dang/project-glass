import { assert, it } from "@effect/vitest"
import { Effect } from "effect"
import { VIEWER } from "../test/fakePullRequest"
import { withSkippableWaits } from "../test/deadlines"
import { listsUnfinished, needsYouWhen, requestsOf } from "../test/needsYouWhen"
import { fail, failed, subscribe } from "../test/pullRequestUpdates"
import { hiddenFromScriptedAskUser, holding, settled, threadsFixture } from "../test/threadsFixture"
import { greeterPullRequest, pullRequestFor } from "../test/threadWithPullRequest"
import { QUICK_RETRY_SPACING } from "./reconnecting"

const ownPullRequest = (note: string, kinds?: Parameters<typeof subscribe>[2]) =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    yield* f.client.FollowRepository({ input: "glass-demo/greeter" })
    const own = yield* pullRequestFor(f, 7, undefined, { author: VIEWER.login })
    yield* f.send(own.thread.id, subscribe(note, own.pullRequest, kinds))
    yield* f.transcript(own.thread.id, settled(2))
    yield* f.client.ListPullRequests()

    return { ...f, ...own }
  })

it.live("lists a Thread whose Update was cut off when its Sandbox host was lost", () =>
  withSkippableWaits(QUICK_RETRY_SPACING, (skipQuickRetries) =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      yield* f.client.FollowRepository({ input: "glass-demo/greeter" })
      const pullRequest = f.github.seedPullRequest(greeterPullRequest(8, "feature/mine"))

      const thread = yield* f.startSandbox(
        subscribe("Keep it green\nduring-update:hold:fixing", pullRequest),
      )

      yield* f.transcript(thread.id, settled(1))
      fail(pullRequest, failed("lint"))
      yield* f.client.ListPullRequests()
      yield* f.transcript(thread.id, (turns) => turns.length === 2 && holding(turns))

      yield* Effect.promise(() => f.sandboxes.killHost(thread.id))
      yield* skipQuickRetries

      yield* needsYouWhen(f.client, listsUnfinished(thread.id))
      const turns = yield* f.transcript(thread.id, settled(2))
      assert.strictEqual(turns.at(-1)?.ended?.ending._tag, "CutOff")
    }),
  ),
)

it.live("lists a Thread whose Update stopped at a Permission request", () =>
  Effect.gen(function* () {
    const f = yield* ownPullRequest("Keep it green")
    const asking = subscribe("Keep it green\nduring-update:ask permission", f.pullRequest)
    yield* f.send(f.thread.id, hiddenFromScriptedAskUser(asking))
    yield* f.transcript(f.thread.id, settled(3))

    fail(f.pullRequest, failed("lint"))
    yield* f.client.ListPullRequests()

    const listed = yield* needsYouWhen(
      f.client,
      (items) => requestsOf(items, f.thread.id).length > 0,
    )

    assert.strictEqual(listed.length, 1)
  }),
)
