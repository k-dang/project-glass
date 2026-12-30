// @vitest-environment happy-dom
import {
  LeadThread,
  LeadThreadNeedsYou,
  LeadThreadOpen,
  Plan,
  PresentedPlan,
  PRESENT_PLAN_TOOL,
  type LeadThreadStanding,
  StandingWorking,
  TextPart,
  Thread,
  ToolCallPart,
  TurnDone,
} from "@glass/contracts"
import { screen, waitFor, within } from "@testing-library/react"
import { DateTime, Effect, Schema, Stream, SubscriptionRef } from "effect"
import { expect, it } from "vite-plus/test"
import { seedLeadThreads, seedThreads, seedTranscript } from "../../test/testBackend"
import {
  asksUser,
  needsYouLeadThread,
  standingOf,
  threadFields,
  turnEvents,
} from "../../test/thread"
import { shownVisualization } from "../../test/visualization"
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
})

const plan = Plan.make({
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

const presented = {
  planDoc: "webhook-retries",
  decision: plan,
  askedAt: threadFields.createdAt,
}

const asked = LeadThreadNeedsYou.make(presented)

const leadThread = (standing: LeadThreadStanding, { id, name }: Thread = planner) =>
  new LeadThread({
    id,
    leadId: lead.id,
    name,
    unstarted: null,
    standing,
    changedAt: threadFields.createdAt,
  })

const encodePresented = Schema.encodeSync(Schema.fromJsonString(PresentedPlan))

const presenting = turnEvents({
  id: "turn-1",
  message: "Plan webhook retries.",
  context: null,
  sentAt: threadFields.createdAt,
  ended: {
    at: DateTime.add(threadFields.createdAt, { minutes: 1 }),
    ending: TurnDone.make({}),
  },
  parts: [
    ToolCallPart.make({
      toolCallId: "present-1",
      name: PRESENT_PLAN_TOOL,
      inputSummary: "",
      input: "{}",
      output: encodePresented({ threadId: planner.id, asked }),
      status: "done",
      parentToolCallId: null,
    }),
    TextPart.make({ text: "The plan is ready." }),
  ],
})

const seeded = (standing: LeadThreadStanding) =>
  Effect.all([
    seedThreads([lead, planner]),
    seedLeadThreads([leadThread(standing)]),
    seedTranscript(planner.id, presenting),
  ])

const planView = async () =>
  within(await screen.findByRole("article", { name: "Plan: Plan webhook retries" }))

const openFromNeedsYou = async (user: ReturnType<typeof mount>["user"]) => {
  const dock = within(await screen.findByRole("region", { name: "Lead requests" }))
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
        AnswerLeadThread: ({ threadId, message }) =>
          Effect.sync(() => void messages.push(`${threadId} ${message}`)),
        SendMessage: ({ threadId, message }) =>
          Effect.sync(() => void chatted.push(`${threadId} ${message}`)),
      },
    },
    `/threads/${lead.id}`,
  )

  const view = await openFromNeedsYou(user)
  expect(view.getByText(plan.answer!)).toBeTruthy()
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
        AnswerLeadThread: ({ threadId, message }) =>
          Effect.sync(() => void messages.push(`${threadId} ${message}`)),
      },
    },
    `/threads/${lead.id}`,
  )

  const view = await openFromNeedsYou(user)
  expect(view.getByText("Question 1 needs your answer")).toBeTruthy()
  const approve = view.getByRole("button", { name: "Approve and build" })
  expect(approve).toHaveProperty("disabled", true)

  await user.click(view.getByText("Retry inline"))
  const [ownWords] = view.getAllByRole("textbox", { name: "Or answer in your own words" })
  await user.type(ownWords!, "Keep the order")
  expect(view.getByText("1 of 2 answered · 1 default")).toBeTruthy()
  await user.click(approve)

  await waitFor(() =>
    expect(messages).toEqual([
      [
        "planner-1 I approve the plan in the Doc webhook-retries:",
        "- How should a failed webhook retry? Retry inline\n  Keep the order",
        "- When should it give up? After a day (the default)",
      ].join("\n"),
    ]),
  )
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
})

it("marks what a revision changed and asks those questions again", async () => {
  const [retry, giveUp] = plan.questions

  const revised = Plan.make({
    ...plan,
    questions: [
      retry!,
      {
        ...giveUp!,
        options: [{ label: "Never", recommended: true }, { label: "After a day" }],
      },
    ],
  })

  const revision = LeadThreadNeedsYou.make({
    ...presented,
    decision: revised,
    changed: [giveUp!.ask],
  })

  const reasons = Effect.runSync(SubscriptionRef.make(asked))

  const { user } = mount(
    {
      seed: seeded(asked),
      handlers: {
        WatchNeedsYou: () =>
          SubscriptionRef.changes(reasons).pipe(
            Stream.map((reason) => [needsYouLeadThread(lead, leadThread(reason), reason)]),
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

it("comes back to the Decision you had picked once its view closes", async () => {
  const pick = asksUser(
    "Which chart?",
    ["Lines", "Bars"],
    [{ mermaid: "graph LR; a-->b", caption: "Both charts" }],
  )

  const charter = new Thread({
    ...threadFields,
    id: "charter-1",
    name: "Name the chart",
    startedBy: lead.id,
  })

  const { user } = mount(
    {
      seed: Effect.all([
        seedThreads([lead, planner, charter]),
        seedLeadThreads([leadThread(pick, charter), leadThread(pick)]),
      ]),
    },
    `/threads/${lead.id}`,
  )

  const dock = within(await screen.findByRole("region", { name: "Lead requests" }))
  const picked = () => dock.queryByRole("link", { name: planner.name })

  if (picked() === null) await user.click(dock.getByRole("button", { name: "Next request" }))

  await user.click(dock.getByRole("button", { name: "Open" }))
  const dialog = within(await screen.findByRole("dialog"))
  const beside = within(await dialog.findByRole("region", { name: "Lead requests" }))
  expect(beside.getByText(charter.name)).toBeTruthy()

  await user.click(dialog.getByRole("button", { name: "Close" }))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(picked()).toBeTruthy()
})

it("lets a pick be taken back, leaving only the user's own words", async () => {
  const messages: Array<string> = []

  const { user } = mount(
    {
      seed: seeded(asksUser("Which chart?", ["Lines", "Bars"])),
      handlers: {
        AnswerLeadThread: ({ message }) => Effect.sync(() => void messages.push(message)),
      },
    },
    `/threads/${lead.id}`,
  )

  const dock = within(await screen.findByRole("region", { name: "Lead requests" }))
  await user.click(dock.getByText("Bars"))
  expect(dock.getByRole("radio", { name: "Bars", checked: true })).toBeTruthy()
  await user.type(dock.getByRole("textbox", { name: "Or answer in your own words" }), "Neither")
  await user.click(dock.getByText("Bars"))
  expect(dock.queryByRole("radio", { checked: true })).toBeNull()

  await user.click(dock.getByRole("button", { name: "Answer" }))
  await waitFor(() =>
    expect(messages).toEqual(['For "Plan webhook retries":\n- Which chart? Neither']),
  )
})

it("forgets an unsent answer once the Lead stops asking", async () => {
  const pick = asksUser("Which chart?", ["Lines", "Bars"])
  const asking = Effect.runSync(SubscriptionRef.make(true))

  const { user } = mount(
    {
      seed: seeded(pick),
      handlers: {
        WatchNeedsYou: () =>
          SubscriptionRef.changes(asking).pipe(
            Stream.map((asks) => (asks ? [needsYouLeadThread(lead, leadThread(pick), pick)] : [])),
          ),
      },
    },
    `/threads/${lead.id}`,
  )

  await user.click(await screen.findByRole("radio", { name: "Bars" }))
  Effect.runSync(SubscriptionRef.set(asking, false))
  await waitFor(() => expect(screen.queryByRole("radio")).toBeNull())
  Effect.runSync(SubscriptionRef.set(asking, true))

  expect(await screen.findByRole("radio", { name: "Bars", checked: false })).toBeTruthy()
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
  const { user } = mount({ seed: seeded(LeadThreadOpen.make({})) }, `/threads/${planner.id}`)

  await user.click(await screen.findByRole("button", { name: "Open plan" }))

  const view = await planView()
  expect(view.getByText(plan.answer!)).toBeTruthy()
  expect(view.getByText("No longer asking")).toBeTruthy()
  expect(view.queryByRole("button", { name: "Approve and build" })).toBeNull()
})

it("asks under the mockup it is about, and only there while that is open", async () => {
  const messages: Array<string> = []

  const pick = asksUser(
    "Which chart?",
    ["Lines", "Bars"],
    [{ visualization: "visualization-1", caption: "Both charts" }],
  )

  const { user } = mount(
    {
      seed: Effect.all([
        seedThreads([lead, planner]),
        seedLeadThreads([leadThread(pick)]),
        seedTranscript(
          lead.id,
          turnEvents({
            id: "turn-1",
            message: "Show me both.",
            context: null,
            sentAt: threadFields.createdAt,
            ended: { at: threadFields.createdAt, ending: TurnDone.make({}) },
            parts: [shownVisualization, TextPart.make({ text: "Which one?" })],
          }),
        ),
      ]),
      handlers: {
        AnswerLeadThread: ({ message }) => Effect.sync(() => void messages.push(message)),
      },
    },
    `/threads/${lead.id}`,
  )

  const dock = within(await screen.findByRole("region", { name: "Lead requests" }))
  expect(dock.getByText("Which chart?")).toBeTruthy()
  expect(dock.queryByRole("radio")).toBeNull()
  await user.click(await screen.findByRole("button", { name: "Expand Latency by week" }))

  const dialog = within(await screen.findByRole("dialog"))

  const view = within(
    await dialog.findByRole("article", { name: "Decision: Plan webhook retries" }),
  )

  expect(view.getByTitle("Both charts")).toBeTruthy()
  expect(dialog.queryByRole("region", { name: "Lead requests" })).toBeNull()
  expect(await dialog.findByRole("button", { name: "Latency by week" })).toBeTruthy()
  expect(dialog.queryByTitle("Latency by week")).toBeNull()

  await user.click(view.getByRole("radio", { name: "Bars" }))
  await user.click(view.getByRole("button", { name: "Answer" }))
  await waitFor(() =>
    expect(messages).toEqual(['For "Plan webhook retries":\n- Which chart? Bars']),
  )
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
})

it("refuses a plan whose questions are inconsistent or all skippable", () => {
  const decode = Schema.decodeUnknownSync(Plan)
  const [retry, giveUp] = plan.questions
  const [inline, queue] = retry!.options!

  const asking = (options: ReadonlyArray<unknown>) =>
    decode({ ...plan, questions: [{ ...retry, options }] })

  expect(() => asking([{ label: "Now" }, { label: "Later" }])).toThrow("mark one as recommended")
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
