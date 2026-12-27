import { assert, it } from "@effect/vitest"
import { PullRequestRef, PullRequestSubject, UserCommentEvent } from "@glass/contracts"
import { DateTime, Effect, Layer } from "effect"
import { SqlClient } from "effect/sql"
import { TestClock } from "effect/testing"
import {
  databaseWithAThread,
  insertThread,
  startUsersTurn,
  subscriptionServices,
} from "../test/subscriptionStore"
import { Subscriptions } from "./Subscriptions"
import { Transcripts } from "./Transcripts"
import { withoutAgentComments } from "./userComments"

const pullRequest = new PullRequestRef({ owner: "glass-demo", repo: "greeter", number: 7 })

const postedAt = (at: string) =>
  UserCommentEvent.make({
    pullRequest,
    id: at,
    body: "Done",
    postedAt: DateTime.makeUnsafe(at),
    reviewThread: null,
  })

it.effect("leaves out a comment GitHub dates to the second its agent's Turn started in", () =>
  Effect.gen(function* () {
    const database = yield* databaseWithAThread

    const kept = yield* Effect.gen(function* () {
      yield* (yield* Subscriptions).follow("thread", {
        subject: PullRequestSubject.make({ pullRequest }),
        kinds: ["UserComment"],
        note: "",
        since: DateTime.makeUnsafe("2026-12-01T09:00:00Z"),
      })
      yield* TestClock.setTime(Date.parse("2026-12-01T10:00:00.250Z"))
      yield* startUsersTurn

      return yield* (yield* withoutAgentComments)(
        [postedAt("2026-12-01T09:59:59Z"), postedAt("2026-12-01T10:00:00Z")],
        () => null,
      )
    }).pipe(
      Effect.provide(subscriptionServices.pipe(Layer.provideMerge(Layer.succeedContext(database)))),
    )

    assert.deepStrictEqual(kept, [postedAt("2026-12-01T09:59:59Z")])
  }),
)

it.effect(
  "leaves out a comment posted while a side chat of the Thread works, which follows nothing itself",
  () =>
    Effect.gen(function* () {
      const database = yield* databaseWithAThread

      const { kept, followed } = yield* Effect.gen(function* () {
        const subscriptions = yield* Subscriptions
        const sql = yield* SqlClient.SqlClient

        const following = {
          subject: PullRequestSubject.make({ pullRequest }),
          kinds: ["UserComment"] as const,
          note: "",
          since: DateTime.makeUnsafe("2026-12-01T09:00:00Z"),
        }

        yield* insertThread("side-chat")
        yield* sql`UPDATE thread SET side_chat_of = 'thread' WHERE id = 'side-chat'`
        yield* subscriptions.follow("thread", following)
        yield* subscriptions.follow("side-chat", following)
        yield* TestClock.setTime(Date.parse("2026-12-01T10:00:00Z"))
        yield* (yield* Transcripts).startOrQueue("side-chat", {
          message: "Reply on the PR",
          images: [],
          context: null,
        })

        return {
          kept: yield* (yield* withoutAgentComments)(
            [postedAt("2026-12-01T10:00:05Z")],
            () => null,
          ),
          followed: yield* subscriptions.list("side-chat"),
        }
      }).pipe(
        Effect.provide(
          subscriptionServices.pipe(Layer.provideMerge(Layer.succeedContext(database))),
        ),
      )

      assert.deepStrictEqual(kept, [])
      assert.deepStrictEqual(followed, [])
    }),
)
