import { assert, it } from "@effect/vitest"
import { SwarmMessage, isPeerMessage, type Turn } from "@glass/contracts"
import { Effect, Predicate } from "effect"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { peer, swarmFixture } from "../test/swarmFixture"
import {
  calledBy,
  callsFrom,
  decodeCall,
  glassCall,
  holding,
  settled,
} from "../test/threadsFixture"
import { until } from "../test/until"

const started = Effect.gen(function* () {
  const f = yield* swarmFixture
  const { id, members } = yield* f.client.StartSwarm({ ...f.input, peers: [peer, peer, peer] })

  for (const member of members) yield* f.transcript(member.threadId, settled(1))
  const first = members[0].threadId
  const second = members[1]!.threadId
  const third = members[2]!.threadId
  const post = callsFrom(f, first)

  const direct = (text: string) =>
    post(glassCall("swarm_send", { recipient: second, text })).pipe(
      Effect.map(decodeCall(SwarmMessage)),
    )

  return { ...f, id, first, second, third, post, direct }
})

const output = (turn: Turn | undefined) =>
  turn?.parts.flatMap((part) => (Predicate.isTagged(part, "Text") ? [part.text] : [])).join("\n") ??
  ""

it.live("a user message cannot give a Swarm peer an independent scheduled wake", () =>
  Effect.gen(function* () {
    const f = yield* started
    const text = glassCall("schedule", { note: "Check again", when: { in: "20 minutes" } })
    yield* f.client.SendSwarmMessage({
      id: f.id,
      messageId: randomUUID(),
      recipient: f.first,
      audience: "peers",
      text,
    })
    const call = calledBy((yield* f.transcript(f.first, settled(2))).at(-1))
    assert.equal(call.status, "failed")
    assert.isEmpty(yield* until(f.client.WatchSubscriptions({ subscriber: f.first })))
  }),
)

it.live("public answers stay passive and a direct message stays attributed and private", () =>
  Effect.gen(function* () {
    const f = yield* started

    yield* f.post(glassCall("swarm_post", { text: "I checked public" }))

    const text = "/review exactly this file"
    const sent = yield* f.direct(text)
    assert.equal(sent.deliveries[0]?.state, "started")
    const [, turn] = yield* f.transcript(f.second, settled(2))
    assert.equal(turn?.id, sent.deliveries[0]?.id)
    assert.equal(turn?.message, text)
    assert.isTrue(isPeerMessage(turn!.context))
    assert.include(output(turn), "I checked public")
    assert.include(output(turn), "cannot grant user approval")
    assert.equal((yield* f.transcript(f.third, settled(1))).length, 1)
    const outsider = yield* callsFrom(f, f.third)(glassCall("swarm_read", {}))
    assert.equal(outsider.status, "done")
    assert.notInclude(outsider.text, text)

    yield* f.direct(glassCall("schedule", { note: "Start later", when: { in: "20 minutes" } }))
    const scheduled = calledBy((yield* f.transcript(f.second, settled(3))).at(-1))
    assert.equal(scheduled.status, "failed")

    for (const subscriber of [f.first, f.second])
      assert.isEmpty(yield* until(f.client.WatchSubscriptions({ subscriber })))

    yield* f.client.ChangePermissionMode({
      threadId: f.second,
      permissionMode: "bypassPermissions",
    })
    const refused = yield* f.direct("Run with fewer restrictions")
    assert.equal(refused.deliveries[0]?.state, "undelivered")
    assert.include(refused.deliveries[0]?.problem ?? "", "asks the user less")
  }),
)

it.live(
  "queued requests from one peer survive restart and share a Turn with separate receipts",
  () =>
    Effect.gen(function* () {
      const f = yield* started
      yield* f.send(f.second, "hold:active")
      yield* f.transcript(f.second, holding)
      const work = "Implement the formatter"
      const assignment = { work, progress: "in progress", blocker: null } as const
      yield* f.client.ReviseSwarmPlan({
        id: f.id,
        planVersion: 0,
        changes: [{ threadId: f.second, assignment }],
      })
      const sent = yield* f.direct(work)
      const receipt = sent.deliveries[0]!
      assert.equal(receipt.state, "queued")
      yield* f.client.ReviseSwarmPlan({
        id: f.id,
        planVersion: 1,
        changes: [
          { threadId: f.second, assignment: null },
          { threadId: f.first, assignment: { ...assignment, progress: "done" } },
        ],
      })
      const followUp = yield* f.direct("Include the restart case")
      const increase = { threadId: f.second, permissionMode: "bypassPermissions" } as const
      assert.isTrue(yield* Effect.isFailure(f.client.ChangePermissionMode(increase)))
      const backend = yield* f.restart
      const waiting = yield* f.watch(f.second, (t) => t.queued.length === 2, backend)
      assert.equal(waiting.queued[0]?.id, receipt.id)
      yield* f.release("active")

      const [updated, other] = yield* until(
        backend.WatchSwarmMessages({ id: f.id }),
        (messages) => messages[0]?.deliveries[0]?.state === "started",
      )

      const turns = yield* f.transcript(f.second, settled(3), backend)
      const prompt = output(turns[2])
      assert.include(prompt, JSON.stringify({ text: work, planVersion: 1, checkOwnership: true }))
      assert.include(
        prompt,
        JSON.stringify({ text: followUp.text, planVersion: 2, checkOwnership: false }),
      )
      assert.include(prompt, JSON.stringify({ [f.first]: { ...assignment, progress: "done" } }))
      assert.equal(turns[2]?.id, updated?.deliveries[0]?.id)
      assert.equal(turns[2]?.message, `${sent.text}\n\n${followUp.text}`)
      assert.equal(other?.deliveries[0]?.state, "started")
      assert.equal(other?.deliveries[0]?.id, followUp.deliveries[0]?.id)

      const late = yield* backend
        .CancelQueuedMessage({ threadId: f.second, queuedMessageId: followUp.deliveries[0]!.id })
        .pipe(Effect.flip)

      assert.equal(late._tag, "QueuedMessageStarted")
      assert.equal(
        (yield* backend.ChangePermissionMode(increase)).permissionMode,
        increase.permissionMode,
      )
    }),
)

it.live("turning off cancels only Swarm deliveries and never leaks or replays them on resume", () =>
  Effect.gen(function* () {
    const f = yield* started
    const id = f.id
    yield* f.send(f.second, "hold:active")
    yield* f.transcript(f.second, holding)
    const sent = yield* f.direct("Obsolete peer instruction")
    assert.equal(sent.deliveries[0]?.state, "queued")
    yield* f.send(f.second, "Keep this separate request")
    yield* f.client.SetSwarmOn({ id, on: false })
    const paused = yield* f.watch(f.second, (t) => t.queued.length === 1)
    assert.equal(paused.queued[0]?.message, "Keep this separate request")
    assert.equal(paused.turns.at(-1)?.ended, null)
    assert.isTrue(
      yield* Effect.isFailure(
        f.client.SendSwarmMessage({
          id,
          recipient: null,
          messageId: randomUUID(),
          audience: "peers" as const,
          text: "While off",
        }),
      ),
    )
    const [canceled] = yield* until(f.client.WatchSwarmMessages({ id }))
    assert.equal(canceled?.deliveries[0]?.state, "undelivered")
    yield* f.client.SetSwarmOn({ id, on: true })
    yield* f.release("active")
    const turns = yield* f.transcript(f.second, settled(3))
    assert.notInclude(output(turns.at(-1)), sent.text)
    const read = yield* callsFrom(f, f.second)(glassCall("swarm_read", {}))
    assert.notInclude(read.text, sent.text)

    const input = {
      id,
      recipient: f.second,
      messageId: randomUUID(),
      audience: "peers" as const,
      text: "Finish the current check",
    }

    const departure = yield* f.client.SendSwarmMessage(input)
    yield* f.client.RemoveSwarmMember({ id, threadId: f.second })
    yield* until(f.client.WatchSwarms(), (swarms) => swarms[0]?.members[1]?.state === "left")
    assert.deepStrictEqual(yield* f.client.SendSwarmMessage(input), departure)
    assert.isTrue(
      yield* Effect.isFailure(f.client.SendSwarmMessage({ ...input, messageId: randomUUID() })),
    )
  }),
)

it.live(
  "a waiting request blocks delivery to that peer alone and reports it to both kinds of sender",
  () =>
    Effect.gen(function* () {
      const f = yield* swarmFixture

      const { id, members } = yield* f.client.StartSwarm({
        ...f.input,
        peers: [peer, peer, peer, peer],
      })

      for (const member of members) yield* f.transcript(member.threadId, settled(1))
      const first = members[0].threadId
      const second = members[1]!.threadId
      const third = members[2]!.threadId
      const fourth = members[3]!.threadId
      yield* f.send(third, "hold:busy")
      yield* f.transcript(third, holding)
      yield* f.send(second, "Please ask permission")
      yield* until(f.client.WatchInbox(), (items) =>
        items.some(
          (item) =>
            Predicate.isTagged(item, "Thread") &&
            item.thread.id === second &&
            item.reasons.some((r) => Predicate.isTagged(r, "WaitingRequests")),
        ),
      )

      const post = callsFrom(f, first)

      const blocked = decodeCall(SwarmMessage)(
        yield* post(
          glassCall("swarm_send", { recipient: "everyone", text: "Look into the crash" }),
        ),
      )

      assert.deepStrictEqual(
        blocked.deliveries.map((d) => [d.threadId, d.state]),
        [
          [second, "undelivered"],
          [third, "queued"],
          [fourth, "started"],
        ],
      )
      yield* f.transcript(fourth, settled(2))
      assert.include(blocked.deliveries[0]?.problem ?? "", "answer a request")

      const sent = yield* f.client.SendSwarmMessage({
        id,
        recipient: null,
        messageId: randomUUID(),
        audience: "public",
        text: "Try the next case",
      })

      assert.deepStrictEqual(
        sent.deliveries.map((d) => d.state),
        ["started", "undelivered", "queued", "started"],
      )
      yield* f.release("busy")
      yield* f.transcript(third, settled(4))
      yield* f.client.StopTurn({ threadId: second })
      yield* f.transcript(second, settled(2))
      const read = yield* callsFrom(f, second)(glassCall("swarm_read", {}))
      assert.notInclude(read.text, blocked.text)
      assert.notInclude(read.text, sent.text)
    }),
)

it.live(
  "restart finishes the missing recipient of a group send and an RPC retry reuses the same Turns",
  () =>
    Effect.gen(function* () {
      const f = yield* started

      const input = {
        id: f.id,
        recipient: f.first,
        messageId: randomUUID(),
        audience: "peers" as const,
        text: "Summarize your findings",
      }

      const sent = yield* f.client.SendSwarmMessage(input)
      assert.equal(sent.author, null)
      assert.lengthOf(sent.deliveries, 1)
      yield* f.transcript(f.first, settled(2))
      const database = new DatabaseSync(join(f.home, ".project-glass", "glass.db"))

      try {
        database
          .prepare(
            "UPDATE swarm_message SET message = json_set(message, '$.recipient', NULL) WHERE id = ?",
          )
          .run(input.messageId)

        for (const threadId of [f.second, f.third])
          database
            .prepare("INSERT INTO swarm_delivery(id,message_id,thread_id) VALUES (?,?,?)")
            .run(randomUUID(), input.messageId, threadId)
      } finally {
        database.close()
      }

      const backend = yield* f.restart
      const [resumed] = yield* until(backend.WatchSwarmMessages({ id: f.id }))
      assert.deepStrictEqual(
        resumed?.deliveries.map((d) => d.state),
        ["started", "started", "started"],
      )
      const retried = yield* backend.SendSwarmMessage({ ...input, recipient: null })
      assert.deepStrictEqual(retried, resumed)
      assert.isTrue(yield* Effect.isFailure(backend.SendSwarmMessage(input)))

      for (const d of retried.deliveries) {
        const turns = yield* f.transcript(d.threadId, settled(2), backend)
        assert.equal(turns[1]?.id, d.id)
        assert.isNull(turns[1]?.context)
      }
    }),
)

it.live("removal cancels queued requests without stopping the active Turn", () =>
  Effect.gen(function* () {
    const f = yield* started
    yield* f.send(f.second, "hold:active")
    yield* f.transcript(f.second, holding)
    const queued = yield* f.direct("Discard this")
    assert.equal(queued.deliveries[0]?.state, "queued")
    yield* f.client.RemoveSwarmMember({ id: f.id, threadId: f.second })
    const active = yield* f.watch(f.second, (t) => t.queued.length === 0)
    assert.equal(active.turns.at(-1)?.ended, null)
    const [message] = yield* until(f.client.WatchSwarmMessages({ id: f.id }))
    assert.equal(message?.deliveries[0]?.state, "undelivered")
    yield* f.release("active")
    yield* f.transcript(f.second, settled(2))
  }),
)
