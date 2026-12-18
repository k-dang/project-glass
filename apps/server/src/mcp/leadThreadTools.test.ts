import { assert, describe, it } from "@effect/vitest"
import { AgentMessage, type Turn } from "@glass/contracts"
import { Effect, Predicate, Schema } from "effect"
import {
  calledBy,
  callsIn,
  callsSettled,
  createdBy,
  type Fixture,
  forIssue,
  glassCall,
  holding,
  leadWithAThread,
  settled,
} from "../../test/threadsFixture"

const steering = (threadId: string, message: string) =>
  glassCall("send_thread_message", { threadId, message, steer: true })

const messaging = (threadId: string, message: string) =>
  glassCall("send_thread_message", { threadId, message })

const stopping = (threadId: string) => glassCall("stop_thread", { threadId })

const done = (result: Schema.Json) => ({ status: "done" as const, text: JSON.stringify(result) })

const refused = (text: string) => ({ status: "failed" as const, text })

const hold = Effect.fnUntraced(function* (f: Fixture, threadId: string, gate: string) {
  yield* f.send(threadId, `hold:${gate}`)
  yield* f.transcript(
    threadId,
    (turns) => turns.at(-1)?.message === `hold:${gate}` && holding(turns.slice(-1)),
  )
})

const summaryOf = ({ message, ended }: Turn) => [message, ended?.ending._tag]

describe("A Lead redirecting the Threads it started", () => {
  it.live("steers the running Turn, labelled as the Lead's", () =>
    Effect.gen(function* () {
      const { f, lead, fromLead, thread } = yield* leadWithAThread()
      yield* hold(f, thread.id, "work")

      const steered = yield* fromLead(steering(thread.id, "Greet in Spanish"))
      yield* f.release("work")
      const [, turn] = yield* f.transcript(thread.id, settled(2))

      assert.deepStrictEqual(steered, done({ delivery: "steered" }))
      assert.deepStrictEqual(
        turn?.parts.flatMap((part) =>
          Predicate.isTagged(part, "Steer") ? [[part.message, part.context]] : [],
        ),
        [["Greet in Spanish", AgentMessage.make({ sender: "Greeter", threadId: lead.id })]],
      )
    }),
  )

  it.live("starts a Turn with a Steer when the Thread is idle", () =>
    Effect.gen(function* () {
      const { f, fromLead, thread } = yield* leadWithAThread()

      const started = yield* fromLead(steering(thread.id, "Greet in Spanish"))
      const turns = yield* f.transcript(thread.id, settled(2))

      assert.deepStrictEqual(started, done({ delivery: "started" }))
      assert.deepStrictEqual(summaryOf(turns[1]!), ["Greet in Spanish", "Done"])
    }),
  )

  it.live(
    "stops the running Turn and cancels its own messages, keeps the user's, and can send new work",
    () =>
      Effect.gen(function* () {
        const { f, fromLead, thread } = yield* leadWithAThread()
        yield* hold(f, thread.id, "work")
        yield* fromLead(messaging(thread.id, "Then greet in Spanish"))
        yield* fromLead(steering(thread.id, "Greet louder"))
        yield* f.send(thread.id, "From the user")

        const stopped = yield* fromLead(stopping(thread.id))
        const after = yield* f.watch(thread.id, ({ turns }) => settled(2)(turns))
        const sent = yield* fromLead(messaging(thread.id, "Greet in German"))
        const turns = yield* f.transcript(thread.id, settled(4))

        assert.deepStrictEqual(stopped, done({ stopped: true, canceled: 2, stillQueued: 1 }))
        assert.deepStrictEqual(
          after.queued.map(({ message }) => message),
          ["From the user"],
        )
        assert.deepStrictEqual(sent, done({ delivery: "started" }))
        assert.deepStrictEqual(turns.slice(1).map(summaryOf), [
          ["hold:work", "Stopped"],
          ["Greet in German", "Done"],
          ["From the user", "Done"],
        ])
      }),
  )

  it.live("is told that an idle Thread had nothing to stop", () =>
    Effect.gen(function* () {
      const { f, fromLead, thread } = yield* leadWithAThread()

      const stopped = yield* fromLead(stopping(thread.id))

      assert.deepStrictEqual(stopped, done({ stopped: false, canceled: 0, stillQueued: 0 }))
      assert.lengthOf(yield* f.transcript(thread.id, settled(1)), 1)
    }),
  )

  it.live("is refused a Thread it didn't start, as is a caller that isn't a Lead", () =>
    Effect.gen(function* () {
      const { f, fromLead, thread } = yield* leadWithAThread()
      const other = yield* f.start("hold:other")
      yield* f.transcript(other.id, holding)

      const notStarted = [
        yield* fromLead(steering(other.id, "Change course")),
        yield* fromLead(stopping(other.id)),
      ]

      const ordinary = yield* f.start(steering(thread.id, "Change course"))
      yield* f.transcript(ordinary.id, callsSettled(1))
      yield* f.send(ordinary.id, stopping(thread.id))
      const calls = callsIn(yield* f.transcript(ordinary.id, callsSettled(2)))
      const [untouched] = yield* f.transcript(other.id, holding)

      assert.deepStrictEqual(
        [...notStarted, ...calls.map(calledBy)],
        [
          refused(
            "You didn't start that Thread, so you can't steer it. Send the message without steer, or ask the user to steer it.",
          ),
          refused(
            "You didn't start that Thread, so you can't stop it. Only the user, or the Lead that started it, can.",
          ),
          refused(
            "Only a Lead steers the Threads it started, and you aren't one. Send the message without steer.",
          ),
          refused(
            "Only a Lead stops the Threads it started, and you aren't one. Ask the user to stop it.",
          ),
        ],
      )
      assert.isNull(untouched?.ended)
    }),
  )

  it.live("can't steer a Thread that asks the user less than it does, but can stop it", () =>
    Effect.gen(function* () {
      const { f, fromLead, thread } = yield* leadWithAThread({
        harness: "claude-code",
        permissionMode: "default",
      })

      yield* f.client.ChangePermissionMode({
        threadId: thread.id,
        permissionMode: "bypassPermissions",
      })
      yield* hold(f, thread.id, "work")

      const steered = yield* fromLead(steering(thread.id, "Change course"))
      const stopped = yield* fromLead(stopping(thread.id))

      assert.deepStrictEqual(
        steered,
        refused(
          "That Thread asks the user less than you do, so you can't send it a message. Ask the user to.",
        ),
      )
      assert.deepStrictEqual(stopped, done({ stopped: true, canceled: 0, stillQueued: 0 }))
    }),
  )
})

describe("A Lead's pi Threads", () => {
  for (const [leadMode, piMode] of [
    ["auto", "bypassPermissions"],
    ["acceptEdits", "acceptEdits"],
  ] as const)
    // Flaky: The acceptEdits case timed out at 30s on Windows, then passed on the same seed.
    it.live.skipIf(process.platform === "win32" && leadMode === "acceptEdits")(
      `run on ${piMode} when the Lead is on ${leadMode}, and take its messages`,
      () =>
        Effect.gen(function* () {
          const { f, fromLead } = yield* leadWithAThread({
            harness: "claude-code",
            permissionMode: leadMode,
          })

          const pi = createdBy(yield* fromLead(glassCall("create_thread", forIssue("Say hi", 1))))
          const sent = yield* fromLead(messaging(pi.id, "Go on"))

          assert.equal(pi.permissionMode, piMode)
          assert.equal(sent.status, "done", sent.text)

          yield* f.client.ChangePermissionMode({
            threadId: pi.id,
            permissionMode: "bypassPermissions",
          })
          const unasked = yield* fromLead(messaging(pi.id, "Go on"))
          assert.equal(unasked.status, leadMode === "auto" ? "done" : "failed", unasked.text)
        }),
    )
})
