import { type Activity, DraftsBlockReply, PublishedComment, ReplySent } from "@glass/contracts"
import { DateTime, Effect } from "effect"
import { describe, expect, it } from "vite-plus/test"
import { eventually } from "../../test/eventually"
import { ReplyStore } from "./useReplies"
import { next, park, type ParkedCall, storeRegistry } from "../../test/calls"
import { recordedPullRequest } from "../../test/workspace"

const replyStore = (unsent?: Map<string, string>) => {
  const replies: Array<ParkedCall<"ReplyToReviewThread">> = []
  const recorded: Array<Activity> = []

  const store = new ReplyStore(
    storeRegistry({ ReplyToReviewThread: park(replies) }),
    recordedPullRequest,
    (activity) => {
      recorded.push(activity)
    },
    unsent,
  )

  return { store, replies, recorded }
}

const published = new PublishedComment({
  id: "reply",
  author: "octocat",
  avatarUrl: null,
  body: "To greet them.",
  bodyHtml: "<p>To greet them.</p>",
  url: "https://github.com/comments/1",
  createdAt: DateTime.makeUnsafe("2026-10-01T00:00:00Z"),
  reactions: [],
})

describe("ReplyStore", () => {
  it("keeps a failed Reply's text until a retry publishes it, recording only the published one", async () => {
    const { store, replies, recorded } = replyStore()

    store.edit("thread", "To greet them.")
    store.send("thread")
    const failed = await next(replies)

    expect(failed.payload).toEqual({ reviewThreadId: "thread", body: "To greet them." })

    failed.answer(Effect.fail(new DraftsBlockReply()))

    await eventually(() =>
      expect(store.view("thread")).toMatchObject({
        body: "To greet them.",
        feedback: { type: "failed" },
        published: [],
      }),
    )
    expect(recorded).toEqual([])

    store.send("thread")
    const retry = await next(replies)

    expect(retry.payload).toEqual({ reviewThreadId: "thread", body: "To greet them." })
    expect(store.view("thread")).toEqual({
      body: "To greet them.",
      feedback: { type: "sending" },
      published: [],
    })

    retry.answer(Effect.succeed(published))

    await eventually(() =>
      expect(store.view("thread")).toEqual({
        body: "",
        feedback: null,
        published: [published],
      }),
    )
    expect(recorded).toEqual([
      ReplySent.make({
        pullRequest: recordedPullRequest,
        reviewThreadId: "thread",
        body: "To greet them.",
      }),
    ])
  })

  it("drains once Replies in flight land, leaving the text still unsent for the next load", async () => {
    const { store, replies } = replyStore(new Map([["unsent", "Draft reply"]]))

    store.edit("sending", "To greet them.")
    store.send("sending")
    const reply = await next(replies)
    store.lock()
    const draining = store.drain()
    let drained = false

    void draining.then(() => {
      drained = true
    })

    store.edit("unsent", "Changed")
    store.send("unsent")
    store.edit("sending", "Changed while sending")
    store.send("sending")

    await Promise.resolve()

    expect(drained).toBe(false)
    expect(store.locked()).toBe(true)
    expect(store.view("unsent")).toEqual({ body: "Draft reply", feedback: null, published: [] })
    expect(store.view("sending")).toEqual({
      body: "To greet them.",
      feedback: { type: "sending" },
      published: [],
    })
    expect(replies).toHaveLength(0)

    reply.answer(Effect.succeed(published))

    await draining
    expect(store.unsent()).toEqual(new Map([["unsent", "Draft reply"]]))
    expect(store.view("sending")).toEqual({ body: "", feedback: null, published: [published] })

    store.edit("unsent", "Changed after publishing")
    store.send("unsent")
    store.edit("sending", "Another Reply")
    store.send("sending")

    expect(store.locked()).toBe(true)
    expect(store.view("unsent")).toEqual({ body: "Draft reply", feedback: null, published: [] })
    expect(store.view("sending")).toEqual({ body: "", feedback: null, published: [published] })
    expect(replies).toHaveLength(0)
  })
})
