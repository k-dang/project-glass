import { assert, it } from "@effect/vitest"
import { DateTime } from "effect"
import {
  Building,
  Gone,
  Ready,
  type RecordEvent,
  type SandboxRecord,
  stepRecord,
} from "./sandboxRecord"

const at = DateTime.makeUnsafe("2026-11-30T12:00:00Z")

const later = DateTime.makeUnsafe("2026-11-30T13:00:00Z")

const earlier = DateTime.makeUnsafe("2026-11-30T11:00:00Z")

const made = { state: { id: "sandbox-1" }, token: "token-1" }

const building = Building.make(made)

const ready = Ready.make({ ...made, replacingHost: false })

const replacing = Ready.make({ ...made, replacingHost: true })

const leased = Ready.make({ ...made, expiresAt: at, replacingHost: false })

const gone = Gone.make({ ...made, expiresAt: undefined, reason: "deleted" })

const allEvents: ReadonlyArray<RecordEvent> = [
  { type: "recorded", state: { id: "sandbox-2" }, token: "token-2" },
  { type: "hostStarted", ...made },
  { type: "extended", expiresAt: later },
  { type: "replacingHost" },
  { type: "hostAnswered" },
  { type: "deleted" },
  { type: "gone", at },
  { type: "expired", at: later },
]

const cases: ReadonlyArray<
  readonly [string, SandboxRecord | null, RecordEvent, SandboxRecord | null]
> = [
  ["records a Sandbox being made", null, { type: "recorded", ...made }, building],
  ["makes a Sandbox Ready once its host starts", building, { type: "hostStarted", ...made }, ready],
  ["forgets a half-built Sandbox once deleted", building, { type: "deleted" }, null],
  ["forgets a Ready Sandbox once deleted", ready, { type: "deleted" }, null],
  [
    "extends a Ready Sandbox's lease",
    leased,
    { type: "extended", expiresAt: later },
    Ready.make({ ...made, expiresAt: later, replacingHost: false }),
  ],
  [
    "keeps a lease that an extension wouldn't move later",
    Ready.make({ ...made, expiresAt: later, replacingHost: false }),
    { type: "extended", expiresAt: at },
    Ready.make({ ...made, expiresAt: later, replacingHost: false }),
  ],
  [
    "ends a Sandbox found expired at launch",
    leased,
    { type: "expired", at: later },
    Gone.make({ ...made, expiresAt: at, reason: "expired" }),
  ],
  ["keeps a Sandbox whose lease hasn't run out", leased, { type: "expired", at: earlier }, leased],
  ["keeps a Sandbox with no lease from expiring", ready, { type: "expired", at: later }, ready],
  ["marks a host replacement", ready, { type: "replacingHost" }, replacing],
  ["ends a host replacement once a host answers", replacing, { type: "hostAnswered" }, ready],
  [
    "ends a Sandbox whose lease ran out as expired",
    leased,
    { type: "gone", at: later },
    Gone.make({ ...made, expiresAt: at, reason: "expired" }),
  ],
  ["ends a Sandbox removed elsewhere as deleted", building, { type: "gone", at }, gone],
  ["keeps a Ready Sandbox from going back to Building", ready, allEvents[0]!, ready],
]

it.each(cases)("%s", (_name, before, event, after) =>
  assert.deepStrictEqual(stepRecord(before, event), after),
)

it("keeps a Gone Sandbox Gone whatever happens", () => {
  for (const event of allEvents) assert.strictEqual(stepRecord(gone, event), gone)
})

it("returns the same record when an event changes nothing, so nothing is saved", () => {
  assert.strictEqual(stepRecord(ready, { type: "hostAnswered" }), ready)
  assert.strictEqual(stepRecord(building, { type: "extended", expiresAt: later }), building)
  assert.strictEqual(stepRecord(null, { type: "gone", at }), null)
})
