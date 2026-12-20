// @vitest-environment happy-dom
import {
  type InboxItems,
  InboxRecruit,
  type Swarm,
  type SwarmMember,
  type SwarmMessage,
  Thread,
  ThreadError,
  threadChanges,
} from "@glass/contracts"
import { screen, waitFor, within } from "@testing-library/react"
import { createAgent } from "@ui-sdk/react/agent"
import { Effect, Stream, SubscriptionRef } from "effect"
import { expect, it } from "vite-plus/test"
import { linkedCheckout } from "../../test/checkouts"
import { combined, hold, type HeldCall, next, type Handlers } from "../../test/testBackend"
import { thread, threadFields } from "../../test/thread"
import { mount, usableHarnesses } from "../../test/threadApp"

const first: SwarmMember = {
  threadId: thread.id,
  name: "pi 1",
  since: thread.createdAt,
  harness: "pi",
  model: null,
  effort: null,
  invitedBy: null,
  purpose: null,
  state: "joined",
  problem: null,
  doing: "Tracing the reconnect",
}

const second: SwarmMember = { ...first, threadId: "second", name: "pi 2", doing: null }

const swarm: Swarm = {
  id: crypto.randomUUID(),
  objective: "Fix lost Turns on reconnect",
  repository: thread.repository,
  baseBranch: "main",
  permissionMode: "default",
  recruitment: "ask",
  createdAt: thread.createdAt,
  on: true,
  prepared: true,
  plan: { summary: "Check the cursor first", assignments: {} },
  planVersion: 1,
  members: [first, second],
}

const post: SwarmMessage = {
  id: "report",
  author: first.threadId,
  recipient: null,
  audience: "public",
  text: "I reproduced the bug.",
  sentAt: thread.createdAt,
  planVersion: 1,
  deliveries: [],
}

const open = (initial: Swarm, handlers: Partial<Handlers> = {}) => {
  const list = Effect.runSync(SubscriptionRef.make([initial]))
  const member = new Thread({ ...threadFields, swarmId: initial.id, name: first.name })

  const app = mount(
    {
      handlers: {
        WatchThreads: () => threadChanges(Stream.make([member]).pipe(Stream.concat(Stream.never))),
        WatchSwarms: () => SubscriptionRef.changes(list),
        WatchSwarmMessages: () =>
          Stream.make([
            post,
            { ...post, id: "peer", text: "I have the tests", audience: "peers" as const },
          ]).pipe(Stream.concat(Stream.never)),
        ...handlers,
      },
    },
    `/threads/swarm/${initial.id}`,
  )

  return { ...app, update: (value: Swarm) => Effect.runPromise(SubscriptionRef.set(list, [value])) }
}

const button = (name: string | RegExp) => screen.findByRole("button", { name })

it("keeps a conflicting draft and hands off both owner rows at the reviewed version", async () => {
  const edits: Array<HeldCall<"ReviseSwarmPlan">> = []
  const assignment = { work: "Trace", progress: "planned", blocker: null } as const

  const current = {
    ...swarm,
    plan: { ...swarm.plan, assignments: { [first.threadId]: assignment } },
  }

  const { user, update } = open(current, { ReviseSwarmPlan: hold(edits) })
  await user.click(await button(/Shared plan/))
  await user.click(await button("Edit assignment for pi 1"))
  await user.type(screen.getByRole("textbox", { name: "Assignment" }), " recovery")
  await createAgent().act({ steps: [{ ref: "Owner", action: "setValue", args: [second.name] }] })
  await update({ ...current, planVersion: 2 })
  await user.click(await button("Keep draft for version 2"))
  await user.click(await button("Save"))
  const call = await next(edits)
  expect(call.payload).toEqual({
    id: swarm.id,
    planVersion: 2,
    changes: [
      { threadId: first.threadId, assignment: null },
      { threadId: second.threadId, assignment: { ...assignment, work: "Trace recovery" } },
    ],
  })
  call.answer(Effect.succeed({ planVersion: 3 }))
})

it("never clears work that arrived on the original owner while choosing another peer", async () => {
  const edits: Array<HeldCall<"ReviseSwarmPlan">> = []
  const { user, update } = open(swarm, { ReviseSwarmPlan: hold(edits) })

  const chooseSecond = async () => {
    await user.click(await button("Edit assignment for pi 1"))
    await createAgent().act({ steps: [{ ref: "Owner", action: "setValue", args: [second.name] }] })
  }

  await user.click(await button(/Shared plan/))
  await chooseSecond()
  await user.type(screen.getByRole("textbox", { name: "Assignment" }), "Review")
  const assignment = { work: "Trace", progress: "planned", blocker: null } as const

  const assignFirst = (planVersion: number, work: string) =>
    update({
      ...swarm,
      planVersion,
      plan: { ...swarm.plan, assignments: { [first.threadId]: { ...assignment, work } } },
    })

  await assignFirst(2, "Trace")
  await user.click(await button("Keep draft for version 2"))
  await user.click(await button("Save"))
  const call = await next(edits)
  expect(call.payload.changes).toEqual([
    { threadId: second.threadId, assignment: { ...assignment, work: "Review" } },
  ])
  call.answer(Effect.succeed({ planVersion: 3 }))
  await chooseSecond()
  await assignFirst(4, "Verify")
  await screen.findByText(/This assignment changed/)
  expect(await button("Save")).toHaveProperty("disabled", true)
  expect(await button("Clear assignment")).toHaveProperty("disabled", true)
})

it("launches fresh peers of the same kind and retries the same request without reserving a second swarm", async () => {
  const requests: Array<HeldCall<"StartSwarm">> = []
  const list = Effect.runSync(SubscriptionRef.make<ReadonlyArray<Swarm>>([]))

  const { user } = mount(
    combined(linkedCheckout(thread.repository), {
      handlers: {
        WatchHarnesses: () => usableHarnesses(undefined, ["pi"]),
        WatchSwarms: () => SubscriptionRef.changes(list),
        WatchSwarmMessages: () => Stream.make([]),
        StartSwarm: hold(requests),
      },
    }),
    "/threads/new",
  )

  await user.type(await screen.findByRole("textbox", { name: "Message" }), swarm.objective)
  await user.click(await button("Swarm"))
  await user.click(await button("Add agent"))
  await user.click(await button("Remove agent 2"))
  await user.click(await screen.findByRole("combobox", { name: "Base branch" }))
  await user.click(await screen.findByRole("option", { name: "develop" }))

  const start = await button("Start swarm")
  await waitFor(() => expect(start).toHaveProperty("disabled", false))
  await user.click(start)
  const call = await next(requests)
  await screen.findByText(/Starting the swarm/)
  expect(start.isConnected).toBe(true)
  expect(start).toHaveProperty("disabled", true)
  expect(screen.getByText(swarm.objective).textContent).toBe(swarm.objective)

  const peer = { harness: "pi", model: null, effort: null }

  expect(call.payload).toEqual({
    id: expect.any(String),
    repository: thread.repository,
    baseBranch: "develop",
    objective: swarm.objective,
    permissionMode: "default",
    recruitment: "ask",
    peers: [peer, peer],
  })
  call.answer(Effect.fail(new ThreadError({ message: "Connection lost" })))
  await screen.findByText("Connection lost")
  await user.click(screen.getByRole("link", { name: "Dashboard" }))
  await user.click(await screen.findByRole("link", { name: "Threads" }))
  await user.click(await button("Swarm"))
  const retryStart = await button("Start swarm")
  await waitFor(() => expect(retryStart).toHaveProperty("disabled", false))
  await user.click(retryStart)
  const retry = await next(requests)
  expect(retry.payload).toEqual(call.payload)
  const created = { ...swarm, id: retry.payload.id, baseBranch: "develop" }
  retry.answer(SubscriptionRef.set(list, [created]).pipe(Effect.as(created)))
  await screen.findByRole("region", { name: "Shared conversation" })
  await user.click(screen.getByRole("link", { name: "Dashboard" }))
  await user.click(await screen.findByRole("link", { name: `Continue ${swarm.objective}` }))
  await screen.findByRole("region", { name: "Shared conversation" })
  await user.click(screen.getByRole("link", { name: "New Thread" }))
  const composer = await screen.findByRole("textbox", { name: "Message" })
  await waitFor(() => expect(composer.textContent).not.toContain(swarm.objective))
})

it("keeps member transcripts and peer chatter out of the group and never broadens a targeted draft when the recipient leaves", async () => {
  const sends: Array<HeldCall<"SendSwarmMessage">> = []
  const { user, update } = open(swarm, { SendSwarmMessage: hold(sends) })
  const shared = within(await screen.findByRole("region", { name: "Shared conversation" }))
  await shared.findByText(post.text)
  expect(shared.queryByText("I have the tests")).toBeNull()
  const sidebar = within(screen.getByRole("navigation", { name: "Threads list" }))
  expect(sidebar.getAllByRole("link")).toHaveLength(1)
  await user.click(await button("Peer conversation"))
  await within(await screen.findByRole("region", { name: "Peer messages" })).findByText(
    "I have the tests",
  )
  const peerBox = screen.getByRole("textbox", { name: "Message peers" })
  await user.type(peerBox, "Run tests")
  await user.click(await button("Close the Peer conversation"))
  await user.click(await button(/Shared plan/))
  await shared.findByText(swarm.plan.summary)

  const agent = createAgent()
  expect(agent.snapshot().find((entry) => entry.label === "Send to")).toMatchObject({
    value: "all",
    items: [{ label: "Everyone" }, { label: first.name }, { label: second.name }],
  })

  const selection = await agent.act({
    steps: [{ ref: "Send to", action: "setValue", args: [second.name] }],
  })

  expect(selection.error).toBeUndefined()
  const box = screen.getByRole("textbox", { name: "Message the swarm" })
  await user.type(box, "Check the cursor")
  await user.click(await button("Peer conversation"))
  const peers = within(screen.getByRole("complementary", { name: "Peer conversation" }))
  await user.click(peers.getByRole("button", { name: "Send" }))
  const peerSend = await next(sends)
  expect(peerSend.payload).toMatchObject({ audience: "peers", recipient: null, text: "Run tests" })
  peerSend.answer(Effect.succeed(post))
  await user.click(await button("Close the Peer conversation"))
  await update({ ...swarm, members: [first, { ...second, state: "left" }] })
  await screen.findByText(/That peer left/)
  expect(await button("Send")).toHaveProperty("disabled", true)
  await user.click(screen.getByRole("combobox", { name: "Send to" }))
  await user.click(await screen.findByRole("option", { name: first.name }))
  await user.click(await button("Send"))
  const sent = await next(sends)
  expect(sent.payload).toMatchObject({
    id: swarm.id,
    recipient: first.threadId,
    audience: "public",
    text: "Check the cursor",
  })
  sent.answer(Effect.fail(new ThreadError({ message: "Response lost" })))
  await screen.findByText("Response lost")
  await user.click(screen.getByRole("link", { name: /Inspect pi 1/ }))
  await screen.findByText("Private transcript")
  expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull()
  await user.click(screen.getByRole("link", { name: "Dashboard" }))
  await user.click(await screen.findByRole("link", { name: `Continue ${swarm.objective}` }))
  await screen.findByRole("region", { name: "Shared conversation" })
  await user.click(await button("Send"))
  const retry = await next(sends)
  expect(retry.payload).toEqual(sent.payload)
  retry.answer(Effect.fail(new ThreadError({ message: "Response lost again" })))
  await screen.findByText("Response lost again")
  await user.click(screen.getByRole("combobox", { name: "Send to" }))
  await user.click(await screen.findByRole("option", { name: "Everyone" }))
  await user.click(await button("Send"))
  const broadcast = await next(sends)
  expect(broadcast.payload.recipient).toBeNull()
  expect(broadcast.payload.messageId).not.toBe(sent.payload.messageId)
  await user.click(screen.getByRole("link", { name: /Inspect pi 1/ }))
  await user.click(await screen.findByRole("link", { name: "Back to swarm" }))
  const editor = await screen.findByRole("textbox", { name: "Message the swarm" })
  await user.type(editor, " twice")
  broadcast.answer(Effect.succeed({ ...post, author: null, text: sent.payload.text }))
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", false),
  )
  expect(editor.textContent).toContain("Check the cursor twice")
})

it("finishes starting the agent after the approved request leaves the Inbox", async () => {
  const member: SwarmMember = {
    ...second,
    state: "proposed",
    invitedBy: first.threadId,
    purpose: "Check the cursor",
  }

  const item = InboxRecruit.make({
    swarmId: swarm.id,
    objective: swarm.objective,
    inviter: first.name,
    since: member.since,
    member,
  })

  const items = Effect.runSync(SubscriptionRef.make<InboxItems>([item]))
  const reviews: Array<HeldCall<"ReviewSwarmRecruit">> = []

  const { user } = mount(
    {
      handlers: {
        WatchInbox: () => SubscriptionRef.changes(items),
        ReviewSwarmRecruit: hold(reviews),
      },
    },
    "/inbox",
  )

  await user.click(await button("Approve & start"))
  const review = await next(reviews)
  expect(review.payload).toEqual({ id: swarm.id, threadId: member.threadId, approve: true })

  await Effect.runPromise(SubscriptionRef.set(items, []))
  await waitFor(() => expect(screen.queryByRole("button", { name: "Approve & start" })).toBeNull())
  await user.click(screen.getByRole("link", { name: "Dashboard" }))
  await screen.findByRole("main", { name: "Dashboard" })
  let admitted = false
  review.answer(
    Effect.sync(() => {
      admitted = true

      return swarm
    }),
  )
  await waitFor(() => expect(admitted).toBe(true))
})

it("distinguishes approval, failed admission and retry from a joined peer", async () => {
  const invitation: SwarmMember = {
    ...second,
    invitedBy: first.threadId,
    state: "proposed",
    purpose: "Exercise the offline path",
    model: "glass-test/thinker",
  }

  const pending: Swarm = { ...swarm, members: [first, invitation] }
  const approvals: Array<HeldCall<"ReviewSwarmRecruit">> = []
  const retries: Array<HeldCall<"RetrySwarm">> = []

  const { user, update } = open(pending, {
    ReviewSwarmRecruit: hold(approvals),
    RetrySwarm: hold(retries),
  })

  await screen.findByText(/pi 1 wants to start a new pi agent/)
  await screen.findByText("Exercise the offline path")
  await screen.findByText("Thinker · Default effort")
  await user.click(await button("Approve & start"))
  const review = await next(approvals)
  expect(review.payload).toEqual({ id: swarm.id, threadId: invitation.threadId, approve: true })

  const failed: Swarm = {
    ...swarm,
    members: [first, { ...invitation, state: "failed", problem: "Harness unavailable" }],
  }

  review.answer(Effect.succeed(failed))
  await update(failed)
  await screen.findByText("Harness unavailable")
  await user.click(await button("Retry launch"))
  const retry = await next(retries)
  expect(retry.payload).toEqual({ id: swarm.id })
  retry.answer(Effect.succeed(swarm))
  await update(swarm)
  await screen.findByRole("button", { name: "2 joined" })
  expect(screen.queryByRole("button", { name: "Retry launch" })).toBeNull()
})
