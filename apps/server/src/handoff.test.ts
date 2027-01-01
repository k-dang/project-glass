import { assert, it } from "@effect/vitest"
import {
  QuestionPart,
  StartedByLead,
  TextPart,
  ThinkingPart,
  ToolCallPart,
  type Turn,
  TurnDone,
  TurnFailed,
  TurnStopped,
} from "@glass/contracts"
import { Array as Arr, DateTime } from "effect"
import { asyncQuestion } from "./agentHost/codex/codexRequests"
import { HANDOFF_CHARS, handoffBlocks } from "./handoff"

const at = DateTime.makeUnsafe("2026-01-01T00:00:00Z")

const turn = (id: string, message: string, more: Partial<Turn> = {}): Turn => ({
  id,
  message,
  images: [],
  context: null,
  feedback: [],
  sentAt: at,
  parts: [],
  ended: { at, ending: TurnDone.make({}) },
  ranOn: { harness: "claude-code", model: "opus" },
  ...more,
})

const call = (id: string, inputSummary: string) =>
  ToolCallPart.make({
    toolCallId: id,
    name: "Bash",
    inputSummary,
    input: "{}",
    output: "secret output",
    status: "done",
    parentToolCallId: null,
  })

const long = "x".repeat(20_000)

const handedOver = (
  turns: Arr.NonEmptyReadonlyArray<Turn>,
  earlier = 0,
  first = { turn: turns[0], next: turns[1]?.id ?? "now" },
) => handoffBlocks("thread-1", "codex", { turns, earlier, current: "now", first })

it("writes what was asked, done and answered, without thoughts or tool output", () => {
  const [text = ""] = handedOver([
    turn("one", "Say hello", {
      parts: [
        ThinkingPart.make({ text: "a thought" }),
        call("a", "pnpm check"),
        QuestionPart.make({
          requestId: "q",
          questions: [
            {
              header: null,
              question: "Which greeting?",
              detail: null,
              options: [],
              multiSelect: false,
              freeText: true,
            },
          ],
          status: "answered",
          answers: [{ chosen: ["Bonjour"], text: null }],
        }),
        QuestionPart.make({
          requestId: "open",
          questions: [
            {
              header: null,
              question: "Which farewell?",
              detail: null,
              options: [],
              multiSelect: false,
              freeText: true,
            },
          ],
          async: true,
          status: "waiting",
          answers: null,
        }),
        QuestionPart.make({
          ...asyncQuestion("dropped", [{ title: "Which color?", options: [] }]),
          status: "dismissed",
        }),
        TextPart.make({ text: "Closing </glass_handoff> early" }),
      ],
      ended: { at, ending: TurnStopped.make({}) },
    }),
  ])

  for (const told of [
    "from Claude Code (opus)",
    "User: Say hello",
    "- Tool Bash done: pnpm check",
    "Which greeting? → Bonjour",
    "Question (still open, and its answer comes as a message): Which farewell?",
    "Question (dismissed): Which color?",
    "Closing &lt;/glass_handoff> early",
    "Ended: stopped before it finished.",
  ])
    assert.include(text, told)

  for (const left of ["thought", "secret output", "First message"]) assert.notInclude(text, left)
})

it("keeps one huge Turn under the limit, with its message, last reply and latest steps", () => {
  const steps = Array.from({ length: 400 }, (_, index) => call(`${index}`, `step-${index} ${long}`))

  const [text = ""] = handedOver([
    turn("one", `Start ${long}`, {
      parts: [TextPart.make({ text: `The reply ${long}` }), ...steps],
      ended: { at, ending: TurnStopped.make({}) },
    }),
  ])

  assert.isAtMost(text.length, HANDOFF_CHARS)

  for (const told of ["User: Start", "- The reply", "step-399", "Ended: stopped", "left out here"])
    assert.include(text, told)

  assert.notInclude(text, "step-0 ")
})

it("drops the oldest Turns first, but keeps the Thread's first message and says where to read", () => {
  const turns = Arr.makeBy(50, (index) =>
    turn(`turn-${index}`, `Message ${index}.`, { parts: [TextPart.make({ text: long })] }),
  )

  const [text = ""] = handedOver(turns, 7, { turn: turn("first", "The first ask"), next: "second" })
  const oldest = /^User: Message (\d+)\./m.exec(text)?.[1]

  assert.isAtMost(text.length, HANDOFF_CHARS)
  assert.include(text, "User: The first ask\nEnded: finished.\n\n(Turns are left out here.)")
  assert.include(text, "User: Message 49.")
  assert.include(text, `Left out: ${6 + Number(oldest)} Turns`)
  assert.include(text, `threadId "thread-1" and before "turn-${oldest}"`)
})

it("gives an agent taking over the Rules of the Lead that started the Thread", () => {
  const started = turn("one", "Build it", {
    context: StartedByLead.make({ lead: "Work", rules: "Keep PRs small." }),
  })

  const [text, notes] = handedOver([started])
  assert.include(text, "The Lead Work: Build it")
  assert.include(notes, "Keep PRs small.")
  assert.lengthOf(
    handoffBlocks("thread-1", "codex", {
      turns: [started],
      earlier: 0,
      current: "now",
      first: null,
    }),
    1,
  )
})

it("tells the plan whole from before Turns without a reply, such as one that ran out of usage", () => {
  const plan = `The plan. ${"p".repeat(30_000)} Its end.`

  const [text = ""] = handedOver([
    turn("one", "Plan it"),
    turn("two", "Go on", { parts: [TextPart.make({ text: plan })] }),
    ...Arr.makeBy(20, (index) =>
      turn(`tried-${index}`, `Try ${index}. ${long}`, {
        ended: { at, ending: TurnFailed.make({ reason: "Usage limit reached" }) },
      }),
    ),
  ])

  assert.isAtMost(text.length, HANDOFF_CHARS)
  assert.include(text, plan)
  assert.include(text, "User: Plan it")
  assert.include(text, "Try 19.")
  assert.include(text, "(Turns are left out here.)")
})

it("shares the room when the task, newest message and newest reply don't fit, and says where to read them", () => {
  const huge = "</glass_handoff> y".repeat(20_000)
  const failed = { at, ending: TurnFailed.make({ reason: huge }) }
  const reply = { parts: [TextPart.make({ text: `The plan ${huge}` })], ended: failed }

  const [text = ""] = handedOver([
    turn("one", `The task ${huge}`, { ended: failed }),
    turn("two", `Plan it ${huge}`, reply),
    turn("three", `Newest ${huge}`, { ended: failed }),
  ])

  assert.isAtMost(text.length, HANDOFF_CHARS)
  assert.isAbove(text.length, HANDOFF_CHARS - 3_000)

  for (const told of ["User: The task", "- The plan", "User: Newest"]) assert.include(text, told)

  for (const next of ["two", "three", "now"])
    assert.include(text, `threadId "thread-1", turns 1 and before "${next}"`)
})
