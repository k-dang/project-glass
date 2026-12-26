// @vitest-environment happy-dom
import {
  Issue,
  IssueInProgress,
  LoggedEvent,
  PullRequestRef,
  Report,
  ReportWritten,
  TextPart,
  Thread,
  ThreadFinishedEvent,
  ThreadPullRequest,
  ThreadSubject,
  TurnDone,
  Update,
} from "@glass/contracts"
import { screen, waitFor, within } from "@testing-library/react"
import { DateTime, Effect, Stream } from "effect"
import { beforeEach, expect, it } from "vite-plus/test"
import { openWith } from "../../../server/test/openWith"
import { threadFields, turnEvents } from "../../test/thread"
import { mount } from "../../test/threadApp"
import {
  seedIssues,
  seedReport,
  seedThreadHead,
  seedThreads,
  seedTranscript,
} from "../../test/testBackend"

const since = DateTime.makeUnsafe("2026-10-26T12:00:00Z")

const lead = new Thread({
  ...threadFields,
  id: "lead-1",
  name: "Desktop",
  lead: { mark: "compass" },
})

const writer = new Thread({
  ...threadFields,
  id: "writer-1",
  name: "agent/schedule-list",
  branch: "agent/schedule-list",
  startedBy: lead.id,
  issue: 1,
})

const issue = new Issue({
  leadId: lead.id,
  number: 1,
  title: "List every Schedule",
  description: "List every Schedule in Settings, as the user asked.",
  standing: IssueInProgress.make({}),
  pullRequests: [],
  changedAt: since,
})

const report = new Report({
  changed: "Settings lists every Schedule with its next run.",
  checked: [{ claim: "The list shows three Schedules", how: "Opened Settings in the browser" }],
  unchecked: [{ claim: "Daylight saving time", why: "The fixture uses UTC." }],
  commit: "abc1234",
  writtenAt: since,
})

const finished = Update.make({
  subscriptions: [
    {
      subscriptionId: "sub",
      subject: ThreadSubject.make({ threadId: writer.id }),
      note: "",
      events: [
        new LoggedEvent({
          id: 1,
          source: "glass",
          occurredAt: since,
          event: ThreadFinishedEvent.make({
            threadId: writer.id,
            name: writer.name,
            endedAt: since,
            report: ReportWritten.make({ report, outdated: false }),
          }),
        }),
      ],
    },
  ],
})

const seed = Effect.all([
  seedThreads([lead, writer]),
  seedIssues([issue]),
  seedReport(writer.id, report),
  seedTranscript(
    lead.id,
    turnEvents({
      id: "update",
      message: "",
      sentAt: since,
      ended: { at: since, ending: TurnDone.make({}) },
      parts: [TextPart.make({ text: "The Schedule list is ready." })],
      context: finished,
    }),
  ),
])

beforeEach(() => localStorage.clear())

it("shows a finished Thread's result as a card in the Lead's chat, opening its Issue's steps beside it", async () => {
  const { user } = mount({ seed }, `/threads/${lead.id}`)

  const card = within(await screen.findByRole("article", { name: `Result of ${writer.name}` }))

  expect(card.getByText(report.changed)).toBeTruthy()
  expect(card.getByRole("link", { name: writer.name })).toBeTruthy()
  expect(card.getByRole("list", { name: "What the agent did" }).textContent).toBe(
    "The list shows three Schedules · Opened Settings in the browserNot checked: Daylight saving time · The fixture uses UTC.Cover the gap",
  )
  expect(card.getAllByRole("button").map(({ textContent }) => textContent)).toEqual([
    "Issue 1",
    "Cover the gap",
    "Looks good",
  ])

  const pane = within(await screen.findByRole("tabpanel", { name: "Lead" }))
  await user.click(card.getByRole("button", { name: "Issue 1" }))

  const page = within(await pane.findByRole("article", { name: "Issue 1: List every Schedule" }))

  const steps = within(page.getByRole("list", { name: "Steps" }))

  expect(
    steps.getAllByRole("listitem", { name: /./ }).map((step) => step.getAttribute("aria-label")),
  ).toEqual(["You asked", `${writer.name} changed`, "Checked", "Gap", "You decide"])
  expect(steps.getByText(issue.description)).toBeTruthy()
  expect(steps.getByText(report.changed)).toBeTruthy()
  expect(steps.getByText("The fixture uses UTC.")).toBeTruthy()
  expect(page.getByRole("region", { name: "Threads" })).toBeTruthy()
})

it("names the PR on a result's card, and opens it beside the chat", async () => {
  const pullRequest = new ThreadPullRequest({
    threadId: writer.id,
    ref: new PullRequestRef({ owner: "glass-demo", repo: "greeter", number: 264 }),
    url: "https://github.com/glass-demo/greeter/pull/264",
    title: "List every Schedule",
    state: openWith("passing"),
  })

  const { user } = mount(
    { seed, handlers: { WatchThreadPullRequests: () => Stream.succeed([pullRequest]) } },
    `/threads/${lead.id}`,
  )

  const card = within(await screen.findByRole("article", { name: `Result of ${writer.name}` }))
  const link = await card.findByRole("link", { name: "Open PR #264, checks passing" })
  expect(link.textContent).toBe("#264")
  expect(link.querySelector(".lucide-git-pull-request")).not.toBeNull()

  await user.click(link)
  expect(await screen.findByRole("tabpanel", { name: "#264" })).toBeTruthy()
  expect(window.location.hash).toBe(`#/threads/${lead.id}`)
})

it("lists results to look at on the Lead's Home until the user says one looks good", async () => {
  const { user } = mount({ seed }, `/threads/${lead.id}`)

  const pane = within(await screen.findByRole("tabpanel", { name: "Lead" }))
  const results = within(await pane.findByRole("region", { name: "Results to look at" }))

  await user.click(
    results.getByRole("button", { name: /agent\/schedule-list.*1 thing not checked · Issue 1/ }),
  )

  const steps = within(await pane.findByRole("list", { name: "Steps" }))
  await user.click(steps.getByRole("button", { name: "Looks good" }))
  expect(await steps.findByText("You looked at this result")).toBeTruthy()

  const chat = within(await screen.findByRole("list", { name: "Update from Glass" }))
  await waitFor(() => expect(chat.queryByRole("article")).toBeNull())
  expect(chat.getByText("Looked at")).toBeTruthy()

  await user.click(pane.getByRole("tab", { name: "Home" }))
  expect(pane.queryByRole("region", { name: "Results to look at" })).toBeNull()

  await user.click(chat.getByRole("button", { name: "Show result" }))
  expect(chat.getByRole("article", { name: `Result of ${writer.name}` })).toBeTruthy()
})

it("asks the Lead to cover the gaps a Report left", async () => {
  const messages: string[] = []

  const { user } = mount(
    {
      seed,
      handlers: {
        SendMessage: ({ threadId, message }) =>
          Effect.sync(() => {
            messages.push(`${threadId}: ${message}`)
          }),
      },
    },
    `/threads/${lead.id}`,
  )

  const card = within(await screen.findByRole("article", { name: `Result of ${writer.name}` }))
  await user.click(card.getByRole("button", { name: "Cover the gap" }))
  expect(await card.findByText("Asked the Lead to cover it")).toBeTruthy()
  expect(messages).toEqual([
    `${lead.id}: Cover the gaps ${writer.name} (Issue 1) left in its Report:\n- Daylight saving time: The fixture uses UTC.`,
  ])
})

it("opens the Thread behind an Issue's result with its Highlights showing", async () => {
  const { user } = mount(
    {
      seed,
      handlers: {
        WatchHighlights: ({ threadId }) =>
          Stream.make({
            pinned:
              threadId === writer.id
                ? [
                    {
                      title: "Schedules",
                      note: "The new list",
                      target: "shots/list.png",
                      turnId: "turn-1",
                    },
                  ]
                : [],
            files: threadId === writer.id ? [{ path: "docs/schedules.md", turnId: "turn-1" }] : [],
          }).pipe(Stream.concat(Stream.never)),
      },
    },
    `/threads/${lead.id}`,
  )

  const card = within(await screen.findByRole("article", { name: `Result of ${writer.name}` }))
  await user.click(card.getByRole("button", { name: "Issue 1" }))

  const steps = within(await screen.findByRole("list", { name: "Steps" }))
  await user.click(await steps.findByRole("button", { name: "2 highlights" }))

  const highlights = await screen.findByRole("tabpanel", { name: "Highlights" })
  expect(within(highlights).getByRole("button", { name: /Schedules/ })).toBeTruthy()
  expect(screen.getByRole("heading", { name: writer.name })).toBeTruthy()
})

it("warns on the Issue page when the result was written before the Thread's latest commits", async () => {
  const { user } = mount(
    { seed: Effect.andThen(seed, seedThreadHead(writer.id, { commit: "f00ba12", changed: true })) },
    `/threads/${lead.id}`,
  )

  const card = within(await screen.findByRole("article", { name: `Result of ${writer.name}` }))
  await user.click(card.getByRole("button", { name: "Issue 1" }))

  const steps = within(await screen.findByRole("list", { name: "Steps" }))
  expect(
    await steps.findByText(/^Outdated: written before the branch's latest commits/),
  ).toBeTruthy()
})

it("still shows the Report of a Thread that was removed", async () => {
  mount(
    {
      seed: Effect.all([
        seedThreads([lead]),
        seedTranscript(
          lead.id,
          turnEvents({
            id: "update",
            message: "",
            sentAt: since,
            ended: { at: since, ending: TurnDone.make({}) },
            parts: [TextPart.make({ text: "The Schedule list is ready." })],
            context: finished,
          }),
        ),
      ]),
    },
    `/threads/${lead.id}`,
  )

  const update = within(await screen.findByRole("list", { name: "Update from Glass" }))
  expect(await update.findByText(report.changed)).toBeTruthy()
  expect(update.getByText(`${writer.name} · finished`)).toBeTruthy()
})

it("keeps each of a Thread's results folded and asked about on its own", async () => {
  const earlier = new Report({
    checked: report.checked,
    unchecked: report.unchecked,
    commit: report.commit,
    changed: "Settings lists the first Schedule.",
    writtenAt: DateTime.subtract(since, { hours: 1 }),
  })

  const update = (id: number, written: Report) =>
    new LoggedEvent({
      id,
      source: "glass",
      occurredAt: written.writtenAt,
      event: ThreadFinishedEvent.make({
        threadId: writer.id,
        name: writer.name,
        endedAt: written.writtenAt,
        report: ReportWritten.make({ report: written, outdated: false }),
      }),
    })

  const sent: string[] = []

  const { user } = mount(
    {
      handlers: {
        SendMessage: ({ message }) =>
          Effect.sync(() => {
            sent.push(message)
          }),
      },
      seed: Effect.all([
        seedThreads([lead, writer]),
        seedIssues([issue]),
        seedReport(writer.id, report),
        seedTranscript(
          lead.id,
          turnEvents({
            id: "update",
            message: "",
            sentAt: since,
            ended: { at: since, ending: TurnDone.make({}) },
            parts: [TextPart.make({ text: "Two results." })],
            context: Update.make({
              subscriptions: [
                {
                  subscriptionId: "sub",
                  subject: ThreadSubject.make({ threadId: writer.id }),
                  note: "",
                  events: [update(1, earlier), update(2, report)],
                },
              ],
            }),
          }),
        ),
      ]),
    },
    `/threads/${lead.id}`,
  )

  const chat = within(await screen.findByRole("list", { name: "Update from Glass" }))
  const [first, second] = await chat.findAllByRole("article")
  await user.click(within(first!).getByRole("button", { name: "Cover the gap" }))
  await user.click(within(second!).getByRole("button", { name: "Cover the gap" }))
  expect(chat.getAllByText("Asked the Lead to cover it")).toHaveLength(2)
  expect(sent).toHaveLength(2)

  await user.click(within(second!).getByRole("button", { name: "Looks good" }))
  expect(chat.getAllByRole("article")).toEqual([first])
  await user.click(within(first!).getByRole("button", { name: "Looks good" }))
  expect(chat.queryAllByRole("article")).toEqual([])
  expect(chat.getAllByText("Looked at")).toHaveLength(2)
})

it("lists another Thread's result on Home after the Issue's newest one looks good, opening that Thread", async () => {
  const second = new Thread({
    ...threadFields,
    id: "writer-2",
    name: "agent/schedule-sort",
    startedBy: lead.id,
    issue: 1,
  })

  const older = new Report({
    checked: [],
    unchecked: [],
    commit: "0ld0ld0",
    changed: "Settings sorts Schedules by name.",
    writtenAt: DateTime.subtract(since, { hours: 1 }),
  })

  const { user } = mount(
    { seed: Effect.all([seed, seedThreads([second]), seedReport(second.id, older)]) },
    `/threads/${lead.id}`,
  )

  const pane = within(await screen.findByRole("tabpanel", { name: "Lead" }))
  const results = within(await pane.findByRole("region", { name: "Results to look at" }))
  await waitFor(() => expect(results.getAllByRole("listitem")).toHaveLength(2))

  const card = within(await screen.findByRole("article", { name: `Result of ${writer.name}` }))
  await user.click(card.getByRole("button", { name: "Looks good" }))
  await waitFor(() => expect(results.getAllByRole("listitem")).toHaveLength(1))

  await user.click(results.getByRole("button", { name: new RegExp(`^${second.name}`) }))
  await waitFor(() => expect(window.location.hash).toBe(`#/threads/${second.id}`))
})

it("clears a result from the Lead's Home with its own Looks good", async () => {
  const { user } = mount({ seed }, `/threads/${lead.id}`)

  const pane = within(await screen.findByRole("tabpanel", { name: "Lead" }))
  const results = within(await pane.findByRole("region", { name: "Results to look at" }))
  await user.click(results.getByRole("button", { name: `Looks good: ${writer.name}` }))
  await waitFor(() => expect(pane.queryByRole("region", { name: "Results to look at" })).toBeNull())

  const chat = within(await screen.findByRole("list", { name: "Update from Glass" }))
  expect(chat.getByText("Looked at")).toBeTruthy()
})
