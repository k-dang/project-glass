import { assert, it } from "@effect/vitest"
import {
  PullRequestMerged,
  PullRequestOpen,
  StandingBackgrounded,
  StandingIdle,
  StandingSettled,
  StandingWaiting,
  StandingWorking,
  TurnDone,
  TurnFailed,
  TurnStopped,
} from "@glass/contracts"
import { DateTime } from "effect"
import { type StandingFacts, standingOf } from "./threadStanding"

const at = (time: string) => DateTime.makeUnsafe(`2026-12-01T${time}:00Z`)

const done = { at: at("10:00"), ending: TurnDone.make({}) }

const resting: StandingFacts = {
  thread: { lead: null, forReview: false },
  waiting: false,
  running: false,
  backgrounded: false,
  lastEndUnseen: undefined,
  pullRequest: undefined,
  issueDoneAt: undefined,
  keptGoing: at("09:00"),
  settledByHand: undefined,
}

const merged = PullRequestMerged.make({ mergedAt: at("11:00") })

const idle = StandingIdle.make({ unseen: null })

const settled = StandingSettled.make({ unseen: null })

it("ranks a waiting request over a running Turn, and both over what came before", () => {
  const busy = { ...resting, running: true, backgrounded: true, lastEndUnseen: done }

  assert.deepStrictEqual(standingOf({ ...busy, waiting: true }), StandingWaiting.make({}))
  assert.deepStrictEqual(standingOf(busy), StandingWorking.make({}))
})

it("keeps the unseen end of a Thread whose background task still runs", () => {
  assert.deepStrictEqual(
    standingOf({ ...resting, backgrounded: true, lastEndUnseen: done, settledByHand: at("12:00") }),
    StandingBackgrounded.make({ unseen: done }),
  )
})

it("is Idle until it finished after it last kept going", () => {
  assert.deepStrictEqual(standingOf(resting), idle)
  assert.deepStrictEqual(standingOf({ ...resting, pullRequest: merged }), settled)
  assert.deepStrictEqual(
    standingOf({ ...resting, pullRequest: merged, keptGoing: at("12:00") }),
    idle,
  )
  assert.deepStrictEqual(
    standingOf({ ...resting, settledByHand: at("12:00"), lastEndUnseen: done }),
    StandingSettled.make({ unseen: done }),
  )
})

it("settles a Thread with no PR once its Issue is done, but never one with an open PR", () => {
  const issueDone = { ...resting, issueDoneAt: at("11:00") }

  assert.deepStrictEqual(standingOf(issueDone), settled)
  assert.deepStrictEqual(
    standingOf({ ...issueDone, pullRequest: PullRequestOpen.make({ checks: "passing" }) }),
    idle,
  )
})

it("never settles a Lead", () => {
  const lead = { lead: { mark: "compass" as const }, forReview: false }

  assert.deepStrictEqual(standingOf({ ...resting, thread: lead, settledByHand: at("12:00") }), idle)
})

it("hides a Turn the user stopped and every Turn of an Agent review Thread", () => {
  const failed = { at: at("10:00"), ending: TurnFailed.make({ reason: "It broke." }) }
  const stopped = { at: at("10:00"), ending: TurnStopped.make({}) }
  const forReview = { lead: null, forReview: true }

  assert.deepStrictEqual(
    standingOf({ ...resting, lastEndUnseen: failed }),
    StandingIdle.make({ unseen: failed }),
  )
  assert.deepStrictEqual(standingOf({ ...resting, lastEndUnseen: stopped }), idle)
  assert.deepStrictEqual(standingOf({ ...resting, thread: forReview, lastEndUnseen: failed }), idle)
})
