// @vitest-environment happy-dom
import {
  Issue,
  IssueInProgress,
  IssueNeedsYou,
  IssuePlan,
  type IssueStanding,
  type NeedsYouIssue,
  SteerPart,
  TextPart,
  Thread,
  ToolCallPart,
  TurnDone,
} from "@glass/contracts"
import { screen, waitFor, within } from "@testing-library/react"
import { DateTime, Effect, Schema, Struct, SubscriptionRef } from "effect"
import { afterEach, expect, it, vi } from "vite-plus/test"
import { seedIssues, seedThreads, seedTranscript } from "../../test/testBackend"
import { needsYouIssue, threadFields, turnEvents } from "../../test/thread"
import { mount } from "../../test/threadApp"
import { readPlanAnswer } from "./planAnswer"

afterEach(() => vi.unstubAllGlobals())

const lead = new Thread({
  ...threadFields,
  id: "lead-1",
  name: "Server",
  lead: { mark: "compass", color: "violet" },
})

const plan = IssuePlan.make({
  answer: "Save failed webhooks to a queue and retry them with backoff.",
  figures: [
    {
      mermaid: "flowchart LR\n  A[Webhook fails] --> B[Saved to queue] --> C[Retried]",
      caption: "What happens to a failed webhook",
    },
  ],
  questions: [
    {
      ask: "How should a failed webhook retry?",
      lean: "I'd use a queue, because Glass restarts often.",
      options: [
        {
          label: "Retry inline",
          current: true,
          tradeoffs: [
            { quality: "Survives a restart", level: "Low", because: "a restart loses retries" },
          ],
        },
        {
          label: "Retry from a queue",
          recommended: true,
          tradeoffs: [
            { quality: "Survives a restart", level: "High", because: "retries are saved" },
          ],
        },
      ],
    },
    {
      ask: "When should it give up?",
      lean: "I'd stop after a day.",
      skippable: true,
      options: [{ label: "Never" }, { label: "After a day", recommended: true }],
    },
  ],
  ownChoices: ["Retries keep the order the webhooks arrived in."],
})

const asked = IssueNeedsYou.make({ what: "Choose how failed webhooks retry", plan })

const issue = (standing: IssueStanding) =>
  new Issue({
    leadId: lead.id,
    number: 5,
    title: "Retry failed webhooks",
    description: "Failed webhooks are lost today.",
    standing,
    pullRequests: [],
    changedAt: threadFields.createdAt,
  })

const stand = (toolCallId: string, standing: IssueStanding) =>
  ToolCallPart.make({
    toolCallId,
    name: "say_where_issue_stands",
    inputSummary: "",
    input: "{}",
    output: Schema.encodeSync(Schema.fromJsonString(Schema.Struct({ issue: Issue })))({
      issue: issue(standing),
    }),
    status: "done",
    parentToolCallId: null,
  })

const standCall = stand("stand", asked)

const minutes = (count: number) => DateTime.add(threadFields.createdAt, { minutes: count })

const transcriptOf = (call: typeof standCall) =>
  turnEvents({
    id: "turn-1",
    message: "Make failed webhooks retry.",
    context: null,
    sentAt: threadFields.createdAt,
    ended: { at: DateTime.add(threadFields.createdAt, { minutes: 1 }), ending: TurnDone.make({}) },
    parts: [call, TextPart.make({ text: "Here's the plan." })],
  })

const transcript = transcriptOf(standCall)

const answering = (messages: string[], standing: IssueStanding = asked) => ({
  seed: Effect.all([
    seedThreads([lead]),
    seedIssues([issue(standing)]),
    seedTranscript(lead.id, transcriptOf(stand("stand", standing))),
  ]),
  handlers: {
    AnswerIssue: ({ leadId, message }: { leadId: string; message: string }) =>
      Effect.sync(() => {
        messages.push(`${leadId} ${message}`)
      }),
  },
})

it("answers a plan's questions together, with the user's words and the default they skipped", async () => {
  const messages: string[] = []
  const { user } = mount(answering(messages), `/threads/${lead.id}`)

  const card = within(await screen.findByRole("article", { name: "Plan for Issue 5" }))
  expect(card.getByText(asked.what)).toBeTruthy()
  expect(card.getByText(plan.answer)).toBeTruthy()
  expect(card.getByText("What happens to a failed webhook")).toBeTruthy()
  expect(card.getByText("retries are saved")).toBeTruthy()

  const retry = within(card.getByRole("radiogroup", { name: /How should a failed webhook retry/ }))
  const [first, second] = retry.getAllByRole("radio")
  expect(first).toBe(retry.getByRole("radio", { name: /Retry from a queue.*Recommended/ }))
  expect(second).toBe(retry.getByRole("radio", { name: /Retry inline.*As it is today/ }))
  expect(retry.queryByRole("radio", { checked: true })).toBeNull()

  await user.click(card.getByRole("button", { name: "What I'd settle myself" }))
  expect(await card.findByText("Retries keep the order the webhooks arrived in.")).toBeTruthy()

  expect(await card.findByRole("button", { name: "Send answers" })).toHaveProperty("disabled", true)
  expect(card.getByText("Question 1 needs your pick")).toBeTruthy()

  await user.type(card.getByRole("textbox", { name: "Anything to add?" }), "Cap it at five")
  await user.click(card.getByText("Retry inline"))
  expect(card.getByText("1 of 2 picked · 1 default")).toBeTruthy()

  await user.click(card.getByRole("button", { name: "Send answers" }))
  await waitFor(() =>
    expect(messages).toEqual([
      [
        "lead-1 For Issue 5:",
        "- How should a failed webhook retry? Retry inline",
        "- When should it give up? After a day (your default)",
        "",
        "Cap it at five",
      ].join("\n"),
    ]),
  )
  await waitFor(() => expect(card.queryByRole("radio", { checked: true })).toBeNull())
})

it("shows no fold on a plan without the Lead's own choices, which the user can still answer", async () => {
  const messages: string[] = []
  const standing = IssueNeedsYou.make({ ...asked, plan: Struct.omit(plan, ["ownChoices"]) })
  const { user } = mount(answering(messages, standing), `/threads/${lead.id}`)

  const card = within(await screen.findByRole("article", { name: "Plan for Issue 5" }))
  const send = await card.findByRole("button", { name: "Send answers" })
  expect(card.queryByRole("button", { name: "What I'd settle myself" })).toBeNull()

  await user.click(card.getByText("Retry inline"))
  await user.click(send)
  await waitFor(() => expect(messages).toHaveLength(1))
})

it("keeps the Lead's own choices open when the plan becomes answerable", async () => {
  const needsYou = Effect.runSync(SubscriptionRef.make<ReadonlyArray<NeedsYouIssue>>([]))
  const { seed } = answering([])

  const { user } = mount(
    { seed, handlers: { WatchNeedsYou: () => SubscriptionRef.changes(needsYou) } },
    `/threads/${lead.id}`,
  )

  const card = within(await screen.findByRole("article", { name: "Plan for Issue 5" }))
  await user.click(card.getByRole("button", { name: "What I'd settle myself" }))
  await card.findByText("Retries keep the order the webhooks arrived in.")
  expect(card.queryByRole("button", { name: "Send answers" })).toBeNull()

  Effect.runSync(SubscriptionRef.set(needsYou, [needsYouIssue(lead, issue(asked), asked)]))
  await card.findByRole("button", { name: "Send answers" })
  expect(card.getByText("Retries keep the order the webhooks arrived in.")).toBeTruthy()
})

it("sends the user from Needs you to the plan's card, the one place to answer it", async () => {
  const { user } = mount(answering([]), `/threads/${lead.id}`)

  const card = await screen.findByRole("article", { name: "Plan for Issue 5" })
  const dock = within(await screen.findByRole("region", { name: "Lead requests" }))
  expect(dock.getByText(asked.what)).toBeTruthy()
  expect(dock.queryByRole("textbox")).toBeNull()
  expect(dock.queryByRole("radio")).toBeNull()

  await user.click(dock.getByRole("button", { name: "Go to plan" }))
  await waitFor(() => expect(document.activeElement).toBe(card))
})

it("loads earlier Turns until it reaches the plan the user goes to", async () => {
  vi.stubGlobal("IntersectionObserver", undefined)

  const later = Array.from({ length: 25 }, (_, index) => {
    const sentAt = DateTime.add(threadFields.createdAt, { minutes: 2 + index })

    return turnEvents({
      id: `later-${index}`,
      message: `Question ${index}`,
      context: null,
      sentAt,
      ended: { at: sentAt, ending: TurnDone.make({}) },
      parts: [TextPart.make({ text: "Answer." })],
    })
  }).flat()

  const { user } = mount(
    {
      seed: Effect.all([
        seedThreads([lead]),
        seedIssues([issue(asked)]),
        seedTranscript(lead.id, [...transcript, ...later]),
      ]),
    },
    `/threads/${lead.id}`,
  )

  const goToPlan = await screen.findByRole("button", { name: "Go to plan" })
  await screen.findByRole("button", { name: "Show earlier Turns" })
  expect(screen.queryByRole("article", { name: "Plan for Issue 5" })).toBeNull()

  await user.click(goToPlan)
  const card = await screen.findByRole("article", { name: "Plan for Issue 5" })
  await waitFor(() => expect(document.activeElement).toBe(card))
})

it("replies to a plan in words before the user has picked what it needs", async () => {
  const messages: string[] = []
  const { user } = mount(answering(messages), `/threads/${lead.id}`)

  const card = within(await screen.findByRole("article", { name: "Plan for Issue 5" }))
  await card.findByRole("textbox")
  await user.click(card.getByRole("radio", { name: /Never/ }))
  await user.type(card.getByRole("textbox", { name: "Anything to add?" }), "What about a cron?")
  await user.click(card.getByRole("button", { name: "Just reply" }))

  await waitFor(() =>
    expect(messages).toEqual([
      "lead-1 For Issue 5:\n- When should it give up? Never\n\nWhat about a cron?",
    ]),
  )
})

it("shows what the user answered on a plan whose Issue moved on", async () => {
  const reply = turnEvents({
    id: "turn-2",
    message: [
      "For Issue 5:",
      "- How should a failed webhook retry? Retry inline",
      "- When should it give up? After a day (your default)",
      "",
      "Cap it at five",
    ].join("\n"),
    context: null,
    sentAt: DateTime.add(threadFields.createdAt, { minutes: 2 }),
    ended: { at: DateTime.add(threadFields.createdAt, { minutes: 3 }), ending: TurnDone.make({}) },
    parts: [],
  })

  const { user } = mount(
    {
      seed: Effect.all([
        seedThreads([lead]),
        seedIssues([issue(IssueInProgress.make({}))]),
        seedTranscript(lead.id, [...transcript, ...reply]),
      ]),
    },
    `/threads/${lead.id}`,
  )

  expect(await screen.findByText("You answered")).toBeTruthy()
  expect(screen.getByText("Retry inline, After a day (default)")).toBeTruthy()
  expect(screen.getByText("Answered the plan for Issue 5")).toBeTruthy()
  expect(screen.getByText("Cap it at five")).toBeTruthy()
  expect(screen.queryByText(/For Issue 5:/)).toBeNull()
  expect(screen.getByRole("button", { name: "Turn 2: Cap it at five" })).toBeTruthy()
  await user.click(screen.getByRole("button", { name: "Show plan" }))

  const card = within(await screen.findByRole("article", { name: "Plan for Issue 5" }))
  expect(card.getByRole("radio", { name: /Retry inline/, checked: true })).toBeTruthy()
  expect(card.getByText("Cap it at five")).toBeTruthy()
  await user.click(card.getByRole("radio", { name: /Retry from a queue/ }))
  expect(card.getByRole("radio", { name: /Retry inline/, checked: true })).toBeTruthy()
})

it("shows an answer the user steered into the Turn that asked", async () => {
  mount(
    {
      seed: Effect.all([
        seedThreads([lead]),
        seedIssues([issue(IssueInProgress.make({}))]),
        seedTranscript(
          lead.id,
          turnEvents({
            id: "turn-1",
            message: "Make failed webhooks retry.",
            context: null,
            sentAt: threadFields.createdAt,
            ended: { at: threadFields.createdAt, ending: TurnDone.make({}) },
            parts: [
              standCall,
              SteerPart.make({
                message:
                  "For Issue 5:\n- How should a failed webhook retry? Retry inline\n- When should it give up? Never",
                images: [],
                context: null,
              }),
            ],
          }),
        ),
      ]),
    },
    `/threads/${lead.id}`,
  )

  expect(await screen.findByText("Retry inline, Never")).toBeTruthy()
  expect(screen.getByText("Steered · Answered the plan for Issue 5")).toBeTruthy()
  expect(screen.queryByText(/For Issue 5:/)).toBeNull()
})

it("folds a plan once its Issue moved on, and unfolds it on request", async () => {
  const { user } = mount(
    {
      seed: Effect.all([
        seedThreads([lead]),
        seedIssues([issue(IssueInProgress.make({}))]),
        seedTranscript(lead.id, transcript),
      ]),
    },
    `/threads/${lead.id}`,
  )

  await user.click(await screen.findByRole("button", { name: "Show plan" }))

  const card = within(await screen.findByRole("article", { name: "Plan for Issue 5" }))
  expect(card.getByText(plan.answer)).toBeTruthy()
  expect(card.getByText("No longer asking")).toBeTruthy()
  expect(card.queryByRole("textbox")).toBeNull()

  await user.click(card.getByRole("button", { name: "Fold" }))
  await waitFor(() =>
    expect(screen.queryByRole("article", { name: "Plan for Issue 5" })).toBeNull(),
  )
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Show plan" }))
})

it("keeps only the latest card asking when the Lead asks again with the same plan", async () => {
  const again = turnEvents({
    id: "turn-2",
    message: "Ask me again.",
    context: null,
    sentAt: DateTime.add(threadFields.createdAt, { minutes: 2 }),
    ended: { at: DateTime.add(threadFields.createdAt, { minutes: 3 }), ending: TurnDone.make({}) },
    parts: [
      ToolCallPart.make({
        ...standCall,
        toolCallId: "stand-again",
      }),
    ],
  })

  mount(
    {
      seed: Effect.all([
        seedThreads([lead]),
        seedIssues([issue(asked)]),
        seedTranscript(lead.id, [...transcript, ...again]),
      ]),
    },
    `/threads/${lead.id}`,
  )

  await screen.findByRole("article", { name: "Plan for Issue 5" })
  expect(screen.getAllByRole("article", { name: "Plan for Issue 5" })).toHaveLength(1)
  expect(screen.getByRole("button", { name: "Show plan" })).toBeTruthy()
})

it("refuses a plan whose questions are inconsistent or all skippable", () => {
  const decode = Schema.decodeUnknownSync(IssuePlan)
  const [retry, giveUp] = plan.questions
  const [inline, queue] = retry!.options

  const asking = (options: ReadonlyArray<unknown>) =>
    decode({ ...plan, questions: [{ ...retry, options }] })

  expect(() => asking([inline, { label: "Retry later" }])).toThrow("Mark exactly one option")
  expect(() =>
    asking([
      queue,
      {
        ...inline,
        tradeoffs: [{ quality: "Small change", level: "High", because: "one small PR" }],
      },
    ]),
  ).toThrow("Rate the same qualities")
  expect(() => decode({ ...plan, questions: [giveUp] })).toThrow("Leave at least one question")
  expect(() => decode(plan)).not.toThrow()
})

it("shows a reply to a plan in the user's own words, without its heading", async () => {
  const reply = turnEvents({
    id: "turn-2",
    message: "For Issue 5: What about a cron?",
    context: null,
    sentAt: DateTime.add(threadFields.createdAt, { minutes: 2 }),
    ended: { at: DateTime.add(threadFields.createdAt, { minutes: 3 }), ending: TurnDone.make({}) },
    parts: [],
  })

  mount(
    {
      seed: Effect.all([
        seedThreads([lead]),
        seedIssues([issue(IssueInProgress.make({}))]),
        seedTranscript(lead.id, [...transcript, ...reply]),
      ]),
    },
    `/threads/${lead.id}`,
  )

  expect(await screen.findByText("Replied to the plan for Issue 5")).toBeTruthy()
  expect(screen.getByText("What about a cron?")).toBeTruthy()
  expect(screen.getByText("You replied")).toBeTruthy()
})

it("labels only the message that answered the plan, not the same words sent to a question without one", async () => {
  const turns = [
    ["Retry failed webhooks.", [stand("first", IssueNeedsYou.make({ what: "Is it urgent?" }))]],
    ["For Issue 5: Yes", [standCall]],
    ["For Issue 5: Yes", []],
    ["Go with the queue.", [stand("question", IssueNeedsYou.make({ what: "Which server?" }))]],
    ["For Issue 5: Staging", []],
  ] as const

  mount(
    {
      seed: Effect.all([
        seedThreads([lead]),
        seedIssues([issue(IssueInProgress.make({}))]),
        seedTranscript(
          lead.id,
          turns.flatMap(([message, parts], index) =>
            turnEvents({
              id: `turn-${index}`,
              message,
              context: null,
              sentAt: minutes(index),
              ended: { at: minutes(index), ending: TurnDone.make({}) },
              parts,
            }),
          ),
        ),
      ]),
    },
    `/threads/${lead.id}`,
  )

  expect(await screen.findByText("For Issue 5: Staging")).toBeTruthy()
  expect(screen.getAllByText("For Issue 5: Yes")).toHaveLength(1)
  expect(screen.getAllByText("Replied to the plan for Issue 5")).toHaveLength(1)
  expect(screen.getByRole("button", { name: "Turn 2: For Issue 5: Yes" })).toBeTruthy()
  expect(screen.getByRole("button", { name: "Turn 3: Yes" })).toBeTruthy()
})

it("keeps every line of an answer that doesn't match the plan's questions", () => {
  const lines = "- How should a failed webhook retry? Retry inline\nKeep the logs too"

  expect(readPlanAnswer(5, plan, `For Issue 5:\n${lines}`)).toMatchObject({
    picks: [],
    added: lines,
  })
})
