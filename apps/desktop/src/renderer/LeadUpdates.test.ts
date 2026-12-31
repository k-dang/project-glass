// @vitest-environment happy-dom
import {
  AgentMessage,
  DecisionAnswered,
  LoggedEvent,
  SteerPart,
  TextPart,
  Thread,
  ThreadFinishedEvent,
  ThreadSubject,
  ToolCallPart,
  recordOf,
  type Turn,
  TurnDone,
  type TurnPart,
  Update,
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

const news = Update.make({
  subscriptions: [
    {
      subscriptionId: "sub",
      subject: ThreadSubject.make({ threadId: "build" }),
      note: "",
      events: [
        new LoggedEvent({
          id: 1,
          source: "glass",
          occurredAt: at,
          event: ThreadFinishedEvent.make({ threadId: "build", name: "Build", endedAt: at }),
        }),
      ],
    },
  ],
})

const reply = TextPart.make({ text: "The build is ready." })

const steer = (context: typeof AgentMessage.Type | null) =>
  SteerPart.make({ message: "Hurry", images: [], context })

const failedCall = ToolCallPart.make({
  toolCallId: "call",
  name: "Bash",
  inputSummary: "",
  input: "{}",
  output: "",
  status: "failed",
  parentToolCallId: null,
})

const answered = DecisionAnswered.make({ asked: "Which folder?", isPlan: false })

const lostMessage = (sender: string | null) =>
  Update.make({
    subscriptions: [],
    cutOff: { inARow: 1, messages: [{ text: "Ship it", sender }] },
  })

it.each<{
  turn: string
  context: Turn["context"]
  parts: ReadonlyArray<TurnPart>
  row: "chain" | "record" | "reply"
  reports: number
}>([
  { turn: "one you typed", context: null, parts: [reply], row: "chain", reports: 0 },
  { turn: "an Update with a reply", context: news, parts: [reply], row: "record", reports: 1 },
  { turn: "an Update without one", context: news, parts: [], row: "record", reports: 0 },
  {
    turn: "an Update whose call failed",
    context: news,
    parts: [failedCall, reply],
    row: "record",
    reports: 1,
  },
  {
    turn: "an Update you typed into",
    context: news,
    parts: [steer(null), reply],
    row: "chain",
    reports: 0,
  },
  {
    turn: "an Update another agent wrote into",
    context: news,
    parts: [steer(AgentMessage.make({ sender: "Build" })), reply],
    row: "record",
    reports: 1,
  },
  {
    turn: "an Update that carries on what you typed",
    context: lostMessage(null),
    parts: [reply],
    row: "reply",
    reports: 0,
  },
  {
    turn: "an Update that carries on what an agent wrote",
    context: lostMessage("Build"),
    parts: [reply],
    row: "record",
    reports: 1,
  },
  {
    turn: "your answer to a Decision",
    context: answered,
    parts: [reply],
    row: "record",
    reports: 0,
  },
  { turn: "an answer with no reply", context: answered, parts: [], row: "record", reports: 0 },
])("shows $turn as a $row with $reports Reports", ({ context, parts, row, reports }) => {
  const turn: Turn = {
    id: "turn",
    message: "",
    images: [],
    feedback: [],
    context,
    parts,
    sentAt: at,
    ended: { at, ending: TurnDone.make({}) },
  }

  const [shown] = transcriptRows([[turn]], isLead(lead) ? lead : null, new Set(), () => false)

  expect(shown).toHaveProperty(row === "record" ? "background.0.chain" : row)
  expect(recordOf([turn])?.reports ?? []).toHaveLength(reports)
})
