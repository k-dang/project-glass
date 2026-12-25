// @vitest-environment happy-dom
import {
  InputAnswered,
  InputResult,
  CheckInApproved,
  CheckInResult,
  LineNote,
} from "@glass/contracts"
import { screen, waitFor, within } from "@testing-library/react"
import { Cause, Deferred, Effect, Exit, Stream } from "effect"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, expect, it, vi } from "vite-plus/test"
import {
  seedClone,
  askToConnect,
  requestReview,
  askUser,
  checkIn,
  signIn,
} from "../../../server/test/desktopTests"
import { mount, pixel } from "../../test/threadApp"
import { GlassHome, run } from "../../test/testBackend"

afterEach(() => {
  vi.unstubAllGlobals()
})

const articleOf = (name: string) => {
  const article = screen.getByRole("heading", { name }).closest("article")

  if (article === null) throw new Error(`No article for ${name}`)

  return article
}

const changedFolder = (name: string) =>
  Effect.map(GlassHome, ({ directory }) => {
    const { checkout } = seedClone(join(directory, "check-ins", name), "octo-org", "retry")
    writeFileSync(join(checkout, "greet.ts"), "const B = 1\n")

    return checkout
  })

it("keeps a loading Inbox from reading as empty", async () => {
  const { user } = mount({ handlers: { WatchInbox: () => Stream.never } }, "/")

  await screen.findByRole("main", { name: "Dashboard" })
  expect(screen.queryByRole("link", { name: "Inbox", description: /waiting/ })).toBeNull()

  await user.click(screen.getByRole("link", { name: "Inbox" }))

  expect(await screen.findByText("Loading…")).toBeTruthy()
  expect(screen.queryByText("No outside agent is waiting on you.")).toBeNull()
  expect(screen.getByRole("heading", { name: "Inbox" }).textContent).not.toContain("0")
})

it("shows a failed Inbox as a failure, not as empty", async () => {
  const { user } = mount(
    { handlers: { WatchInbox: () => Stream.failCause(Cause.die("Inbox dropped")) } },
    "/",
  )

  await screen.findByRole("main", { name: "Dashboard" })

  await user.click(screen.getByRole("link", { name: "Inbox" }))

  const inbox = within(await screen.findByRole("main", { name: "Inbox" }))
  expect((await inbox.findByRole("alert")).textContent).toContain("Something went wrong in Glass")
  expect(inbox.getByRole("button", { name: "Retry" })).toBeTruthy()
  expect(screen.queryByText("No outside agent is waiting on you.")).toBeNull()
  expect(screen.queryByRole("heading", { name: "Inbox 0" })).toBeNull()
})

it("approves an Outside agent request", async () => {
  const { user, call } = mount({}, "/inbox")
  const asked = await call((client) => askToConnect(client))

  const waiting = await screen.findByRole("listbox", { name: "Requests" })
  expect(within(waiting).getByRole("option", { name: /Claude Code wants to connect/ })).toBeTruthy()
  expect(within(waiting).getByText("Sends the approval to 127.0.0.1:53682")).toBeTruthy()

  await user.click(
    within(articleOf("Claude Code wants to connect")).getByRole("button", { name: "Approve" }),
  )

  expect(await screen.findByText("No outside agent is waiting on you.")).toBeTruthy()
  expect((await run(asked.decision)).status).toBe(302)
})

it("opens a Check-in's changes on their own page and approves them, with the notes left on them", async () => {
  const answered = Deferred.makeUnsafe<CheckInResult>()

  const { user } = mount(
    {
      setup: (client) =>
        Effect.gen(function* () {
          const asked = yield* checkIn(
            client,
            yield* signIn(client),
            yield* changedFolder("retry"),
            "Retry three times\nThe backoff is in greet.ts.",
          )

          yield* Deferred.completeWith(answered, asked.answered)
          const changes = yield* client.GetCheckInChanges({ checkInId: asked.id })

          yield* client.SaveCheckInNote({
            checkInId: asked.id,
            note: new LineNote({
              id: "note-1",
              path: "greet.ts",
              side: "new",
              start: 1,
              end: 1,
              code: "const B = 1",
              changesId: changes.id,
              text: "Rename B",
            }),
          })
        }),
    },
    "/inbox",
  )

  const waiting = await screen.findByRole("listbox", { name: "Requests" })
  expect(within(waiting).getByRole("option", { name: /Retry three times/ })).toBeTruthy()

  const pane = within(articleOf("Retry three times"))
  expect(pane.getByText("The backoff is in greet.ts.")).toBeTruthy()
  await user.click(pane.getByRole("link", { name: "Read the changes" }))

  const page = within(await screen.findByRole("main", { name: "Check-in" }))
  expect(await page.findByText(/since main/)).toBeTruthy()
  expect(await page.findByText(/1 Feedback note goes back with your answer/)).toBeTruthy()

  await user.type(page.getByRole("textbox", { name: "Message to the agent" }), "Ship it")
  await user.click(page.getByRole("button", { name: "Approve" }))

  expect(await screen.findByRole("main", { name: "Inbox" })).toBeTruthy()
  expect(await run(Deferred.await(answered))).toEqual(
    CheckInApproved.make({
      message: "Ship it",
      notes: [
        {
          path: "greet.ts",
          side: "new",
          start: 1,
          end: 1,
          code: "const B = 1",
          text: "Rename B",
          outdated: false,
        },
      ],
    }),
  )
})

// Flaky: The Inbox stayed empty in a full desktop run on Windows, then the shard passed on the same seed.
it.skipIf(process.platform === "win32")(
  "brings Glass to the front on a new Check-in's page, but leaves waiting ones in the Inbox",
  async () => {
    const bringToFront = vi.fn<() => Promise<void>>(() => Promise.resolve())
    vi.stubGlobal("glass", { bringToFront })
    const later = Deferred.makeUnsafe<void>()

    const { user } = mount(
      {
        setup: (client) =>
          Effect.gen(function* () {
            const signedIn = yield* signIn(client)
            yield* askUser(client, signedIn, "Which branch?")
            yield* checkIn(client, signedIn, yield* changedFolder("retry"), "Retry three times")
            const backoff = yield* changedFolder("backoff")

            yield* Deferred.await(later).pipe(
              Effect.andThen(checkIn(client, signedIn, backoff, "Back off longer")),
              Effect.forkDetach,
            )
          }),
      },
      "/inbox",
    )

    const waiting = await screen.findByRole("listbox", { name: "Requests" })
    expect(within(waiting).getByRole("option", { name: /Retry three times/ })).toBeTruthy()
    expect(bringToFront).not.toHaveBeenCalled()

    await user.type(await screen.findByRole("textbox", { name: "Your answer" }), "release")
    Deferred.doneUnsafe(later, Exit.void)

    const page = within(await screen.findByRole("main", { name: "Check-in" }))
    expect(await page.findByText("Back off longer")).toBeTruthy()
    expect(bringToFront).toHaveBeenCalledTimes(1)
    await user.click(screen.getByRole("link", { name: "Inbox" }))
    expect(await screen.findByRole("textbox", { name: "Your answer" })).toHaveProperty(
      "value",
      "release",
    )
  },
)

it("preserves answers when navigating between outside questions and sends only the selected reply", async () => {
  const shipping = Deferred.makeUnsafe<InputResult>()
  const merging = Deferred.makeUnsafe<InputResult>()

  const { user } = mount(
    {
      setup: (client) =>
        Effect.gen(function* () {
          const signedIn = yield* signIn(client)

          yield* Deferred.completeWith(
            shipping,
            yield* askUser(client, signedIn, "Ship the retry change?"),
          )
          yield* Deferred.completeWith(
            merging,
            yield* askUser(client, signedIn, "Merge it today?", ["Merge today", "Wait for CI"]),
          )
        }),
    },
    "/inbox",
  )

  await screen.findByRole("heading", { name: "Ship the retry change?" })
  await user.type(
    within(articleOf("Ship the retry change?")).getByRole("textbox", { name: "Your answer" }),
    "release/2026-11",
  )
  await user.click(screen.getByRole("button", { name: "Next request" }))
  await user.click(screen.getByRole("radio", { name: "Wait for CI" }))
  await user.click(screen.getByRole("button", { name: "Previous request" }))
  expect(within(articleOf("Ship the retry change?")).getByRole("textbox")).toHaveProperty(
    "value",
    "release/2026-11",
  )
  await user.click(
    within(articleOf("Ship the retry change?")).getByRole("button", { name: "Send" }),
  )

  await screen.findByRole("heading", { name: "Merge it today?" })
  const pane = within(articleOf("Merge it today?"))
  expect(pane.getByRole("textbox", { name: "Or type an answer" })).toHaveProperty("value", "")
  expect(pane.getByRole("radio", { name: "Wait for CI" }).getAttribute("aria-checked")).toBe("true")
  await user.type(pane.getByRole("textbox"), "Run the full suite.")
  await user.click(pane.getByRole("button", { name: "Send" }))

  expect(await run(Effect.all([Deferred.await(shipping), Deferred.await(merging)]))).toEqual([
    InputAnswered.make({ answer: "release/2026-11", by: "text" }),
    InputAnswered.make({ answer: "Wait for CI\nRun the full suite.", by: "text" }),
  ])
})

it("keeps a nonblocking design review pending until the user sends a decision", async () => {
  const title = "Review the retry policy"

  const { user } = mount(
    {
      setup: (client) =>
        Effect.gen(function* () {
          yield* requestReview(yield* signIn(client), title, "## Backoff\nRetry twice.", pixel)
        }),
    },
    "/inbox",
  )

  const waiting = await screen.findByRole("listbox", { name: "Requests" })
  expect(within(waiting).getByText(title)).toBeDefined()
  const pane = within(articleOf(title))
  await pane.findByRole("heading", { name: "Backoff" })
  const send = pane.getByRole("button", { name: "Send" })
  await user.type(pane.getByRole("textbox"), "Use jitter")
  await user.click(pane.getByRole("button", { name: "Open flow.png" }))
  const viewer = await screen.findByRole("dialog")
  expect(within(viewer).getByText("flow.png")).toBeDefined()
  await user.keyboard("{Escape}")
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(pane.getByRole("textbox")).toHaveProperty("value", "Use jitter")
  expect(send).toHaveProperty("disabled", true)
  await user.click(pane.getByRole("radio", { name: "Request changes" }))
  await user.click(send)
  await waitFor(() => expect(screen.queryByRole("heading", { name: title })).toBeNull())
})

it("counts what waits on its link from another area, and moves through it with the arrow keys, Home and End", async () => {
  const { user } = mount(
    {
      setup: (client) =>
        Effect.gen(function* () {
          const signedIn = yield* signIn(client)
          yield* askUser(client, signedIn, "Which branch?")
          yield* askUser(client, signedIn, "Which release?")
        }),
    },
    "/to-dos",
  )

  await user.click(await screen.findByRole("link", { name: "Inbox", description: "2 waiting" }))

  const requests = within(await screen.findByRole("listbox", { name: "Requests" }))
  const first = requests.getByRole("option", { name: /Which branch/ })
  const last = requests.getByRole("option", { name: /Which release/ })
  await user.click(first)

  await user.keyboard("{ArrowDown}")
  expect(last.getAttribute("aria-selected")).toBe("true")
  expect(document.activeElement).toBe(last)
  expect(screen.getByRole("heading", { name: "Which release?" })).toBeTruthy()

  await user.keyboard("{Home}")
  expect(first.getAttribute("aria-selected")).toBe("true")

  await user.keyboard("{End}")
  expect(last.getAttribute("aria-selected")).toBe("true")
})
