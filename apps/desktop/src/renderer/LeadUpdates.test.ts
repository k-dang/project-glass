// @vitest-environment happy-dom
import {
  QuestionPart,
  DecisionAnswered,
  SteerPart,
  TextPart,
  Thread,
  type Turn,
  TurnDone,
  TurnFailed,
  type TurnPart,
} from "@glass/contracts"
import { DateTime } from "effect"
import { expect, it } from "vite-plus/test"
import { threadFields } from "../../test/thread"
import { transcriptRows } from "./LeadUpdates"
import { isLead } from "./Leads"

const at = DateTime.makeUnsafe("2026-10-26T12:00:00Z")

const lead = new Thread({
  ...threadFields,
  id: "lead-1",
  name: "Desktop",
  lead: { mark: "compass", color: "violet" },
})

const answered = DecisionAnswered.make({ asked: "Which folder?", isPlan: false })

const reply = TextPart.make({ text: "You picked docs." })

const steer = (context: typeof SteerPart.Type.context) =>
  SteerPart.make({ message: "Hurry", images: [], context })

const done = { at, ending: TurnDone.make({}) }

const failed = { at, ending: TurnFailed.make({ reason: "It broke." }) }

const rowOf = (parts: ReadonlyArray<TurnPart>, ended: Turn["ended"]) => {
  const turn: Turn = {
    id: "turn",
    message: "- Which folder? docs/",
    images: [],
    feedback: [],
    context: answered,
    parts,
    sentAt: at,
    ended,
  }

  return transcriptRows([[turn]], isLead(lead) ? lead : null, new Set(), () => false)[0]
}

it.each([
  { turn: "one that is done", parts: [reply], ended: done, folds: true },
  { turn: "one you answered again", parts: [steer(answered), reply], ended: done, folds: true },
  { turn: "one you typed into", parts: [steer(null), reply], ended: done, folds: false },
  { turn: "one that failed", parts: [reply], ended: failed, folds: false },
])("folds the Turn of an answered Decision, $turn: $folds", ({ parts, ended, folds }) => {
  const row = rowOf(parts, ended)

  expect(row !== undefined && "background" in row).toBe(folds)
})

it("leaves out the reply to an answered Decision while the Lead writes it", () => {
  expect(rowOf([reply], null)).toMatchObject({ running: { parts: [] } })
})

it("shows a running answer you typed into as a normal Turn", () => {
  expect(rowOf([steer(null)], null)).toHaveProperty("chain")
})

it("shows a running answer that waits on a request as a normal Turn", () => {
  const asks = QuestionPart.make({
    requestId: "ask",
    questions: [
      {
        header: null,
        question: "Move it?",
        detail: null,
        options: [],
        multiSelect: false,
        freeText: true,
      },
    ],
    status: "waiting",
    answers: null,
  })

  expect(rowOf([asks], null)).toHaveProperty("chain")
})
