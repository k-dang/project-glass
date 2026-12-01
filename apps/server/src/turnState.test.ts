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
  needsDelivery,
  stepTurn,
  takesParts,
  type TurnEvent,
  type TurnPhase,
  type TurnState,
} from "./turnState"

const at = DateTime.makeUnsafe("2026-11-30T12:00:00Z")

const turn = (phase: TurnPhase, redelivers = false): TurnState => ({ phase, redelivers })

const ended = (ending: TurnEnding): TurnState => ({ phase: "ended", ended: { at, ending } })

const hostEnded = (ending: TurnEnding): TurnEvent => ({
  type: "hostEnded",
  ended: { at, ending },
})

const restarted = (hostKept: boolean): TurnEvent => ({ type: "glassRestarted", hostKept })

const cases: ReadonlyArray<readonly [string, TurnState, TurnEvent, TurnState]> = [
  ["hands a sent Turn over", turn("sent"), { type: "handOver" }, turn("delivered")],
  [
    "fails a Turn the host refused",
    turn("delivered"),
    { type: "refused", reason: "No such folder" },
    ended(TurnFailed.make({ reason: "No such folder" })),
  ],
  [
    "keeps a refused Turn that redelivers, as sent",
    turn("delivered", true),
    { type: "refused", reason: "No such folder" },
    turn("sent", true),
  ],
  [
    "cuts off a Turn whose hand-over lost the connection",
    turn("delivered"),
    { type: "deliveryLost" },
    ended(TurnCutOff.make({})),
  ],
  [
    "keeps a Turn that redelivers when its hand-over lost the connection",
    turn("delivered", true),
    { type: "deliveryLost" },
    turn("delivered", true),
  ],
  ["stops a sent Turn at once", turn("sent", true), { type: "stop" }, ended(TurnStopped.make({}))],
  [
    "waits for the host to stop a delivered Turn",
    turn("delivered", true),
    { type: "stop" },
    turn("stopping", true),
  ],
  [
    "cuts off a delivered Turn no host has",
    turn("delivered"),
    { type: "notOnHost" },
    ended(TurnCutOff.make({})),
  ],
  [
    "sends a delivered Turn that redelivers again when no host has it",
    turn("delivered", true),
    { type: "notOnHost" },
    turn("sent", true),
  ],
  [
    "leaves a sent Turn being delivered when a host goes",
    turn("sent"),
    { type: "notOnHost" },
    turn("sent"),
  ],
  [
    "stops a stopping Turn no host has",
    turn("stopping", true),
    { type: "notOnHost" },
    ended(TurnStopped.make({})),
  ],
  [
    "interrupts a Turn Glass never handed over before it restarted",
    turn("sent"),
    restarted(true),
    ended(TurnInterrupted.make({})),
  ],
  [
    "keeps a sent Turn that redelivers across a restart",
    turn("sent", true),
    restarted(false),
    turn("sent", true),
  ],
  [
    "keeps a delivered Turn its host kept across a restart",
    turn("delivered"),
    restarted(true),
    turn("delivered"),
  ],
  [
    "cuts off a delivered Turn whose host is gone after a restart",
    turn("delivered"),
    restarted(false),
    ended(TurnCutOff.make({})),
  ],
  [
    "ignores a host's Stopped for a Turn that redelivers",
    turn("delivered", true),
    hostEnded(TurnStopped.make({})),
    turn("delivered", true),
  ],
  [
    "takes a host's Stopped once the user asked to stop",
    turn("stopping", true),
    hostEnded(TurnStopped.make({})),
    ended(TurnStopped.make({})),
  ],
  [
    "replaces Cut off with the host's ending",
    ended(TurnCutOff.make({})),
    hostEnded(TurnDone.make({})),
    ended(TurnDone.make({})),
  ],
  [
    "keeps a final ending",
    ended(TurnStopped.make({})),
    hostEnded(TurnDone.make({})),
    ended(TurnStopped.make({})),
  ],
  [
    "fails a Turn the agent's own Turn displaced",
    turn("delivered"),
    { type: "displaced" },
    ended(TurnFailed.make({ reason: displacedReason })),
  ],
]

it.each(cases)("%s", (_name, before, event, after) =>
  assert.deepStrictEqual(stepTurn(before, event, at), after),
)

it("takes parts until a Turn fails", () => {
  assert.isTrue(takesParts(ended(TurnCutOff.make({}))))
  assert.isFalse(takesParts(ended(TurnFailed.make({ reason: "boom" }))))
})

it("delivers after a restart every sent Turn, and otherwise only a Turn just sent again", () => {
  assert.isTrue(needsDelivery(turn("sent", true), turn("sent", true), restarted(false)))
  assert.isFalse(needsDelivery(turn("sent", true), turn("sent", true), { type: "notOnHost" }))
  assert.isTrue(needsDelivery(turn("delivered", true), turn("sent", true), { type: "notOnHost" }))
})
