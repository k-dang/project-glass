import { assert, it } from "@effect/vitest"
import { AgentMessage, isWaiting, type PermissionMode, SandboxPlace } from "@glass/contracts"
import { Effect, type Schema } from "effect"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { connectGlobalChat, toolText } from "../../test/mcpClient"
import { handoffTo } from "../../test/scriptedAdapter"
import {
  calledBy,
  callsFrom,
  createdBy,
  type Fixture,
  glassCall,
  settled,
  thisDevice,
  threadsFixture,
} from "../../test/threadsFixture"

const pi = (permissionMode: PermissionMode) => ({
  harness: "pi" as const,
  model: null,
  effort: null,
  permissionMode,
})

const switching = (
  threadId: string,
  change: { readonly [name: string]: Schema.Json },
  message = "Carry on",
) => glassCall("send_thread_message", { threadId, message, ...change })

const threadWithId = (f: Fixture, id: string) =>
  Effect.map(f.threads, (threads) => threads.find((thread) => thread.id === id)!)

it.live("lets a Thread hand another it may message to another harness, with its history", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const target = yield* f.start("Remember heron")
    yield* f.transcript(target.id, settled(1))
    const sender = yield* f.start("Say hi")

    const sent = yield* callsFrom(f, sender.id)(switching(target.id, { harness: "codex" }))
    const taken = (yield* f.transcript(target.id, settled(2))).at(-1)

    assert.equal(sent.status, "done", sent.text)
    assert.equal(taken?.context?._tag, "AgentMessage")
    assert.deepStrictEqual(taken?.ranOn, { harness: "codex", model: null })
    assert.include(
      readFileSync(join(f.gates, handoffTo(taken?.id ?? "")), "utf8"),
      "User: Remember heron",
    )
  }),
)

it.live("lets a Thread hand itself over, once its Turn ends", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const { id } = yield* f.start("Remember heron")
    yield* f.transcript(id, settled(1))

    const asked = switching("this", { harness: "codex" }, "Add the tests")
    yield* f.send(id, asked)
    const [, asking, taken] = yield* f.transcript(id, settled(3))

    const sent = calledBy(asking)
    assert.deepStrictEqual(sent, { status: "done", text: '{"delivery":"queued"}' })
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

    yield* f.send(id, glassCall("list_started_work", {}))
    const listed = calledBy((yield* f.transcript(id, settled(4))).at(-1))
    assert.include(listed.text, '"items":[]')
  }),
)

it.live("switches nothing when the message is refused", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const target = yield* f.start("Say hello", pi("bypassPermissions"))
    yield* f.transcript(target.id, settled(1))
    const asking = yield* f.start("Say hi", pi("default"))
    const bypassing = yield* f.start("Say hi", pi("bypassPermissions"))
    const toCodex = { harness: "codex" }
    const fromBypassing = callsFrom(f, bypassing.id)

    const refusals = [
      yield* callsFrom(f, asking.id)(switching(target.id, toCodex)),
      yield* fromBypassing(switching(target.id, { ...toCodex, steer: true })),
      yield* fromBypassing(switching(target.id, { ...toCodex, model: "unknown" })),
      yield* fromBypassing(switching("this", {})),
      yield* fromBypassing(switching(bypassing.id, { harness: "pi" })),
    ]

    yield* f.send(target.id, "ask a question")
    yield* f.transcript(target.id, (turns) => turns.at(-1)?.parts.some(isWaiting) === true)
    refusals.push(yield* fromBypassing(switching(target.id, toCodex)))

    for (const [index, reason] of [
      "asks the user less than you do",
      "Leave out steer",
      'no model "unknown"',
      "can't send a message to itself",
      "can't send a message to itself",
      "waiting for the user to answer",
    ].entries()) {
      assert.equal(refusals[index]?.status, "failed")
      assert.include(refusals[index]?.text, reason)
    }

    assert.isTrue((yield* f.threads).every(({ harness }) => harness === "pi"))
    assert.lengthOf(yield* f.transcript(target.id, (turns) => turns.length > 1), 2)
  }),
)

it.live("keeps the Effort until the model changes, and a Sandbox Thread on its harness", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const sender = yield* f.start("Say hi", pi("bypassPermissions"))
    const fromSender = callsFrom(f, sender.id)

    const { id } = createdBy(
      yield* fromSender(
        glassCall("create_thread", {
          ...thisDevice("Say hi"),
          place: SandboxPlace.make({ providerId: "fake" }),
          harness: "claude-code",
        }),
      ),
    )

    const runs: Array<unknown> = []

    for (const change of [{ effort: "high" }, { model: "default" }, { model: "sonnet" }]) {
      yield* fromSender(switching(id, change))
      const { model, effort } = yield* threadWithId(f, id)
      runs.push([model, effort])
    }

    assert.deepStrictEqual(runs, [
      [null, "high"],
      [null, "high"],
      ["sonnet", null],
    ])

    const refusal = yield* fromSender(switching(id, { harness: "pi" }))
    assert.include(refusal.text, "stays on the Agent harness")
  }),
)

it.live("gives neither the Thread nor a Lead that didn't start it more access by a switch", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const target = yield* f.start("Say hello", pi("bypassPermissions"))
    yield* f.transcript(target.id, settled(1))

    const lead = yield* f.startLead("The greeting.", {
      harness: "claude-code",
      permissionMode: "auto",
    })

    const fromLead = callsFrom(f, lead.id)
    const sent = yield* fromLead(switching(target.id, { harness: "codex" }))
    assert.equal(sent.status, "done", sent.text)
    assert.equal((yield* threadWithId(f, target.id)).permissionMode, "auto")

    yield* fromLead(switching(target.id, { harness: "pi" }))
    assert.equal((yield* threadWithId(f, target.id)).permissionMode, "acceptEdits")
  }),
)

it.live("takes only what the place offers from an agent outside Threads", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const target = yield* f.start("Say hello")
    yield* f.transcript(target.id, settled(1))
    const { call } = yield* connectGlobalChat(f)
    const carryOn = { threadId: target.id, message: "Carry on", harness: "codex" }

    const refused = yield* call("send_thread_message", { ...carryOn, model: "unknown" })
    assert.include(toolText(refused), 'no model "unknown"')
    assert.equal((yield* threadWithId(f, target.id)).harness, "pi")

    yield* call("send_thread_message", carryOn)
    const taken = (yield* f.transcript(target.id, settled(2))).at(-1)
    assert.equal(taken?.ranOn?.harness, "codex")
  }),
)
