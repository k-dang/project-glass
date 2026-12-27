import { assert, describe, it } from "@effect/vitest"
import { AgentMessage, IssueDone, SandboxPlace, type Turn } from "@glass/contracts"
import { Effect, Predicate, Schema } from "effect"
import { rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { demoSketch, readDemoImage } from "../../test/demoImages"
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
  sayingWhereIssueStands,
  settled,
} from "../../test/threadsFixture"

const steering = (threadId: string, message: string, images: ReadonlyArray<string> = []) =>
  glassCall("send_thread_message", { threadId, message, images, steer: true })

const messaging = (threadId: string, message: string, images: ReadonlyArray<string> = []) =>
  glassCall("send_thread_message", { threadId, message, images })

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

  it.live("can't bring back a Settled Thread, which the user still can", () =>
    Effect.gen(function* () {
      const { f, fromLead, thread } = yield* leadWithAThread()
      yield* fromLead(sayingWhereIssueStands(1, IssueDone.make({})))

      const sent = yield* fromLead(messaging(thread.id, "Greet in Spanish"))
      const steered = yield* fromLead(steering(thread.id, "Greet in Spanish"))
      const listed = yield* fromLead(glassCall("list_started_work", {}))

      assert.include(sent.text, "This Thread is Settled")
      assert.include(steered.text, "This Thread is Settled")
      assert.include(listed.text, '"settled":true')
      assert.lengthOf(yield* f.transcript(thread.id, settled(1)), 1)

      yield* f.send(thread.id, "Greet in German")
      yield* f.transcript(thread.id, settled(2))
      const again = yield* fromLead(messaging(thread.id, "Greet in Spanish"))

      assert.deepStrictEqual(again, done({ delivery: "started" }))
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
      const [steered] = callsIn(yield* f.transcript(ordinary.id, callsSettled(1)))
      const stopped = yield* f.pastTheHost(ordinary.id, "stop_thread", { threadId: thread.id })
      const [untouched] = yield* f.transcript(other.id, holding)

      assert.deepStrictEqual(
        [...notStarted, calledBy(steered), stopped],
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
    it.live(`run on ${piMode} when the Lead is on ${leadMode}, and take its messages`, () =>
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

const savedSketch = (f: Fixture) => {
  const path = join(f.home, "sketch.png")
  writeFileSync(path, readDemoImage("sketch"))

  return path
}

const bypassing = { harness: "pi", permissionMode: "bypassPermissions" } as const

describe("A Lead attaching images", () => {
  it.live(
    "puts them on a Sandbox Thread's task, a message and a Steer, and they outlive the file",
    () =>
      Effect.gen(function* () {
        const { f, fromLead } = yield* leadWithAThread(bypassing)
        const images = [savedSketch(f)]

        const thread = createdBy(
          yield* fromLead(
            glassCall("create_thread", {
              ...forIssue("Match this", 1),
              place: SandboxPlace.make({ providerId: "fake" }),
              images,
            }),
          ),
        )

        yield* f.transcript(thread.id, settled(1))

        yield* fromLead(messaging(thread.id, "Look again", images))
        yield* f.transcript(thread.id, settled(2))

        yield* hold(f, thread.id, "work")

        const steered = yield* fromLead(steering(thread.id, "Closer", images))

        rmSync(images[0]!)
        yield* f.release("work")
        const turns = yield* f.transcript(thread.id, settled(3))

        assert.deepStrictEqual(steered, done({ delivery: "steered" }))
        assert.deepStrictEqual(
          turns.map((turn) => turn.images),
          [[demoSketch()], [demoSketch()], []],
        )
        assert.deepStrictEqual(
          turns[2]!.parts.flatMap((part) =>
            Predicate.isTagged(part, "Steer") ? [part.images] : [],
          ),
          [[demoSketch()]],
        )
      }),
  )

  it.live("sends nothing when an image can't be attached", () =>
    Effect.gen(function* () {
      const { f, lead, fromLead, thread } = yield* leadWithAThread(bypassing)
      const images = [savedSketch(f), join(f.home, "missing.png")]

      const sent = yield* fromLead(messaging(thread.id, "Look", images))

      const created = yield* fromLead(
        glassCall("create_thread", { ...forIssue("Match this", 1), images }),
      )

      const unread = refused(`Glass couldn't read ${images[1]}. Nothing was sent.`)

      assert.deepStrictEqual([sent, created], [unread, unread])
      assert.lengthOf(yield* f.transcript(thread.id, settled(1)), 1)
      assert.sameMembers(
        (yield* f.threads).map(({ id }) => id),
        [lead.id, thread.id],
      )
    }),
  )

  it.live("is refused while it asks the user first, as is a Thread in a Sandbox", () =>
    Effect.gen(function* () {
      const { f, lead, thread } = yield* leadWithAThread({
        harness: "pi",
        permissionMode: "acceptEdits",
      })

      const call = { threadId: thread.id, message: "Look", images: [savedSketch(f)] }

      const asking = yield* f.pastTheHost(lead.id, "send_thread_message", call)
      const sandboxed = yield* f.startSandbox(glassCall("send_thread_message", call))
      const [inSandbox] = callsIn(yield* f.transcript(sandboxed.id, callsSettled(1)))

      assert.include(asking.text, "Only a Thread on auto or bypass can attach images")
      assert.include(calledBy(inSandbox).text, "A Thread in a Sandbox can't attach images")
      assert.lengthOf(yield* f.transcript(thread.id, settled(1)), 1)
    }),
  )
})
