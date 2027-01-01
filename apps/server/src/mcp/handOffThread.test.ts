import { assert, it } from "@effect/vitest"
import { AgentMessage, localPlace, SandboxPlace, type Turn } from "@glass/contracts"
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

    assert.deepStrictEqual(calledBy(asking), {
      status: "done",
      text: '{"startsAfterThisTurn":true}',
    })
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

const holdingTurn = Effect.fnUntraced(function* (f: Fixture) {
  const { id } = yield* f.start("hold:first")
  const [turn] = yield* f.transcript(id, holding)

  return {
    id,
    handOff: (change?: Parameters<typeof handingOff>[0]) =>
      f.pastTheHost(id, "hand_off_thread", handingOff(change), turn?.id),
  }
})

const runs = (turns: ReadonlyArray<Turn>) =>
  turns.map(({ message, ranOn }) => [message, ranOn?.harness])

it.live("runs the last handoff's message before those already Queued, and only that one", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const { id, handOff } = yield* holdingTurn(f)
    yield* f.send(id, "Then the docs")
    yield* handOff({ harness: "claude-code" })
    yield* handOff({ message: "Add two tests" })
    yield* f.release("first")

    assert.deepStrictEqual(runs(yield* f.transcript(id, settled(3))), [
      ["hold:first", "pi"],
      ["Add two tests", "codex"],
      ["Then the docs", "codex"],
    ])
  }),
)

it.live("names who wrote the message, even when the user had picked another harness", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const { id, handOff } = yield* holdingTurn(f)
    yield* f.client.ChangeThreadModel({
      threadId: id,
      harness: "codex",
      model: null,
      effort: null,
    })
    const sent = yield* handOff()
    yield* f.release("first")

    const taken = (yield* f.transcript(id, settled(2))).at(-1)
    assert.equal(sent.status, "done", sent.text)
    assert.equal(taken?.ranOn?.harness, "codex")
    assert.deepInclude(taken?.context, { sender: "pi in this Thread" })
  }),
)

it.live("doesn't Steer the handoff's message into the Turn that wrote it", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const { id, handOff } = yield* holdingTurn(f)
    yield* handOff()
    const { queued } = yield* f.watch(id, (transcript) => transcript.queued.length === 1)

    const refusal = yield* f.client
      .SendQueuedMessage({ threadId: id, queuedMessageId: queued[0]?.id ?? "" })
      .pipe(Effect.flip)

    assert.equal(refusal._tag, "ThreadBusy")
    yield* f.release("first")
    assert.deepStrictEqual(runs(yield* f.transcript(id, settled(2))).at(-1), [
      "Add the tests",
      "codex",
    ])
  }),
)

it.live("keeps the message Queued when the user stops the Turn that handed over", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const { id, handOff } = yield* holdingTurn(f)
    yield* handOff()
    yield* f.client.StopTurn({ threadId: id })

    const [stopped] = yield* f.transcript(id, settled(1))
    assert.equal(stopped?.ended?.ending._tag, "Stopped")

    yield* f.send(id, "Carry on")
    assert.deepStrictEqual(runs(yield* f.transcript(id, settled(3))), [
      ["hold:first", "pi"],
      ["Carry on", "codex"],
      ["Add the tests", "codex"],
    ])
  }),
)

it.live("hands nothing over for a Turn that was stopped first", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const { id, handOff } = yield* holdingTurn(f)
    yield* f.client.StopTurn({ threadId: id })
    yield* f.transcript(id, settled(1))

    assert.include((yield* handOff()).text, "still running can hand")
    yield* f.send(id, "hold:second")
    yield* f.transcript(id, (turns) => turns.length === 2 && holding(turns))
    assert.include((yield* handOff()).text, "still running can hand")
    yield* f.release("second")

    assert.deepStrictEqual(runs(yield* f.transcript(id, settled(2))), [
      ["hold:first", "pi"],
      ["hold:second", "pi"],
    ])
  }),
)

it.live("saves nothing when it can't hand the Thread over", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const { id: source } = yield* f.start("Say hello")
    yield* f.transcript(source, settled(1))
    const side = yield* f.client.OpenSideChat({ threadId: source })
    yield* f.send(side.id, "hold:side")
    const [asking] = yield* f.transcript(side.id, holding)
    const { id, handOff } = yield* holdingTurn(f)
    const before = yield* f.threads
    const saved = yield* f.client.GetHarnessSettings()

    yield* f.client.SetHarnessSettings({
      harnesses: { ...saved, "claude-code": { ...saved["claude-code"], enabled: false } },
    })

    yield* until(f.client.WatchHarnesses({ place: localPlace }), (all) =>
      Predicate.isTagged(all["claude-code"], "Off"),
    )

    for (const [refused, reason] of [
      [handOff({ harness: "pi" }), "already run on pi"],
      [handOff({ harness: "claude-code" }), "turned off in Settings"],
      [handOff({ model: "unknown" }), 'no model "unknown"'],
      [handOff({ effort: "unknown" }), 'no Effort "unknown"'],
      [
        f.pastTheHost(side.id, "hand_off_thread", handingOff(), asking?.id),
        "can't switch to another Agent harness",
      ],
    ] as const) {
      const { status, text } = yield* refused
      assert.equal(status, "failed")
      assert.include(text, reason)
    }

    assert.deepStrictEqual(yield* f.threads, before)
    yield* f.release("first")
    yield* f.release("side")
    assert.lengthOf(yield* f.transcript(id, settled(1)), 1)
    assert.lengthOf(yield* f.transcript(side.id, settled(1)), 1)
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
