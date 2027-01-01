import { assert, it } from "@effect/vitest"
import { AgentMessage, localPlace, SandboxPlace } from "@glass/contracts"
import { Effect, Predicate, type Schema } from "effect"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { handoffTo } from "../../test/scriptedAdapter"
import {
  calledBy,
  callsFrom,
  createdBy,
  type Fixture,
  glassCall,
  holding,
  settled,
  thisDevice,
  threadsFixture,
} from "../../test/threadsFixture"
import { until } from "../../test/until"

const handingOff = (change: { readonly [name: string]: Schema.Json } = {}) => ({
  harness: "codex",
  message: "Add the tests",
  ...change,
})

const threadWithId = (f: Fixture, id: string) =>
  Effect.map(f.threads, (threads) => threads.find((thread) => thread.id === id)!)

it.live("hands the Thread over once its Turn ends, with its history and the message", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const { id } = yield* f.start("Remember heron")
    yield* f.transcript(id, settled(1))

    yield* f.send(id, glassCall("hand_off_thread", handingOff()))
    const [, asking, taken] = yield* f.transcript(id, settled(3))

    assert.deepStrictEqual(calledBy(asking), { status: "done", text: '{"delivery":"queued"}' })
    assert.equal(asking?.ranOn?.harness, "pi")
    assert.equal(taken?.ranOn?.harness, "codex")
    assert.equal(taken?.message, "Add the tests")
    assert.deepStrictEqual(
      taken?.context,
      AgentMessage.make({ sender: "pi in this Thread", threadId: id }),
    )

    const told = readFileSync(join(f.gates, handoffTo(taken?.id ?? "")), "utf8")
    assert.include(told, "User: Remember heron")
    assert.include(told, "came from this Thread's earlier agent (pi in this Thread), not the user")
  }),
)

it.live("runs the handoff's message before those already Queued", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const { id } = yield* f.start("hold:first")
    yield* f.transcript(id, holding)
    yield* f.send(id, "Then the docs")
    yield* f.pastTheHost(id, "hand_off_thread", handingOff())
    yield* f.release("first")

    const turns = yield* f.transcript(id, settled(3))
    assert.deepStrictEqual(
      turns.map(({ message, ranOn }) => [message, ranOn?.harness]),
      [
        ["hold:first", "pi"],
        ["Add the tests", "codex"],
        ["Then the docs", "codex"],
      ],
    )
  }),
)

it.live("keeps the message Queued when the user stops the Turn that handed over", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const { id } = yield* f.start("hold:first")
    yield* f.transcript(id, holding)
    yield* f.pastTheHost(id, "hand_off_thread", handingOff())
    yield* f.client.StopTurn({ threadId: id })

    const [stopped] = yield* f.transcript(id, settled(1))
    assert.equal(stopped?.ended?.ending._tag, "Stopped")

    yield* f.send(id, "Carry on")
    const turns = yield* f.transcript(id, settled(3))
    assert.deepStrictEqual(
      turns.map(({ message, ranOn }) => [message, ranOn?.harness]),
      [
        ["hold:first", "pi"],
        ["Carry on", "codex"],
        ["Add the tests", "codex"],
      ],
    )
  }),
)

it.live("saves nothing when it can't hand the Thread over", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const thread = yield* f.start("Say hello")
    yield* f.transcript(thread.id, settled(1))
    const side = yield* f.client.OpenSideChat({ threadId: thread.id })
    const before = yield* f.threads
    const saved = yield* f.client.GetHarnessSettings()

    yield* f.client.SetHarnessSettings({
      harnesses: { ...saved, "claude-code": { ...saved["claude-code"], enabled: false } },
    })

    yield* until(f.client.WatchHarnesses({ place: localPlace }), (all) =>
      Predicate.isTagged(all["claude-code"], "Off"),
    )

    for (const [threadId, change, reason] of [
      [thread.id, { harness: "pi" }, "already on pi"],
      [thread.id, { model: "unknown" }, 'no model "unknown"'],
      [thread.id, { effort: "unknown" }, 'no Effort "unknown"'],
      [thread.id, { harness: "claude-code" }, "turned off in Settings"],
      [side.id, {}, "can't switch to another Agent harness"],
    ] as const) {
      const refusal = yield* f.pastTheHost(threadId, "hand_off_thread", handingOff(change))
      assert.equal(refusal.status, "failed")
      assert.include(refusal.text, reason)
    }

    assert.deepStrictEqual(yield* f.threads, before)
    assert.lengthOf(yield* f.transcript(thread.id, settled(1)), 1)
  }),
)

it.live("keeps a Thread in a Sandbox on its harness", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture

    const starter = yield* f.start("Say hi", {
      harness: "pi",
      model: null,
      effort: null,
      permissionMode: "bypassPermissions",
    })

    const { id } = createdBy(
      yield* callsFrom(
        f,
        starter.id,
      )(
        glassCall("create_thread", {
          ...thisDevice(glassCall("hand_off_thread", handingOff())),
          place: SandboxPlace.make({ providerId: "fake" }),
          harness: "claude-code",
        }),
      ),
    )

    const turns = yield* f.transcript(id, settled(1))
    assert.include(calledBy(turns[0]).text, "stays on the Agent harness")
    assert.lengthOf(turns, 1)
    assert.equal((yield* threadWithId(f, id)).harness, "claude-code")
  }),
)
