// @vitest-environment happy-dom
import { Thread, ThreadError } from "@glass/contracts"
import { screen, waitFor, within } from "@testing-library/react"
import { DateTime, Deferred, Effect, SubscriptionRef } from "effect"
import { expect, it } from "vite-plus/test"
import { seedThreads } from "../../test/testBackend"
import { asksUser, askedAbout, needsYouLeadQuestion, threadFields } from "../../test/thread"
import { mount } from "../../test/threadApp"
import { minimisedKey } from "./leadRequests"

const lead = new Thread({
  ...threadFields,
  id: "lead-1",
  name: "Desktop",
  lead: { mark: "compass", color: "violet" },
})

const decision = (number: number, name: string, choices?: ReadonlyArray<string>) =>
  askedAbout(new Thread({ ...threadFields, id: `started-${number}`, name, startedBy: lead.id }), {
    ...asksUser("Pick a greeting", choices),
    askedAt: DateTime.makeUnsafe(`2026-10-26T12:0${number}:00Z`),
  })

it("stays minimised for its Lead after you leave, and opens on the request you left", async ({
  onTestFinished,
}) => {
  onTestFinished(() => localStorage.removeItem(minimisedKey(lead.id)))

  const { user } = mount(
    {
      seed: seedThreads([
        lead,
        decision(1, "Greet in French"),
        decision(2, "Greet in Dutch"),
        decision(3, "Greet in Welsh"),
      ]),
    },
    `/threads/${lead.id}`,
  )

  const dock = within(await screen.findByRole("region", { name: "Lead requests" }))
  await dock.findByRole("link", { name: /Greet in French/ })
  await user.click(dock.getByRole("button", { name: "Next request" }))
  await user.click(dock.getByRole("button", { name: "Needs you" }))
  expect(dock.queryByRole("link", { name: /Greet in Dutch/ })).toBeNull()
  expect(localStorage.getItem(minimisedKey(lead.id))).toBe("true")

  await user.click(screen.getByRole("link", { name: "Dashboard" }))
  await waitFor(() => expect(screen.queryByRole("region", { name: "Lead requests" })).toBeNull())
  window.history.back()

  const again = within(await screen.findByRole("region", { name: "Lead requests" }))
  expect(again.getByText("2/3")).toBeTruthy()
  expect(again.queryByRole("link", { name: /Greet in Dutch/ })).toBeNull()

  await user.click(again.getByRole("button", { name: "Needs you" }))
  expect(await again.findByRole("link", { name: /Greet in Dutch/ })).toBeTruthy()
})

it("answers a Decision in the user's own words, with or without choices, keeping a draft while stepping, after a failed send, and when you leave the Lead", async () => {
  const messages: string[] = []
  const arrived = Effect.runSync(Deferred.make<void>())
  let offline = true

  const { user } = mount(
    {
      seed: seedThreads([
        lead,
        decision(1, "Greet in French", ["Bonjour", "Salut"]),
        decision(2, "Greet in Dutch"),
      ]),
      handlers: {
        AnswerLeadQuestion: ({ threadId, message }) =>
          Effect.suspend(() => {
            if (offline) return Effect.fail(new ThreadError({ message: "The disk is full." }))
            messages.push(`${threadId} ${message}`)

            return Deferred.await(arrived)
          }),
      },
    },
    `/threads/${lead.id}`,
  )

  const dock = within(await screen.findByRole("region", { name: "Lead requests" }))
  const orOwnWords = { name: "Or answer in your own words" }
  await user.type(await dock.findByRole("textbox", orOwnWords), "Coucou")
  await user.click(dock.getByRole("button", { name: "Next request" }))

  const open = dock.getByRole("textbox", { name: "Your answer" })
  await user.type(open, " {Enter}")
  expect(dock.getByRole("button", { name: "Answer" })).toHaveProperty("disabled", true)
  await user.type(open, "Hoi{Shift>}{Enter}{/Shift}hey{Enter}")
  expect((await dock.findByRole("alert")).textContent).toContain("The disk is full.")
  expect(screen.getAllByText(/The disk is full/)).toHaveLength(1)
  expect(open).toHaveProperty("value", " Hoi\nhey")

  offline = false
  await user.type(open, "{Enter}")
  await waitFor(() => expect(messages).toHaveLength(1))
  await user.type(open, " Hallo")
  expect(open).toHaveProperty("value", " Hoi\nhey")
  Effect.runSync(Deferred.succeed(arrived, undefined))
  await waitFor(() => expect(open).toHaveProperty("value", ""))

  await user.click(dock.getByRole("button", { name: "Previous request" }))
  await user.click(screen.getByRole("link", { name: "Dashboard" }))
  await waitFor(() => expect(screen.queryByRole("region", { name: "Lead requests" })).toBeNull())
  window.history.back()

  const again = within(await screen.findByRole("region", { name: "Lead requests" }))
  expect(await again.findByRole("textbox", orOwnWords)).toHaveProperty("value", "Coucou")
  await user.click(again.getByRole("button", { name: "Answer" }))
  await waitFor(() =>
    expect(messages).toEqual([
      'started-2 For "Greet in Dutch":\n- Pick a greeting Hoi\n  hey',
      'started-1 For "Greet in French":\n- Pick a greeting Coucou',
    ]),
  )
})

it("keeps a half-typed answer when the Lead renames the Thread", async () => {
  const asking = (title: string) =>
    needsYouLeadQuestion(lead, decision(1, title), asksUser("Pick a greeting"))

  const needsYou = Effect.runSync(SubscriptionRef.make([asking("Greet in French")]))

  const { user } = mount(
    {
      seed: seedThreads([lead]),
      handlers: { WatchNeedsYou: () => SubscriptionRef.changes(needsYou) },
    },
    `/threads/${lead.id}`,
  )

  const dock = within(await screen.findByRole("region", { name: "Lead requests" }))
  await user.type(await dock.findByRole("textbox", { name: "Your answer" }), "Coucou")

  Effect.runSync(SubscriptionRef.set(needsYou, [asking("Say hello in French")]))
  await dock.findByRole("link", { name: /Say hello in French/ })
  expect(dock.getByRole("textbox", { name: "Your answer" })).toHaveProperty("value", "Coucou")
})

it("sends what the user typed along with the option they pick", async () => {
  const messages: string[] = []

  const { user } = mount(
    {
      seed: seedThreads([lead, decision(1, "Greet in French", ["Bonjour", "Salut"])]),
      handlers: {
        AnswerLeadQuestion: ({ message }) => Effect.sync(() => void messages.push(message)),
      },
    },
    `/threads/${lead.id}`,
  )

  const dock = within(await screen.findByRole("region", { name: "Lead requests" }))
  await user.type(await dock.findByRole("textbox"), "Only before noon")
  await user.click(dock.getByRole("radio", { name: "Bonjour" }))
  await user.click(dock.getByRole("button", { name: "Answer" }))
  await waitFor(() =>
    expect(messages).toEqual([
      'For "Greet in French":\n- Pick a greeting Bonjour\n  Only before noon',
    ]),
  )
})

it("shows what the Lead asks about no Thread as its own, and sends the answer without a Thread's name", async () => {
  const messages: string[] = []

  const { user } = mount(
    {
      seed: seedThreads([askedAbout(lead, asksUser("Which license?", ["MIT", "Apache 2.0"]))]),
      handlers: {
        AnswerLeadQuestion: ({ threadId, message, answer }) =>
          Effect.sync(() => void messages.push(`${threadId} ${message}`, `${answer}`)),
      },
    },
    `/threads/${lead.id}`,
  )

  const dock = within(await screen.findByRole("region", { name: "Lead requests" }))
  await user.click(await dock.findByRole("radio", { name: "MIT" }))
  expect(dock.queryByRole("link")).toBeNull()
  expect(await screen.findByRole("button", { name: "Which license? Question" })).toBeTruthy()

  await user.click(dock.getByRole("button", { name: "Answer" }))
  await waitFor(() => expect(messages).toEqual([`${lead.id} - Which license? MIT`, "MIT"]))
})

it("steps through a Decision's questions, passing a skippable one, and comes back to the one you left open", async () => {
  const messages: string[] = []

  const asked = askedAbout(new Thread({ ...threadFields, id: "started-1", startedBy: lead.id }), {
    askedAt: threadFields.createdAt,
    decision: {
      questions: [
        { ask: "Which greeting?", options: [{ label: "Bonjour" }, { label: "Salut" }] },
        {
          ask: "How loud?",
          skippable: true,
          options: [{ label: "Quiet", recommended: true }, { label: "Loud" }],
        },
        { ask: "Who signs it?" },
      ],
    },
  })

  const { user } = mount(
    {
      seed: seedThreads([lead, asked]),
      handlers: {
        AnswerLeadQuestion: ({ message }) => Effect.sync(() => void messages.push(message)),
      },
    },
    `/threads/${lead.id}`,
  )

  const dock = within(await screen.findByRole("region", { name: "Lead requests" }))
  expect(await dock.findByRole("button", { name: "Next" })).toHaveProperty("disabled", true)
  await user.click(dock.getByRole("button", { name: "Question 3" }))
  await user.type(dock.getByRole("textbox", { name: "Your answer" }), "The team{Enter}")
  expect(messages).toEqual([])

  await user.click(dock.getByRole("radio", { name: "Salut" }))
  await user.click(dock.getByRole("button", { name: "Next" }))
  expect(dock.getByRole("group", { name: "How loud?" })).toBeTruthy()
  await user.click(dock.getByRole("button", { name: "Back" }))
  expect(document.activeElement).toBe(dock.getByRole("radio", { name: "Salut" }))
  await user.click(dock.getByRole("button", { name: "Next" }))
  await user.click(dock.getByRole("button", { name: "Next" }))
  expect(dock.getByRole("textbox", { name: "Your answer" })).toHaveProperty("value", "The team")
  await user.click(dock.getByRole("button", { name: "Answer" }))

  await waitFor(() =>
    expect(messages).toEqual([
      [
        `For "${asked.name}":`,
        "- Which greeting? Salut",
        "- How loud? Quiet (the default)",
        "- Who signs it? The team",
      ].join("\n"),
    ]),
  )
})
