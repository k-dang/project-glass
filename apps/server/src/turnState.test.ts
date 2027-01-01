import { assert, it } from "@effect/vitest"
import {
  TurnCutOff,
  TurnDone,
  type TurnEnding,
  TurnFailed,
  TurnInterrupted,
  TurnStopped,
} from "@glass/contracts"
import { DateTime } from "effect"
import {
  displacedReason,
  stepTurn,
  type TurnEffect,
  type TurnEvent,
  type TurnPhase,
  type TurnState,
} from "./turnState"

const at = DateTime.makeUnsafe("2026-11-30T12:00:00Z")

const turn = (phase: TurnPhase): TurnState => ({ phase })

const ended = (ending: TurnEnding, hostEnded = false): TurnState => ({
  phase: "ended",
  ended: { at, ending },
  hostEnded,
})

const hostEnded = (ending: TurnEnding): TurnEvent => ({
  type: "hostEnded",
  ended: { at, ending },
})

const neverReached = TurnFailed.make({ reason: displacedReason, undelivered: true })

const restarted: TurnEvent = { type: "glassRestarted" }

const keeps = (name: string, before: TurnState, event: TurnEvent) =>
  [name, before, event, before, "none"] as const

const cases: ReadonlyArray<readonly [string, TurnState, TurnEvent, TurnState, TurnEffect]> = [
  [
    "hands a sent Turn over",
    turn("sent"),
    { type: "handOver", ranOn: { harness: "pi", model: null } },
    turn("delivered"),
    "none",
  ],
  [
    "fails a Turn the host refused",
    turn("delivered"),
    { type: "refused", reason: "No such folder" },
    ended(TurnFailed.make({ reason: "No such folder" })),
    "closeParts",
  ],
  [
    "cuts off a Turn whose hand-over lost the connection",
    turn("delivered"),
    { type: "deliveryLost" },
    ended(TurnCutOff.make({})),
    "closeParts",
  ],
  [
    "stops a sent Turn at once",
    turn("sent"),
    { type: "stop" },
    ended(TurnStopped.make({})),
    "closeParts",
  ],
  [
    "waits for the host to stop a delivered Turn",
    turn("delivered"),
    { type: "stop" },
    turn("stopping"),
    "none",
  ],
  [
    "cuts off a delivered Turn no host has",
    turn("delivered"),
    { type: "notOnHost" },
    ended(TurnCutOff.make({})),
    "closeParts",
  ],
  keeps("leaves a sent Turn being delivered when a host goes", turn("sent"), {
    type: "notOnHost",
  }),
  [
    "stops a stopping Turn no host has",
    turn("stopping"),
    { type: "notOnHost" },
    ended(TurnStopped.make({})),
    "closeParts",
  ],
  [
    "interrupts a Turn Glass never handed over before it restarted",
    turn("sent"),
    restarted,
    ended(TurnInterrupted.make({})),
    "closeParts",
  ],
  keeps("leaves a delivered Turn to its host across a restart", turn("delivered"), restarted),
  [
    "takes a host's Stopped once the user asked to stop",
    turn("stopping"),
    hostEnded(TurnStopped.make({})),
    ended(TurnStopped.make({}), true),
    "none",
  ],
  [
    "replaces Cut off with the host's ending",
    ended(TurnCutOff.make({})),
    hostEnded(TurnDone.make({})),
    ended(TurnDone.make({}), true),
    "none",
  ],
  [
    "keeps a final ending and hands back the Steers when the host first ends the Turn",
    ended(TurnStopped.make({})),
    hostEnded(TurnDone.make({})),
    ended(TurnStopped.make({}), true),
    "handBackSteers",
  ],
  keeps(
    "ignores the host's end again",
    ended(TurnStopped.make({}), true),
    hostEnded(TurnDone.make({})),
  ),
  [
    "fails a Turn the agent's own Turn displaced",
    turn("delivered"),
    { type: "displaced" },
    ended(neverReached),
    "closeParts",
  ],
  [
    "fails a sent Turn the agent's own Turn displaced",
    turn("sent"),
    { type: "displaced" },
    ended(neverReached),
    "closeParts",
  ],
  [
    "fails a Turn the busy agent refused",
    turn("delivered"),
    { type: "busy" },
    ended(neverReached),
    "closeParts",
  ],
  keeps("ignores a busy agent's answer for a Turn it wasn't handed", turn("sent"), {
    type: "busy",
  }),
  [
    "stops a stopping Turn the busy agent refused",
    turn("stopping"),
    { type: "busy" },
    ended(TurnStopped.make({})),
    "closeParts",
  ],
]

it.each(cases)("%s", (_name, before, event, after, effect) => {
  const step = stepTurn(before, event, at)

  assert.deepStrictEqual(step, { state: after, effect })
  assert.strictEqual(step.state === before, after === before)
})
