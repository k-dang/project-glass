// @vitest-environment happy-dom
import {
  Issue,
  IssueInProgress,
  IssueNeedsYou,
  IssuePlan,
  type IssueStanding,
  TextPart,
  Thread,
  ToolCallPart,
  TurnDone,
} from "@glass/contracts"
import { screen, waitFor, within } from "@testing-library/react"
import { DateTime, Effect, Schema } from "effect"
import { expect, it } from "vite-plus/test"
import { seedIssues, seedThreads, seedTranscript } from "../../test/testBackend"
import { threadFields, turnEvents } from "../../test/thread"
import { mount } from "../../test/threadApp"

const lead = new Thread({
  ...threadFields,
  id: "lead-1",
  name: "Server",
  lead: { mark: "compass" },
})

const plan = IssuePlan.make({
  answer: "Save failed webhooks to a queue and retry them with backoff.",
  figures: [
    {
      mermaid: "flowchart LR\n  A[Webhook fails] --> B[Saved to queue] --> C[Retried]",
      caption: "What happens to a failed webhook",
    },
  ],
  options: [
    {
      label: "Retry inline",
      why: "One small PR, but a restart loses retries.",
      tradeoffs: [{ quality: "Survives a restart", score: 1 }],
    },
    {
      label: "Retry from a queue",
      why: "Survives a restart, in two PRs.",
      recommended: true,
      tradeoffs: [{ quality: "Survives a restart", score: 5 }],
    },
  ],
  details: [{ title: "What the Thread will do", markdown: "1. Add a `webhook_retry` table." }],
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

const standCall = ToolCallPart.make({
  toolCallId: "stand",
  name: "say_where_issue_stands",
  inputSummary: "",
  input: "{}",
  output: Schema.encodeSync(Schema.fromJsonString(Schema.Struct({ issue: Issue })))({
    issue: issue(asked),
  }),
  status: "done",
  parentToolCallId: null,
})

const transcript = turnEvents({
  id: "turn-1",
  message: "Make failed webhooks retry.",
  context: null,
  sentAt: threadFields.createdAt,
  ended: { at: DateTime.add(threadFields.createdAt, { minutes: 1 }), ending: TurnDone.make({}) },
  parts: [standCall, TextPart.make({ text: "Here's the plan." })],
})

it("shows a Lead's plan as a card in its chat, answered with the option the user picks", async () => {
  const messages: string[] = []

  const { user } = mount(
    {
      seed: Effect.all([
        seedThreads([lead]),
        seedIssues([issue(asked)]),
        seedTranscript(lead.id, transcript),
      ]),
      handlers: {
        SendMessage: ({ threadId, message }) =>
          Effect.sync(() => {
            messages.push(`${threadId} ${message}`)
          }),
      },
    },
    `/threads/${lead.id}`,
  )

  const card = within(await screen.findByRole("article", { name: "Plan for Issue 5" }))
  expect(card.getByText(plan.answer)).toBeTruthy()
  expect(card.getByText("What happens to a failed webhook")).toBeTruthy()
  expect(card.getByText("Recommended")).toBeTruthy()

  const options = within(card.getByRole("list", { name: "Options" })).getAllByRole("listitem")
  expect(options.map((option) => option.textContent)).toEqual([
    expect.stringMatching(/^Retry from a queueRecommended/),
    expect.stringMatching(/^Retry inline/),
  ])

  await user.click(card.getByRole("button", { name: "What the Thread will do" }))
  expect(await card.findByText("webhook_retry")).toBeTruthy()

  const dock = within(screen.getByRole("region", { name: "Lead requests" }))
  await user.type(card.getByRole("textbox", { name: "Or answer in your own words" }), "Cap it")
  expect(dock.getByRole("textbox", { name: "Or answer in your own words" })).toHaveProperty(
    "value",
    "Cap it",
  )

  await user.click(card.getByRole("button", { name: "Retry from a queue" }))
  await waitFor(() => expect(messages).toEqual(["lead-1 For Issue 5, go with Retry from a queue."]))

  expect((await dock.findByRole("status")).textContent).toBe("Sent Retry from a queue to Server")
  expect(dock.queryByRole("button", { name: "Retry inline" })).toBeNull()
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
  expect(card.queryByRole("button", { name: "Retry from a queue" })).toBeNull()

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

it("refuses a plan without exactly one recommended option or with mismatched tradeoffs", () => {
  const decode = Schema.decodeUnknownSync(IssuePlan)
  const [inline, queue] = plan.options

  expect(() => decode({ ...plan, options: [inline, { ...inline, label: "Retry later" }] })).toThrow(
    "Mark exactly one option as recommended",
  )
  expect(() =>
    decode({
      ...plan,
      options: [queue, { ...inline, tradeoffs: [{ quality: "Small change", score: 5 }] }],
    }),
  ).toThrow("Score the same qualities")
  expect(() => decode(plan)).not.toThrow()
})
