import { assert, it } from "@effect/vitest"
import {
  PullRequestClosed,
  PullRequestMerged,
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
import { openWith } from "../test/openWith"

const at = (time: string) => DateTime.makeUnsafe(`2026-12-01T${time}:00Z`)

const done = { at: at("10:00"), ending: TurnDone.make({}) }

const resting: StandingFacts = {
  thread: { lead: null, forReview: false, sideChat: null },
  waiting: false,
  running: false,
  backgrounded: false,
  lastEnd: undefined,
  lastEndUnseen: false,
  pullRequests: [],
  issueDoneAt: undefined,
  keptGoing: at("09:00"),
  settledByHand: undefined,
}

const merged = PullRequestMerged.make({ mergedAt: at("11:00") })

const open = openWith("passing")

const closed = PullRequestClosed.make({ closedAt: at("11:30") })

const idle = StandingIdle.make({ ended: null, unseen: false })

const settled = StandingSettled.make({ ended: null, unseen: false })

it("ranks a waiting request over a running Turn, and both over what came before", () => {
  const busy = { ...resting, running: true, backgrounded: true, lastEnd: done, lastEndUnseen: true }

  assert.deepStrictEqual(standingOf({ ...busy, waiting: true }), StandingWaiting.make({}))
  assert.deepStrictEqual(standingOf(busy), StandingWorking.make({}))
})

it("keeps the unseen end of a Thread whose background task still runs", () => {
  assert.deepStrictEqual(
    standingOf({
      ...resting,
      backgrounded: true,
      lastEnd: done,
      lastEndUnseen: true,
      settledByHand: at("12:00"),
    }),
    StandingBackgrounded.make({ ended: done, unseen: true }),
  )
})

it("is Idle until it finished after it last kept going", () => {
  assert.deepStrictEqual(standingOf(resting), idle)
  assert.deepStrictEqual(standingOf({ ...resting, pullRequests: [merged] }), settled)
  assert.deepStrictEqual(
    standingOf({ ...resting, pullRequests: [merged], keptGoing: at("12:00") }),
    idle,
  )
  assert.deepStrictEqual(
    standingOf({ ...resting, settledByHand: at("12:00"), lastEnd: done, lastEndUnseen: true }),
    StandingSettled.make({ ended: done, unseen: true }),
  )
})

it("settles a Thread with no PR once its Issue is done, but never one with an open PR", () => {
  const issueDone = { ...resting, issueDoneAt: at("11:00") }

  assert.deepStrictEqual(standingOf(issueDone), settled)
  assert.deepStrictEqual(standingOf({ ...issueDone, pullRequests: [open] }), idle)
})

const withPullRequests = (...pullRequests: StandingFacts["pullRequests"]) =>
  standingOf({ ...resting, pullRequests })

it("settles a Thread once all its PRs ended and at least one merged", () => {
  assert.deepStrictEqual(withPullRequests(merged, open), idle)
  assert.deepStrictEqual(withPullRequests(closed), idle)
  assert.deepStrictEqual(withPullRequests(merged, closed), settled)
})

it("settles a Lead only by hand", () => {
  const lead = {
    lead: { mark: "compass" as const, color: "violet" as const },
    forReview: false,
    sideChat: null,
  }

  assert.deepStrictEqual(standingOf({ ...resting, thread: lead, pullRequests: [merged] }), idle)
  assert.deepStrictEqual(standingOf({ ...resting, thread: lead, issueDoneAt: at("11:00") }), idle)
  assert.deepStrictEqual(
    standingOf({ ...resting, thread: lead, settledByHand: at("12:00") }),
    settled,
  )
})

it("keeps how the last Turn ended once seen, but hides a Turn the user stopped and every Turn of an Agent review Thread", () => {
  const failed = { at: at("10:00"), ending: TurnFailed.make({ reason: "It broke." }) }
  const stopped = { at: at("10:00"), ending: TurnStopped.make({}) }
  const forReview = { lead: null, forReview: true, sideChat: null }

  assert.deepStrictEqual(
    standingOf({ ...resting, lastEnd: failed, lastEndUnseen: true }),
    StandingIdle.make({ ended: failed, unseen: true }),
  )
  assert.deepStrictEqual(
    standingOf({ ...resting, lastEnd: failed, lastEndUnseen: false }),
    StandingIdle.make({ ended: failed, unseen: false }),
  )
  assert.deepStrictEqual(standingOf({ ...resting, lastEnd: stopped, lastEndUnseen: true }), idle)
  assert.deepStrictEqual(
    standingOf({ ...resting, thread: forReview, lastEnd: failed, lastEndUnseen: true }),
    idle,
  )
})
