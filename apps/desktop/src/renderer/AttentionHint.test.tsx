// @vitest-environment happy-dom
import {
  NeedsYouGlobalChat,
  NeedsYouThread,
  QuestionPart,
  Thread,
  TranscriptSnapshot,
} from "@glass/contracts"
import { screen, waitFor } from "@testing-library/react"
import { Effect, Stream, SubscriptionRef } from "effect"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { expect, it } from "vite-plus/test"
import { askUser, checkIn, seedClone, signIn } from "../../../server/test/desktopTests"
import { GlassHome, seedThreads } from "../../test/testBackend"
import { askedAbout, asksUser, needsYouLeadQuestion, thread, threadFields } from "../../test/thread"
import { mount } from "../../test/threadApp"

const leadNamed = (name: string) =>
  new Thread({ ...threadFields, id: name, name, lead: { mark: "compass", color: "violet" } })

const asking = (lead: Thread, name: string, ask: string) =>
  askedAbout(
    new Thread({ ...threadFields, id: name, name, startedBy: lead.id }),
    asksUser(ask, ["Yes", "No"]),
  )

const docs = leadNamed("Docs")

const weather = leadNamed("Weather")

const guides = asking(docs, "Guides", "Move the guides?")

const alert = asking(weather, "Alert", "Rename the alert?")

const waiting = seedThreads([docs, weather, guides, alert])

const NEXT = "{Control>}.{/Control}"

const focusedOn = (question: string) =>
  waitFor(() => expect(document.activeElement?.closest("form")?.textContent).toContain(question))

it("opens each thing waiting on you with its answer focused, and comes back round to those you skipped", async () => {
  const { user } = mount(
    {
      seed: waiting,
      setup: (client) =>
        Effect.gen(function* () {
          yield* askUser(client, yield* signIn(client), "Ship it?", ["Ship", "Hold"])
        }),
    },
    "/",
  )

  await screen.findByRole("link", { name: "Inbox", description: "1 waiting" })
  await screen.findByRole("link", { name: "Threads", description: "Needs you" })

  for (const question of ["Ship it?", "Move the guides?", "Rename the alert?", "Ship it?"]) {
    await user.keyboard(NEXT)
    await focusedOn(question)
    expect(document.activeElement?.role).toBe("radio")
  }
})

it("stays where you answered, says what's next, and says when nothing is left", async () => {
  const asks = Effect.runSync(
    SubscriptionRef.make([
      needsYouLeadQuestion(docs, guides, asksUser("Move the guides?", ["Yes", "No"])),
      needsYouLeadQuestion(weather, alert, asksUser("Rename the alert?", ["Yes", "No"])),
    ]),
  )

  const { user } = mount(
    {
      seed: seedThreads([docs, weather]),
      handlers: {
        WatchNeedsYou: () => SubscriptionRef.changes(asks),
        AnswerLeadQuestion: ({ threadId }) =>
          SubscriptionRef.update(asks, (items) => items.filter(({ id }) => id !== threadId)),
      },
    },
    "/",
  )

  await screen.findByRole("link", { name: "Threads", description: "Needs you" })
  await user.keyboard(NEXT)
  await focusedOn("Move the guides?")
  await user.keyboard(" {Enter}")

  await screen.findByRole("button", { name: /Weather: Alert/ })
  expect(window.location.hash).toBe("#/threads/Docs")

  await user.keyboard(NEXT)
  await focusedOn("Rename the alert?")
  await user.keyboard(" {Enter}")
  await screen.findByText("Nothing else waiting on you")

  await user.keyboard(NEXT)
  await screen.findByText("Nothing waiting on you")
})

it("keeps a Check-in's message when you move on, and says what's next once you answer it", async () => {
  const { user } = mount(
    {
      seed: waiting,
      setup: (client) =>
        Effect.gen(function* () {
          const { directory } = yield* GlassHome
          const { checkout } = seedClone(join(directory, "check-ins"), "octo-org", "retry")
          writeFileSync(join(checkout, "greet.ts"), "const B = 1\n")
          yield* checkIn(client, yield* signIn(client), checkout, "Retry three times")
        }),
    },
    "/",
  )

  await screen.findByRole("link", { name: "Inbox", description: "1 waiting" })
  await screen.findByRole("link", { name: "Threads", description: "Needs you" })
  await user.keyboard(NEXT)

  const message = { name: "Message to the agent" }
  const field = await screen.findByRole("textbox", message)
  await waitFor(() => expect(document.activeElement).toBe(field))
  await user.keyboard(`Retry twice${NEXT}`)
  await focusedOn("Move the guides?")
  await user.keyboard(NEXT)
  await focusedOn("Rename the alert?")
  await user.keyboard(NEXT)

  const again = await screen.findByRole("textbox", message)
  expect(again).toHaveProperty("value", "Retry twice")
  await waitFor(() => expect(document.activeElement).toBe(again))
  await user.keyboard("{Enter}")

  await screen.findByRole("main", { name: "Inbox" })
  expect(await screen.findByRole("button", { name: /Docs: Guides/ })).toBeTruthy()
})

const questionPart = (question: string) => ({
  requestId: question,
  questions: [
    {
      header: null,
      question,
      detail: null,
      options: [{ label: "Yes", description: null }],
      multiSelect: false,
      freeText: false,
    },
  ],
  status: "waiting" as const,
  answers: null,
})

const transcript = (...asked: ReadonlyArray<typeof QuestionPart.Type>) =>
  TranscriptSnapshot.make({ turns: [], earlierTurns: 1, waiting: asked, queued: [], status: null })

it("focuses the Question a Thread's agent waits on, past one it asked in passing", async () => {
  const requests = [
    QuestionPart.make({ ...questionPart("Tidy up later?"), async: true }),
    QuestionPart.make(questionPart("Push now?")),
  ]

  const { user } = mount(
    {
      handlers: {
        WatchNeedsYou: () =>
          Stream.make([NeedsYouThread.make({ thread, requests, since: threadFields.createdAt })]),
        WatchTranscript: () => Stream.make(transcript(...requests)),
      },
    },
    "/",
  )

  await screen.findByRole("link", { name: "Threads", description: "Needs you" })
  await user.keyboard(NEXT)
  await focusedOn("Push now?")
  expect(document.activeElement?.role).toBe("radio")
})

it("focuses the Question an agent waits on, past a half-written answer to another", async () => {
  const inPassing = QuestionPart.make({ ...questionPart("Tidy up later?"), async: true })
  const blocking = QuestionPart.make(questionPart("Push now?"))
  const shown = Effect.runSync(SubscriptionRef.make(transcript(inPassing)))

  const { user } = mount(
    {
      handlers: {
        WatchNeedsYou: () =>
          Stream.make([
            NeedsYouThread.make({
              thread,
              requests: [inPassing, blocking],
              since: threadFields.createdAt,
            }),
          ]),
        WatchTranscript: () => SubscriptionRef.changes(shown),
      },
    },
    "/",
  )

  await screen.findByRole("link", { name: "Threads", description: "Needs you" })
  await user.keyboard(NEXT)
  await focusedOn("Tidy up later?")
  await user.keyboard(" ")
  await Effect.runPromise(SubscriptionRef.set(shown, transcript(inPassing, blocking)))
  await screen.findByText("· The agent waits for your answer to another question")

  await user.keyboard(NEXT)
  await focusedOn("Push now?")
  expect(document.activeElement?.role).toBe("radio")
})

it("leaves Global chat's Earlier Sessions for its waiting Question", async () => {
  const { user } = mount(
    {
      handlers: {
        WatchNeedsYou: () => Stream.make([NeedsYouGlobalChat.make({})]),
        WatchGlobalTranscript: () =>
          Stream.make(transcript(QuestionPart.make(questionPart("Push now?")))),
      },
    },
    "/",
  )

  await user.click(
    await screen.findByRole("button", { name: "Global chat", description: "Waiting on you" }),
  )
  await user.click(await screen.findByRole("button", { name: "Earlier Sessions" }))
  await screen.findByRole("heading", { name: "Earlier Sessions" })

  await user.keyboard(NEXT)
  await focusedOn("Push now?")
  expect(document.activeElement?.role).toBe("radio")
})

const threadNamed = (id: string, sideChat: Thread["sideChat"] = null) =>
  new Thread({ ...threadFields, id, name: id, sideChat })

it.each([
  { from: "a side chat you opened yourself", leavesTab: false, next: "Merge it?" },
  { from: "the Thread once its side chat is hidden", leavesTab: true, next: "Push now?" },
])("goes on from $from", async ({ leavesTab, next }) => {
  const asked = [
    { of: threadNamed("first"), question: "Rename it?" },
    { of: threadNamed("side", { of: thread.id, used: true }), question: "Why wait?" },
    { of: thread, question: "Merge it?" },
    { of: threadNamed("last"), question: "Push now?" },
  ].map(({ of, question }) => ({ of, part: QuestionPart.make(questionPart(question)) }))

  const { user } = mount(
    {
      seed: seedThreads(asked.flatMap(({ of }) => (of === thread ? [] : [of]))),
      handlers: {
        WatchNeedsYou: () =>
          Stream.make(
            asked.map(({ of, part }) =>
              NeedsYouThread.make({
                thread: of,
                requests: [part],
                since: threadFields.createdAt,
              }),
            ),
          ),
        WatchTranscript: ({ threadId }) =>
          Stream.make(
            transcript(...asked.flatMap(({ of, part }) => (of.id === threadId ? [part] : []))),
          ),
      },
    },
    "/threads/side",
  )

  await screen.findByRole("link", { name: "Threads", description: "Needs you" })
  await screen.findByText("Why wait?")
  await waitFor(() => expect(window.location.hash).toBe(`#/threads/${thread.id}`))

  if (leavesTab) await user.click(screen.getByRole("button", { name: "New tab" }))

  await user.keyboard(NEXT)
  await focusedOn(next)
})
