import { assert, it } from "@effect/vitest"
import { PullRequestOpen, PullRequestRef, ThreadPullRequest } from "@glass/contracts"
import { Effect, Layer, Ref } from "effect"
import { GitHubSource } from "./GitHubSource"
import { PullRequestLists } from "./PullRequestLists"
import { subscribeThreadToPullRequest } from "./subscribeThreadToPullRequest"
import { Subscriptions } from "./Subscriptions"
import { ThreadPullRequests } from "./ThreadPullRequests"
import { Threads } from "./Threads"
import { ThreadStandings } from "./ThreadStandings"

const ref = new PullRequestRef({ owner: "glass-demo", repo: "greeter", number: 7 })

it.effect("leaves no Subscription when the Thread settles while Glass finds what stands", () =>
  Effect.gen(function* () {
    const settled = yield* Ref.make(false)
    const followed = yield* Ref.make(false)

    const refused = yield* subscribeThreadToPullRequest.pipe(
      Effect.flatMap((subscribe) => subscribe("thread", ref)),
      Effect.provide([
        Layer.mock(ThreadPullRequests)({
          ofThread: () =>
            Effect.succeed([
              new ThreadPullRequest({
                threadId: "thread",
                ref,
                url: "https://github.com/glass-demo/greeter/pull/7",
                title: "Greet by name",
                state: PullRequestOpen.make({
                  checks: "failing",
                  isDraft: false,
                  mergeConflict: false,
                  changesRequested: false,
                }),
              }),
            ]),
        }),
        Layer.mock(GitHubSource)({
          cursorBeforeStanding: () => Ref.set(settled, true).pipe(Effect.as(0)),
        }),
        Layer.mock(ThreadStandings)({ isSettled: () => Ref.get(settled) }),
        Layer.mock(Threads)({
          saveFor: (_threadId, { check, save }) => Effect.andThen(check, save),
        }),
        Layer.mock(Subscriptions)({ follow: () => Ref.set(followed, true) }),
        Layer.mock(PullRequestLists)({ refreshSoon: Effect.void }),
      ]),
      Effect.flip,
    )

    assert.strictEqual(
      refused.message,
      "This Thread is Settled. Bring it back or write to it first.",
    )
    assert.isFalse(yield* Ref.get(followed))
  }),
)
