import { assert, it } from "@effect/vitest"
import { localPlace, SandboxPlace } from "@glass/contracts"
import { Effect, Predicate } from "effect"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { handoffTo } from "../../test/scriptedAdapter"
import {
  calledBy,
  callsFrom,
  createdBy,
  glassCall,
  settled,
  thisDevice,
  threadsFixture,
} from "../../test/threadsFixture"
import { until } from "../../test/until"

const handOff = (choice: { harness?: string; model?: string; effort?: string } = {}) =>
  glassCall("hand_off_thread", { harness: "codex", ...choice })

it.live("hands the Thread over from the next message, with its history", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const { id } = yield* f.start("Remember heron")
    yield* f.transcript(id, settled(1))

    const handed = yield* callsFrom(f, id)(handOff())
    assert.equal(handed.status, "done", handed.text)
    assert.lengthOf(yield* f.transcript(id, settled(2)), 2)

    yield* f.send(id, "Go on")
    const [, asking, taken] = yield* f.transcript(id, settled(3))
    assert.equal(asking?.ranOn?.harness, "pi")
    assert.equal(taken?.ranOn?.harness, "codex")
    assert.include(
      readFileSync(join(f.gates, handoffTo(taken?.id ?? "")), "utf8"),
      "User: Remember heron",
    )
  }),
)

it.live("changes nothing when it can't hand the Thread over", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const thread = yield* f.start("Say hello")
    yield* f.transcript(thread.id, settled(1))
    const side = yield* f.client.OpenSideChat({ threadId: thread.id })
    const saved = yield* f.client.GetHarnessSettings()

    yield* f.client.SetHarnessSettings({
      harnesses: { ...saved, "claude-code": { ...saved["claude-code"], enabled: false } },
    })

    yield* until(f.client.WatchHarnesses({ place: localPlace }), (all) =>
      Predicate.isTagged(all["claude-code"], "Off"),
    )

    const fromThread = callsFrom(f, thread.id)

    for (const [refused, reason] of [
      [fromThread(handOff({ harness: "claude-code" })), "turned off in Settings"],
      [fromThread(handOff({ model: "unknown" })), 'no model "unknown"'],
      [fromThread(handOff({ effort: "unknown" })), 'no Effort "unknown"'],
      [callsFrom(f, side.id)(handOff()), "can't switch to another Agent harness"],
    ] as const) {
      const { status, text } = yield* refused
      assert.equal(status, "failed")
      assert.include(text, reason)
    }

    assert.isTrue((yield* f.threads).every(({ harness }) => harness === "pi"))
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
          ...thisDevice(handOff()),
          place: SandboxPlace.make({ providerId: "fake" }),
          harness: "claude-code",
        }),
      ),
    )

    const [turn] = yield* f.transcript(id, settled(1))
    assert.include(calledBy(turn).text, "stays on the Agent harness")
  }),
)
