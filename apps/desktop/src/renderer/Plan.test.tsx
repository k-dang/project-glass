// @vitest-environment happy-dom
import {
  Issue,
  IssueInProgress,
  IssueNeedsYou,
  IssuePlan,
  PlanPresented,
  PRESENT_PLAN_TOOL,
  type IssueStanding,
  StandingWorking,
  TextPart,
  Thread,
  ToolCallPart,
  TurnDone,
} from "@glass/contracts"
import { screen, waitFor, within } from "@testing-library/react"
import { DateTime, Effect, Schema, Stream, SubscriptionRef } from "effect"
import { expect, it } from "vite-plus/test"
import { seedIssues, seedThreads, seedTranscript } from "../../test/testBackend"
import { needsYouIssue, standingOf, threadFields, turnEvents } from "../../test/thread"
import { mount } from "../../test/threadApp"

const lead = new Thread({
  ...threadFields,
  id: "lead-1",
  name: "Server",
  lead: { mark: "compass", color: "violet" },
})

const planner = new Thread({
  ...threadFields,
  id: "planner-1",
  name: "Plan webhook retries",
  startedBy: lead.id,
  issue: 5,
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

const presentedAs = (shown: IssuePlan, minutes: number) =>
  IssueNeedsYou.make({
    what: shown.answer,
    presented: {
      threadId: planner.id,
      doc: "webhook-retries",
      plan: shown,
      presentedAt: DateTime.add(threadFields.createdAt, { minutes }),
    },
  })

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

const encodePresented = Schema.encodeSync(Schema.fromJsonString(PlanPresented))

const presenting = (standing: IssueStanding, minutes: number) =>
  turnEvents({
    id: `turn-${minutes}`,
    message: "Plan webhook retries.",
    context: null,
    sentAt: DateTime.add(threadFields.createdAt, { minutes }),
    ended: {
      at: DateTime.add(threadFields.createdAt, { minutes: minutes + 1 }),
      ending: TurnDone.make({}),
    },
    parts: [
      ToolCallPart.make({
        toolCallId: `present-${minutes}`,
        name: PRESENT_PLAN_TOOL,
        inputSummary: "",
        input: "{}",
        output: encodePresented({ issue: issue(standing) }),
        status: "done",
        parentToolCallId: null,
      }),
      TextPart.make({ text: "The plan is ready." }),
    ],
  })

const asked = presentedAs(plan, 0)

const seeded = (standing: IssueStanding, turns = presenting(asked, 0)) =>
  Effect.all([
    seedThreads([lead, planner]),
    seedIssues([issue(standing)]),
    seedTranscript(planner.id, turns),
  ])

const planView = async () =>
  within(await screen.findByRole("article", { name: "Plan for Issue 5" }))

const openFromNeedsYou = async (user: ReturnType<typeof mount>["user"]) => {
  const dock = within(await screen.findByRole("region", { name: "Lead requests" }))
  expect(dock.queryByRole("textbox")).toBeNull()
  await user.click(await dock.findByRole("button", { name: "Open plan" }))

  return planView()
}

it("shows a plan beside the chat of the Thread that wrote it, and sends its approval to the Lead", async () => {
  const messages: Array<string> = []
  const chatted: Array<string> = []

  const { user } = mount(
    {
      seed: seeded(asked),
      handlers: {
        AnswerIssue: ({ leadId, message }) =>
          Effect.sync(() => void messages.push(`${leadId} ${message}`)),
        SendMessage: ({ threadId, message }) =>
          Effect.sync(() => void chatted.push(`${threadId} ${message}`)),
      },
    },
    `/threads/${lead.id}`,
  )

  const view = await openFromNeedsYou(user)
  expect(view.getByText(plan.answer)).toBeTruthy()
  expect(view.getByText("What happens to a failed webhook")).toBeTruthy()

  const retry = within(view.getByRole("radiogroup", { name: /How should a failed webhook retry/ }))
  const [first, second] = retry.getAllByRole("radio")
  expect(first).toBe(retry.getByRole("radio", { name: /Retry from a queue.*Recommended/ }))
  expect(second).toBe(retry.getByRole("radio", { name: /Retry inline.*As it is today/ }))

  await user.click(view.getByRole("button", { name: "What I'd settle myself" }))
  expect(await view.findByText("Retries keep the order the webhooks arrived in.")).toBeTruthy()

  const dialog = within(screen.getByRole("dialog"))
  await user.type(dialog.getByRole("textbox", { name: "Message" }), "Why a queue?{Enter}")
  await waitFor(() => expect(chatted).toEqual(["planner-1 Why a queue?"]))
  expect(messages).toEqual([])
})

it("approves once the questions that need a pick have one, and closes", async () => {
  const messages: Array<string> = []

  const { user } = mount(
    {
      seed: seeded(asked),
      handlers: {
        AnswerIssue: ({ leadId, message }) =>
          Effect.sync(() => void messages.push(`${leadId} ${message}`)),
      },
    },
    `/threads/${lead.id}`,
  )

  const view = await openFromNeedsYou(user)
  expect(view.getByText("Question 1 needs your pick")).toBeTruthy()
  const approve = view.getByRole("button", { name: "Approve and build" })
  expect(approve).toHaveProperty("disabled", true)

  await user.click(view.getByText("Retry inline"))
  expect(view.getByText("1 of 2 picked · 1 default")).toBeTruthy()
  await user.click(approve)

  await waitFor(() =>
    expect(messages).toEqual([
      [
        "lead-1 For Issue 5, I approve the plan in the Doc webhook-retries:",
        "- How should a failed webhook retry? Retry inline",
        "- When should it give up? After a day (the plan's default)",
      ].join("\n"),
    ]),
  )
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
})

it("marks what a revision changed and asks those questions again", async () => {
  const [retry, giveUp] = plan.questions

  const revised = IssuePlan.make({
    ...plan,
    questions: [
      retry!,
      {
        ...giveUp!,
        options: [{ label: "Never", recommended: true }, { label: "After a day" }],
      },
    ],
  })

  const revision = presentedAs(revised, 2)
  const reasons = Effect.runSync(SubscriptionRef.make(asked))

  const { user } = mount(
    {
      seed: seeded(asked, [...presenting(asked, 0), ...presenting(revision, 2)]),
      handlers: {
        WatchNeedsYou: () =>
          SubscriptionRef.changes(reasons).pipe(
            Stream.map((reason) => [needsYouIssue(lead, issue(reason), reason)]),
          ),
      },
    },
    `/threads/${lead.id}`,
  )

  const view = await openFromNeedsYou(user)
  expect(view.queryByText("Changed")).toBeNull()
  await user.click(view.getByText("Retry inline"))
  await user.click(view.getByText("After a day"))

  Effect.runSync(SubscriptionRef.set(reasons, revision))

  expect(await view.findByText("Changed")).toBeTruthy()
  expect(view.getByText(/^Revised/)).toBeTruthy()
  expect(view.getByRole("radio", { name: /Retry inline/, checked: true })).toBeTruthy()
  expect(view.getAllByRole("radio", { checked: true })).toHaveLength(1)
})

it("waits with approval while the Thread is still working on the plan", async () => {
  const { user } = mount(
    {
      seed: seeded(asked),
      handlers: {
        WatchThreadStandings: () => Stream.make([standingOf(planner, StandingWorking.make({}))]),
      },
    },
    `/threads/${lead.id}`,
  )

  const view = await openFromNeedsYou(user)
  await user.click(view.getByText("Retry inline"))
  expect(await view.findByText("The Thread is still working on it")).toBeTruthy()
  expect(view.getByRole("button", { name: "Approve and build" })).toHaveProperty("disabled", true)
})

it("opens an answered plan again from the chat of the Thread that wrote it", async () => {
  const { user } = mount({ seed: seeded(IssueInProgress.make({})) }, `/threads/${planner.id}`)

  await user.click(await screen.findByRole("button", { name: "Open plan" }))

  const view = await planView()
  expect(view.getByText(plan.answer)).toBeTruthy()
  expect(view.getByText("No longer asking")).toBeTruthy()
  expect(view.queryByRole("button", { name: "Approve and build" })).toBeNull()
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
