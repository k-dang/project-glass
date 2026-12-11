import { type Activity, DraftsBlockReply, ReplySent } from "@glass/contracts"
import { Effect } from "effect"
import { describe, expect, it } from "vite-plus/test"
import { eventually } from "../../test/eventually"
import { ReplyStore } from "./useReplies"
import {
  callBackend,
  FakeGitHub,
  fakePullRequest,
  type HeldCall,
  hold,
  next,
  testRegistry,
} from "../../test/testBackend"
import { recordedPullRequest } from "../../test/workspace"
import { base } from "../../test/pullRequests"

const replyStore = async (
  unsent?: (reviewThreadIds: ReadonlyArray<string>) => Map<string, string>,
) => {
  const replies: Array<HeldCall<"ReplyToReviewThread">> = []

  const recorded: Array<Activity> = []

  const registry = testRegistry({
    seed: Effect.map(FakeGitHub, (github) => {
      const pullRequest = github.seedPullRequest({
        number: recordedPullRequest.ref.number,
        base: base("b0"),
        head: base("h1"),
      })

      for (const line of [2, 3])
        pullRequest.addReviewThread({
          path: "greet.ts",
          line,
          comments: [{ author: "hubot", bodyHtml: "<p>Why?</p>" }],
        })
    }),
    handlers: { ReplyToReviewThread: hold(replies) },
  })

  const reviewThreadIds = await callBackend(registry, () =>
    Effect.map(fakePullRequest(), ({ reviewThreads }) => reviewThreads.map(({ id }) => id)),
  )

  const store = new ReplyStore(
    registry,
    recordedPullRequest,
    (activity) => {
      recorded.push(activity)
    },
    unsent?.(reviewThreadIds),
  )

  return { store, replies, recorded, reviewThreadIds }
}

const published = expect.objectContaining({
  author: "octocat",
  bodyHtml: "<p>To greet them.</p>",
})

describe("ReplyStore", () => {
  it("keeps a failed Reply's text until a retry publishes it, recording only the published one", async () => {
    const {
      store,
      replies,
      recorded,
      reviewThreadIds: [reviewThread],
    } = await replyStore()

    store.edit(reviewThread!, "To greet them.")
    store.send(reviewThread!)
    const failed = await next(replies)

    expect(failed.payload).toEqual({ reviewThreadId: reviewThread, body: "To greet them." })

    failed.answer(Effect.fail(new DraftsBlockReply()))

    await eventually(() =>
      expect(store.view(reviewThread!)).toMatchObject({
        body: "To greet them.",
        feedback: { type: "failed" },
        published: [],
      }),
    )
    expect(recorded).toEqual([])

    store.send(reviewThread!)
    const retry = await next(replies)

    expect(retry.payload).toEqual({ reviewThreadId: reviewThread, body: "To greet them." })
    expect(store.view(reviewThread!)).toEqual({
      body: "To greet them.",
      feedback: { type: "sending" },
      published: [],
    })

    retry.proceed()

    await eventually(() =>
      expect(store.view(reviewThread!)).toEqual({
        body: "",
        feedback: null,
        published: [published],
      }),
    )
    expect(recorded).toEqual([
      ReplySent.make({
        pullRequest: recordedPullRequest,
        reviewThreadId: reviewThread!,
        body: "To greet them.",
      }),
    ])
  })

  it("locks once Replies in flight land, leaving the text still unsent for the next load", async () => {
    const {
      store,
      replies,
      reviewThreadIds: [unsent, sending],
    } = await replyStore(([first]) => new Map([[first!, "Draft reply"]]))

    store.edit(sending!, "To greet them.")
    store.send(sending!)
    const reply = await next(replies)
    const locked = store.lock()
    let lockResolved = false

    void locked.then(() => {
      lockResolved = true
    })

    store.edit(unsent!, "Changed")
    store.send(unsent!)
    store.edit(sending!, "Changed while sending")
    store.send(sending!)

    await Promise.resolve()

    expect(lockResolved).toBe(false)
    expect(store.locked()).toBe(true)
    expect(store.view(unsent!)).toEqual({ body: "Draft reply", feedback: null, published: [] })
    expect(store.view(sending!)).toEqual({
      body: "To greet them.",
      feedback: { type: "sending" },
      published: [],
    })
    expect(replies).toHaveLength(0)

    reply.proceed()

    await locked
    expect(store.unsent()).toEqual(new Map([[unsent!, "Draft reply"]]))
    expect(store.view(sending!)).toEqual({ body: "", feedback: null, published: [published] })

    store.edit(unsent!, "Changed after publishing")
    store.send(unsent!)
    store.edit(sending!, "Another Reply")
    store.send(sending!)

    expect(store.locked()).toBe(true)
    expect(store.view(unsent!)).toEqual({ body: "Draft reply", feedback: null, published: [] })
    expect(store.view(sending!)).toEqual({ body: "", feedback: null, published: [published] })
    expect(replies).toHaveLength(0)
  })
})
