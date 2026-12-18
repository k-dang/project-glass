// @vitest-environment happy-dom
import {
  AgentModels,
  FollowedRepository,
  HarnessOff,
  type HarnessStatuses,
  HarnessUnusable,
  HarnessUsable,
  LocalSkillsError,
  SandboxPlace,
  SandboxProviderInfo,
  SkillPackSource,
  Thread,
  ThreadError,
  type ThreadPlace,
  TranscriptSnapshot,
  TurnDone,
  localPlace,
  repositoryKey,
  threadChanges,
} from "@glass/contracts"
import { cleanup, screen, waitFor, within } from "@testing-library/react"
import { DateTime, Deferred, Effect, Exit, Predicate, Stream, SubscriptionRef } from "effect"
import { join } from "node:path"
import { expect, it } from "vite-plus/test"
import { gitIn, skillFile, writeFile } from "../../../server/test/desktopTests"
import { placeKey } from "./threadsArea"
import { turnEvents, thread, threadFields } from "../../test/thread"
import { choice, modelOf, modelOption, mount, pixel, usableHarnesses } from "../../test/threadApp"
import { eventually } from "../../test/eventually"
import {
  FakeGitHub,
  GlassHome,
  type Handlers,
  type HeldCall,
  hold,
  next,
  seedThreads,
  seedTranscript,
  combined,
  passThrough,
  type TestBackend,
} from "../../test/testBackend"
import { checkoutPath, linkedCheckout } from "../../test/checkouts"

const greeter = thread.repository

const lamp = new FollowedRepository({ owner: "glass-demo", repo: "lamp" })

const newest = new Thread({
  ...threadFields,
  id: "agent-0",
  name: "agent/first-light",
  harness: "claude-code",
  createdAt: DateTime.makeUnsafe("2026-10-27T12:00:00Z"),
})

const lastWith = (fields: Partial<ConstructorParameters<typeof Thread>[0]>) =>
  new Thread({
    ...threadFields,
    id: newest.id,
    name: newest.name,
    createdAt: newest.createdAt,
    ...fields,
  })

const listed = (...threads: ReadonlyArray<Thread>): TestBackend => ({
  seed: seedThreads(threads),
})

const followed = (...repositories: ReadonlyArray<FollowedRepository>): TestBackend => ({
  setup: (client) =>
    Effect.forEach(
      repositories,
      (repository) => client.FollowRepository({ input: repositoryKey(repository) }),
      { discard: true },
    ),
})

const skillPacks = (packs: Readonly<Record<string, ReadonlyArray<string>>>): TestBackend => {
  const source = { owner: "acme", repo: "skills" }

  return {
    setup: (client) =>
      Effect.gen(function* () {
        const commit = (yield* FakeGitHub).pushRepository(
          source,
          "main",
          Object.fromEntries(
            Object.entries(packs).flatMap(([pack, skills]) =>
              skills.map((skill) => [
                `${pack}/${skill}/SKILL.md`,
                skillFile(skill, `Use ${skill}.`),
              ]),
            ),
          ),
        )

        yield* Effect.forEach(
          Object.keys(packs),
          (name) =>
            client.AddSkillPack({
              source: new SkillPackSource({ ...source, ref: "main", path: name }),
              commit,
              name,
            }),
          { discard: true },
        )
      }),
  }
}

const localSkills = (...names: ReadonlyArray<string>): TestBackend => ({
  seed: Effect.gen(function* () {
    const { directory } = yield* GlassHome

    for (const name of names)
      writeFile(
        join(directory, ".claude", "skills", name, "SKILL.md"),
        skillFile(name, `Use ${name}.`),
      )
  }),
})

const newThread = (
  seeds: ReadonlyArray<TestBackend>,
  handlers: Partial<Handlers> = {},
  last: Thread = newest,
) => mount(combined(listed(last), ...seeds, { handlers }), "/threads/new")

const inSandbox = (place: ThreadPlace) => Predicate.isTagged(place, "sandbox")

const sandbox = ({
  harnesses = ["claude-code"],
  defaultBranch = "main",
  branches = Effect.succeed([defaultBranch]),
}: {
  readonly harnesses?: SandboxProviderInfo["harnesses"]
  readonly defaultBranch?: string
  readonly branches?: Effect.Effect<ReadonlyArray<string>>
} = {}) =>
  ({
    ListSandboxProviders: () =>
      Effect.succeed([new SandboxProviderInfo({ id: "fake", name: "Fake Sandboxes", harnesses })]),
    GetNewThreadDefaultBranch: (payload, options) =>
      inSandbox(payload.place) ? Effect.succeed(defaultBranch) : passThrough(payload, options),
    ListNewThreadBranches: (payload, options) =>
      inSandbox(payload.place) ? branches : passThrough(payload, options),
  }) satisfies Partial<Handlers>

type Creating = Array<HeldCall<"CreateThread">>

const creatingIn = (creating: Creating) => ({ CreateThread: hold(creating) })

const created = async (creating: Creating, as: Thread = thread) => {
  const call = await next(creating)
  call.answer(Effect.succeed(as))

  return call.payload
}

const firstTurn = (threadId: string, message: string): TestBackend => ({
  seed: seedTranscript(
    threadId,
    turnEvents({
      id: `${threadId}-turn`,
      message,
      context: null,
      sentAt: threadFields.createdAt,
      parts: [],
      ended: { at: threadFields.createdAt, ending: TurnDone.make({}) },
    }),
  ),
})

const opens = async (user: ReturnType<typeof mount>["user"], name: RegExp, message: string) => {
  await user.click(screen.getByRole("link", { name }))
  expect(await screen.findByText(message)).toBeTruthy()
}

const newThreadDraft = () => screen.getByRole("region", { name: "New Thread" })

const findDraft = () => screen.findByRole("region", { name: "New Thread" })

const send = async (user: ReturnType<typeof mount>["user"], message?: string) => {
  const composer = within(newThreadDraft()).getByRole("textbox", { name: "Message" })

  if (message !== undefined) await user.type(composer, message)

  await waitFor(() =>
    expect(within(newThreadDraft()).getByRole("button", { name: "Send" })).toHaveProperty(
      "disabled",
      false,
    ),
  )
  await user.type(composer, "{Enter}")
}

const baseBranchShows = (branch: string) =>
  waitFor(() =>
    expect(
      within(within(newThreadDraft()).getByRole("combobox", { name: "Base branch" })).getByText(
        branch,
      ),
    ).toBeTruthy(),
  )

const noneStarting = () =>
  waitFor(() =>
    expect(
      screen.getByRole("navigation", { name: "Threads list" }).querySelector("[aria-busy]"),
    ).toBeNull(),
  )

it("searches the selected place's base branch for file mentions before starting a Thread", async () => {
  const { user } = newThread([linkedCheckout(greeter), followed(greeter)], {
    ...sandbox(),
    SearchNewThreadFiles: (payload, options) =>
      inSandbox(payload.place)
        ? Effect.succeed(
            payload.baseBranch === "main" && payload.query === "read" ? ["README-remote.md"] : [],
          )
        : passThrough(payload, options),
  })

  const draft = await findDraft()
  await baseBranchShows("main")
  const composer = within(draft).getByRole("textbox", { name: "Message" })
  await user.type(composer, "@read")
  await screen.findByRole("option", { name: "README.md" })
  await user.keyboard("{Escape}{Backspace>5}")
  await selecting(user)("Where the Thread runs", "Fake Sandboxes")
  await baseBranchShows("main")
  await user.type(within(newThreadDraft()).getByRole("textbox", { name: "Message" }), "@read")
  await screen.findByRole("option", { name: "README-remote.md" })
  expect(screen.queryByRole("option", { name: "README.md" })).toBeNull()
})

it("starts a Thread from its first message, on the repository's default branch", async () => {
  const creating: Creating = []
  const { user } = newThread([linkedCheckout(greeter)], creatingIn(creating))

  const draft = await findDraft()
  const base = await within(draft).findByRole("combobox", { name: "Base branch" })
  expect(await within(base).findByText("main")).toBeTruthy()
  const mode = await within(draft).findByRole("combobox", { name: "Permission mode" })
  expect(within(mode).getByText("Auto")).toBeTruthy()
  expect(within(draft).queryByRole("combobox", { name: "Where the Thread runs" })).toBeNull()

  await send(user, "Fix the bug")

  expect(await created(creating)).toEqual({
    repository: greeter,
    baseBranch: "main",
    harness: "claude-code",
    model: null,
    effort: null,
    permissionMode: null,
    place: localPlace,
    skillPacks: [],
    localSkills: false,
    message: "Fix the bug",
    images: [],
  })
  await waitFor(() => expect(window.location.hash).toBe(`#/threads/${thread.id}`))
})

it("offers the Agent harnesses that are on, and says so when none is", async () => {
  const claudeMissing = HarnessUnusable.make({
    problem: "Claude Code isn't installed. Install it, or set its command in Settings.",
  })

  const statuses = Effect.runSync(
    SubscriptionRef.make<HarnessStatuses>({
      "claude-code": claudeMissing,
      pi: HarnessUsable.make({ models: modelOf("pi") }),
    }),
  )

  const { user } = newThread([linkedCheckout(greeter)], {
    WatchHarnesses: () => SubscriptionRef.changes(statuses),
  })

  await user.click(await within(await findDraft()).findByRole("button", { name: "pi: gpt-test" }))

  const harnesses = within(await screen.findByRole("dialog")).getByRole("group", {
    name: "Agent harness",
  })

  expect(
    within(harnesses)
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["Claude Code", "pi"])

  Effect.runSync(
    SubscriptionRef.set(statuses, { "claude-code": HarnessOff.make({}), pi: HarnessOff.make({}) }),
  )

  expect(await within(newThreadDraft()).findByText("No Agent harness can run here")).toBeTruthy()
  expect(
    within(newThreadDraft()).getByText(
      "Claude Code is turned off in Settings. pi is turned off in Settings.",
    ),
  ).toBeTruthy()
})

// Flaky: The New Thread region did not appear on Windows, then the file passed on the same seed.
it.skipIf(process.platform === "win32")(
  "watches the Agent harnesses again on Retry after the watch ends",
  async () => {
    let watches = 0

    const { user } = newThread([linkedCheckout(greeter)], {
      WatchHarnesses: () => {
        watches += 1

        return watches === 1 ? Stream.empty : usableHarnesses()
      },
    })

    await user.click(
      await within(await findDraft()).findByRole("button", {
        name: "Claude Code: Couldn't list models",
      }),
    )
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Retry" }),
    )

    expect(
      await within(newThreadDraft()).findByRole("button", { name: "Claude Code: Opus 5.5" }),
    ).toBeTruthy()
  },
)

it("starts a Thread from a to-do by mentioning it", async () => {
  const creating: Creating = []

  const { user } = mount(
    combined(listed(newest), linkedCheckout(greeter), {
      setup: (client) => client.AddToDo({ title: "Fix spacing", notes: "Looks off", images: [] }),
      handlers: creatingIn(creating),
    }),
    "/to-dos",
  )

  await user.click(await screen.findByRole("button", { name: "Start a Thread from Fix spacing" }))
  await findDraft()
  await send(user)

  expect(await created(creating)).toMatchObject({
    message: "[Fix spacing](glass://to-do/1)",
    images: [],
  })
  await waitFor(() => expect(window.location.hash).toBe(`#/threads/${thread.id}`))
})

it("starts a Thread with the Skill packs picked, and picks the same ones next time", async () => {
  const creating: Creating = []
  const seeds = [linkedCheckout(greeter), skillPacks({ docs: ["write"], team: ["architect"] })]

  const { user } = newThread(seeds, creatingIn(creating))

  const packs = await within(await findDraft()).findByRole("combobox", { name: "Skill packs" })

  expect(within(packs).getByText("No Skill packs")).toBeTruthy()
  await user.click(packs)
  await user.click(await screen.findByRole("option", { name: "team" }))
  await user.keyboard("{Escape}")
  expect(within(packs).getByText("team")).toBeTruthy()
  await send(user, "One")
  expect((await created(creating)).skillPacks).toEqual(["team"])
  await waitFor(() => expect(window.location.hash).toBe(`#/threads/${thread.id}`))

  cleanup()
  const { user: again } = newThread(seeds, creatingIn(creating))

  const remembered = await within(await findDraft()).findByRole("combobox", { name: "Skill packs" })

  await waitFor(() => expect(within(remembered).getByText("team")).toBeTruthy())
  await send(again, "Two")

  expect((await created(creating)).skillPacks).toEqual(["team"])
  await waitFor(() => expect(window.location.hash).toBe(`#/threads/${thread.id}`))
})

it("offers the skills of the Skill packs picked as commands, before the Thread starts", async () => {
  localStorage.setItem("glass.newConversation.skillPacks", JSON.stringify(["team"]))

  const asked: Array<ReadonlyArray<string>> = []

  const { user } = newThread([linkedCheckout(greeter), skillPacks({ team: ["architect"] })], {
    ListNewThreadCommands: ({ skillPacks: packs }) =>
      Effect.sync(() => {
        asked.push(packs)

        return packs.includes("team")
          ? [{ name: "team:architect", description: "Shape a design." }]
          : []
      }),
  })

  const message = await within(await findDraft()).findByRole("textbox", { name: "Message" })
  await user.type(message, "/team")

  const choices = await screen.findByRole("listbox", { name: "Commands" })

  await waitFor(() =>
    expect(within(choices).getByRole("option").textContent).toBe("/team:architectShape a design."),
  )
  expect(asked).toContainEqual(["team"])
})

it("keeps a partial command when switching harnesses and offers only the new harness's commands", async () => {
  const { user } = newThread([linkedCheckout(greeter)], {
    ListNewThreadCommands: ({ harness }) =>
      Effect.succeed([{ name: harness === "pi" ? "review" : "revert", description: "" }]),
  })

  const draft = within(await findDraft())
  const message = await draft.findByRole("textbox", { name: "Message" })
  await user.type(message, "/re")
  await screen.findByRole("option", { name: "/revert" })
  await user.click(draft.getByRole("button", { name: "Claude Code: Opus 5.5" }))
  await user.click(choice(await screen.findByRole("dialog"), "Agent harness", "pi"))
  await user.keyboard("{Escape}")
  await draft.findByRole("button", { name: "pi: gpt-test" })
  expect(message.textContent).toBe("/re")
  expect(screen.queryByRole("listbox", { name: "Commands" })).toBeNull()
  await user.type(message, "v")
  const commands = await screen.findByRole("listbox", { name: "Commands" })
  expect(
    within(commands)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["/review"])
  await user.keyboard("{Enter}")
  expect(message.textContent).toBe("/review ")
})

it("waits for the Skill packs to load before starting a Thread with the remembered ones", async () => {
  const creating: Creating = []
  const listing: Array<HeldCall<"ListSkillPacks">> = []
  localStorage.setItem("glass.newConversation.skillPacks", JSON.stringify(["team"]))

  const { user } = newThread([linkedCheckout(greeter), skillPacks({ team: ["architect"] })], {
    ...creatingIn(creating),
    ListSkillPacks: hold(listing),
  })

  const message = await within(await findDraft()).findByRole("textbox", { name: "Message" })

  await user.type(message, "Go{Enter}")
  ;(await next(listing)).proceed()
  await send(user)

  expect((await created(creating)).skillPacks).toEqual(["team"])
  await waitFor(() => expect(window.location.hash).toBe(`#/threads/${thread.id}`))
})

it("gives a Sandbox Thread the Local skills when picked, warning which skill names its sources share", async () => {
  const creating: Creating = []
  localStorage.setItem("glass.newConversation.skillPacks", JSON.stringify(["team"]))

  const seeds = [
    linkedCheckout(greeter),
    followed(greeter),
    skillPacks({ team: ["architect", "grilling", "tdd"] }),
    localSkills("grilling", "notes", "tdd"),
  ]

  const handlers = { ...creatingIn(creating), ...sandbox() }

  const { user } = newThread(seeds, handlers)
  const draft = await findDraft()
  await within(draft).findByRole("combobox", { name: "Skill packs" })
  expect(within(draft).queryByRole("checkbox", { name: "Local skills" })).toBeNull()

  await user.click(await within(draft).findByRole("combobox", { name: "Where the Thread runs" }))
  await user.click(await screen.findByRole("option", { name: "Fake Sandboxes" }))

  const localSkillsBox = await within(await findDraft()).findByRole("checkbox", {
    name: "Local skills",
  })

  expect(within(newThreadDraft()).queryByRole("list", { name: "Shared skill names" })).toBeNull()

  await user.click(localSkillsBox)

  const shared = await within(await findDraft()).findByRole("list", {
    name: "Shared skill names",
  })

  await waitFor(() =>
    expect(
      within(shared)
        .getAllByRole("listitem")
        .map(({ textContent }) => textContent),
    ).toEqual([
      "grilling is in Local skills and team. The Thread has each, as /local:grilling and /team:grilling.",
      "tdd is in Local skills and team. The Thread has each, as /local:tdd and /team:tdd.",
    ]),
  )

  await send(user, "Fix the bug")
  expect(await created(creating)).toMatchObject({ skillPacks: ["team"], localSkills: true })
  await waitFor(() => expect(window.location.hash).toBe(`#/threads/${thread.id}`))

  cleanup()
  newThread(seeds, handlers)
  const again = await findDraft()
  await user.click(await within(again).findByRole("combobox", { name: "Where the Thread runs" }))
  await user.click(await screen.findByRole("option", { name: "Fake Sandboxes" }))
  expect(
    (await within(await findDraft()).findByRole("checkbox", { name: "Local skills" })).getAttribute(
      "aria-checked",
    ),
  ).toBe("true")
})

it("shows when the Local skills can't be read, and still starts the Sandbox Thread", async () => {
  const creating: Creating = []
  localStorage.setItem("glass.newConversation.localSkills", "true")
  localStorage.setItem("glass.newConversation.skillPacks", JSON.stringify(["team"]))

  const { user } = newThread(
    [linkedCheckout(greeter), followed(greeter), skillPacks({ team: ["architect"] })],
    {
      ...creatingIn(creating),
      ...sandbox(),
      ListLocalSkills: () =>
        Effect.fail(new LocalSkillsError({ message: "Glass couldn't read your Local skills." })),
    },
  )

  const draft = await findDraft()
  await user.click(await within(draft).findByRole("combobox", { name: "Where the Thread runs" }))
  await user.click(await screen.findByRole("option", { name: "Fake Sandboxes" }))
  expect(await within(await findDraft()).findByText("Couldn't read your Local skills")).toBeTruthy()

  await send(user, "Fix the bug")
  expect(await created(creating)).toMatchObject({ skillPacks: ["team"], localSkills: true })
  await waitFor(() => expect(window.location.hash).toBe(`#/threads/${thread.id}`))
})

it("shows the first message at once while the Thread starts", async () => {
  const creating: Creating = []
  const { user } = newThread([linkedCheckout(greeter)], creatingIn(creating))

  const draft = await findDraft()
  const composer = within(draft).getByRole("textbox", { name: "Message" })
  await send(user, "Fix the bug")

  expect(within(draft).getByText("Fix the bug")).toBeTruthy()
  expect(
    within(draft).getByText(/Making the Thread's copy of glass-demo\/greeter from main/),
  ).toBeTruthy()
  expect(composer).toHaveProperty("textContent", "")

  const list = screen.getByRole("navigation", { name: "Threads list" })
  const local = within(list).getByRole("region", { name: "Local" })
  expect(within(local).getByText("Fix the bug").closest("[aria-busy]")?.textContent).toContain(
    "Starting",
  )

  await created(creating)
  await waitFor(() => expect(window.location.hash).toBe(`#/threads/${thread.id}`))
  expect(within(local).getByRole("link", { name: thread.name })).toBeTruthy()
  await noneStarting()
})

it("swaps a Thread's starting row for its real row as soon as it's listed", async () => {
  const creating: Creating = []
  const loaded = Deferred.makeUnsafe<void>()

  const { user } = newThread([linkedCheckout(greeter)], {
    ...creatingIn(creating),
    WatchTranscript: () =>
      Stream.fromEffect(
        Deferred.await(loaded).pipe(
          Effect.as(TranscriptSnapshot.make({ turns: [], queued: [], status: null })),
        ),
      ),
  })

  await findDraft()
  await send(user, "Fix the bug")
  await created(creating)

  const list = screen.getByRole("navigation", { name: "Threads list" })
  await noneStarting()
  expect(within(list).getByRole("link", { name: thread.name })).toBeTruthy()
  expect(window.location.hash).toBe("#/threads/new")

  Deferred.doneUnsafe(loaded, Exit.void)
  await waitFor(() => expect(window.location.hash).toBe(`#/threads/${thread.id}`))
})

it("drops a Thread's starting row from the list when it fails to start", async () => {
  const { user } = newThread([linkedCheckout(greeter)], {
    CreateThread: () => Effect.fail(new ThreadError({ message: "No worktree." })),
  })

  await findDraft()
  await send(user, "Fix the bug")

  expect(await within(newThreadDraft()).findByText("No worktree.")).toBeTruthy()
  await waitFor(() =>
    expect(within(newThreadDraft()).getByRole("textbox", { name: "Message" })).toHaveProperty(
      "textContent",
      "Fix the bug",
    ),
  )
  await noneStarting()
})

it("stays on the Thread you went to while the one you started was starting", async () => {
  const creating: Creating = []
  const other = new Thread({ ...threadFields, id: "agent-2", name: "agent/quiet-heron" })

  const { user } = newThread(
    [linkedCheckout(greeter), listed(other), firstTurn(thread.id, "Fix the bug")],
    creatingIn(creating),
  )

  await findDraft()
  await send(user, "Fix the bug")
  await user.click(await screen.findByRole("link", { name: /agent\/quiet-heron/ }))
  await waitFor(() => expect(window.location.hash).toBe(`#/threads/${other.id}`))

  await created(creating)

  await noneStarting()
  expect(window.location.hash).toBe(`#/threads/${other.id}`)
  await opens(user, /agent\/swift-otter/, "Fix the bug")
})

it("starts another Thread from New Thread while the first one is still starting", async () => {
  const creating: Creating = []
  const first = new Thread({ ...threadFields, id: "agent-2", name: "agent/quiet-heron" })

  const { user } = newThread(
    [linkedCheckout(greeter), listed(first), firstTurn(first.id, "Fix the bug")],
    creatingIn(creating),
  )

  await findDraft()
  await send(user, "Fix the bug")
  const firstCall = await next(creating)
  await user.click(screen.getByRole("link", { name: "New Thread" }))

  await waitFor(() => expect(within(newThreadDraft()).queryByText("Fix the bug")).toBeNull())
  await send(user, "Write the docs")
  expect((await created(creating)).message).toBe("Write the docs")
  await waitFor(() => expect(window.location.hash).toBe(`#/threads/${thread.id}`))

  firstCall.answer(Effect.succeed(first))

  await noneStarting()
  expect(firstCall.payload.message).toBe("Fix the bug")
  expect(window.location.hash).toBe(`#/threads/${thread.id}`)
  await opens(user, /agent\/quiet-heron/, "Fix the bug")
})

it("gives a message back to New Thread when its Thread fails to start after you left its draft", async () => {
  const creating: Creating = []
  const { user } = newThread([linkedCheckout(greeter)], creatingIn(creating))

  await findDraft()
  await send(user, "Fix the bug")
  const call = await next(creating)
  await user.click(screen.getByRole("link", { name: "New Thread" }))
  await waitFor(() => expect(within(newThreadDraft()).queryByText("Fix the bug")).toBeNull())

  call.answer(Effect.fail(new ThreadError({ message: "No worktree." })))

  const failure = (await screen.findByText("Couldn't start the Thread")).closest<HTMLElement>(
    "[data-slot=toast]",
  )!

  expect(failure.textContent).toContain("No worktree.")
  await waitFor(() =>
    expect(within(newThreadDraft()).getByRole("textbox", { name: "Message" })).toHaveProperty(
      "textContent",
      "Fix the bug",
    ),
  )
  expect(window.location.hash).toBe("#/threads/new")
})

const writtenBefore = (message: string): TestBackend => ({
  setup: (client) => client.SaveNewThreadUnsentMessage({ message, images: [] }),
})

const draftShows = (message: string) =>
  waitFor(() =>
    expect(within(newThreadDraft()).getByRole("textbox", { name: "Message" })).toHaveProperty(
      "textContent",
      message,
    ),
  )

it("shows the New Thread's unsent message from before and saves what the user writes", async () => {
  const { user, call } = newThread([linkedCheckout(greeter), writtenBefore("Fix the")])

  await findDraft()
  await draftShows("Fix the")
  await user.type(within(newThreadDraft()).getByRole("textbox", { name: "Message" }), " bug")

  await eventually(async () =>
    expect((await call((client) => client.GetNewThreadUnsentMessage())).message).toBe(
      "Fix the bug",
    ),
  )
})

it("keeps no unsent message once a Thread starts from New Thread, even with a save still pending", async () => {
  const creating: Creating = []

  const { user, call } = newThread(
    [linkedCheckout(greeter), writtenBefore("Fix the")],
    creatingIn(creating),
  )

  await findDraft()
  await draftShows("Fix the")
  await send(user, " bug")

  expect((await created(creating)).message).toBe("Fix the bug")
  await waitFor(() => expect(window.location.hash).toBe(`#/threads/${thread.id}`))
  await eventually(async () =>
    expect(await call((client) => client.GetNewThreadUnsentMessage())).toEqual({
      message: "",
      images: [],
    }),
  )
})

const selecting =
  (user: ReturnType<typeof mount>["user"]) => async (name: string, option: string) => {
    await user.click(await within(await findDraft()).findByRole("combobox", { name }))
    await user.click(await screen.findByRole("option", { name: option }))
  }

it("keeps local branch, harness, model, effort, and unsent work when exploring a Sandbox", async () => {
  const creating: Creating = []

  const { user } = newThread([linkedCheckout(greeter), followed(greeter)], {
    ...creatingIn(creating),
    ...sandbox({ defaultBranch: "trunk" }),
    WatchHarnesses: ({ place }) =>
      inSandbox(place)
        ? usableHarnesses(
            () =>
              new AgentModels({
                defaultModel: { id: "remote", name: "Remote model", efforts: [] },
                models: [],
              }),
            ["claude-code"],
          )
        : usableHarnesses(),
  })

  const select = selecting(user)

  await baseBranchShows("main")
  await select("Base branch", "develop")
  await user.click(
    await within(await findDraft()).findByRole("button", { name: "Claude Code: Opus 5.5" }),
  )
  await user.click(choice(await screen.findByRole("dialog"), "Agent harness", "pi"))
  await within(await findDraft()).findByRole("button", { name: "pi: gpt-test" })
  await user.click(await modelOption("Thinker"))
  await select("Effort", "High")
  await user.type(
    within(newThreadDraft()).getByRole("textbox", { name: "Message" }),
    "Keep my choices",
  )
  const clipboard = new DataTransfer()
  clipboard.items.add(
    new File([Uint8Array.from(atob(pixel.data), (c) => c.charCodeAt(0))], "pixel.png", {
      type: "image/png",
    }),
  )
  await user.paste(clipboard)
  await within(await findDraft()).findByRole("img", { name: "Attachment 1" })

  await select("Where the Thread runs", "Fake Sandboxes")
  await within(await findDraft()).findByRole("button", { name: "Claude Code: Remote model" })
  expect(
    await within(
      within(newThreadDraft()).getByRole("combobox", { name: "Base branch" }),
    ).findByText("trunk"),
  ).toBeTruthy()
  expect(within(newThreadDraft()).queryByRole("combobox", { name: "Effort" })).toBeNull()
  expect(within(newThreadDraft()).queryByRole("combobox", { name: "Permission mode" })).toBeNull()

  await select("Where the Thread runs", "Local")
  await within(await findDraft()).findByRole("button", { name: "pi: Thinker" })
  expect(
    within(within(newThreadDraft()).getByRole("combobox", { name: "Effort" })).getByText("High"),
  ).toBeTruthy()
  await baseBranchShows("develop")
  expect(within(newThreadDraft()).getByRole("textbox", { name: "Message" })).toHaveProperty(
    "textContent",
    "Keep my choices",
  )
  await send(user)
  expect(await created(creating)).toMatchObject({
    place: localPlace,
    baseBranch: "develop",
    harness: "pi",
    model: "glass-test/thinker",
    effort: "high",
    permissionMode: null,
    images: [pixel],
  })
  await waitFor(() => expect(window.location.hash).toBe(`#/threads/${thread.id}`))
})

it("restores each harness's choices and keeps local Permission mode separate from a Sandbox", async () => {
  const creating: Creating = []

  const { user } = newThread([linkedCheckout(greeter), followed(greeter)], {
    ...creatingIn(creating),
    ...sandbox(),
  })

  const select = selecting(user)

  await user.click(
    await within(await findDraft()).findByRole("button", {
      name: "Claude Code: Opus 5.5",
    }),
  )
  await user.click(await modelOption("Sonnet 5.5"))
  await select("Effort", "High")
  await select("Permission mode", "Accept edits")
  await user.click(
    within(newThreadDraft()).getByRole("button", { name: "Claude Code: Sonnet 5.5" }),
  )
  await user.click(choice(await screen.findByRole("dialog"), "Agent harness", "pi"))
  await within(await findDraft()).findByRole("button", { name: "pi: gpt-test" })
  expect(within(newThreadDraft()).queryByRole("combobox", { name: "Effort" })).toBeNull()
  expect(
    within(within(newThreadDraft()).getByRole("combobox", { name: "Permission mode" })).getByText(
      "Bypass",
    ),
  ).toBeTruthy()
  await user.click(choice(await screen.findByRole("dialog"), "Agent harness", "Claude Code"))
  await user.keyboard("{Escape}")
  await within(await findDraft()).findByRole("button", { name: "Claude Code: Sonnet 5.5" })
  await select("Where the Thread runs", "Fake Sandboxes")
  await within(await findDraft()).findByRole("button", {
    name: "Claude Code: Opus 5.5",
  })
  expect(within(newThreadDraft()).queryByRole("combobox", { name: "Permission mode" })).toBeNull()
  await select("Where the Thread runs", "Local")
  await within(await findDraft()).findByRole("button", {
    name: "Claude Code: Sonnet 5.5",
  })
  expect(
    within(within(newThreadDraft()).getByRole("combobox", { name: "Permission mode" })).getByText(
      "Accept edits",
    ),
  ).toBeTruthy()
  await send(user, "Fix it")
  expect(await created(creating)).toMatchObject({
    harness: "claude-code",
    model: "sonnet",
    effort: "high",
    permissionMode: "acceptEdits",
  })
  await waitFor(() => expect(window.location.hash).toBe(`#/threads/${thread.id}`))
})

it("keeps branches per repository and falls back when a remembered branch disappears", async () => {
  const creating: Creating = []

  const { user, call } = newThread(
    [linkedCheckout(greeter), linkedCheckout(lamp, { only: "trunk" })],
    { ...creatingIn(creating), ...sandbox() },
  )

  const select = selecting(user)

  await baseBranchShows("main")
  await select("Base branch", "develop")
  await select("Repository", "glass-demo/lamp")
  await baseBranchShows("trunk")
  await select("Repository", "glass-demo/greeter")
  await baseBranchShows("develop")
  await select("Where the Thread runs", "Fake Sandboxes")
  await waitFor(() =>
    expect(
      within(newThreadDraft()).getByRole("combobox", { name: "Repository" }).textContent,
    ).toContain("No repositories"),
  )
  expect(within(newThreadDraft()).getByRole("button", { name: "Send" })).toHaveProperty(
    "disabled",
    true,
  )
  gitIn(await call(() => checkoutPath(greeter)), "update-ref", "-d", "refs/remotes/origin/develop")
  await select("Where the Thread runs", "Local")
  await baseBranchShows("main")
  await send(user, "Fix it")
  expect(await created(creating)).toMatchObject({ repository: greeter, baseBranch: "main" })
  await waitFor(() => expect(window.location.hash).toBe(`#/threads/${thread.id}`))
})

it.each([
  { model: "removed-model", effort: "high", expectedModel: null, expectedEffort: null },
  { model: "sonnet", effort: "unsupported", expectedModel: "sonnet", expectedEffort: null },
])(
  "uses valid defaults for unavailable model or effort: $model / $effort",
  async ({ model, effort, expectedModel, expectedEffort }) => {
    const creating: Creating = []

    const { user } = newThread(
      [linkedCheckout(greeter)],
      creatingIn(creating),
      lastWith({ harness: "claude-code", model, effort }),
    )

    await within(await findDraft()).findByRole("button", {
      name: `Claude Code: ${expectedModel === null ? "Opus 5.5" : "Sonnet 5.5"}`,
    })
    await send(user, "Fix it")
    expect(await created(creating)).toMatchObject({ model: expectedModel, effort: expectedEffort })
    await waitFor(() => expect(window.location.hash).toBe(`#/threads/${thread.id}`))
  },
)

it("keeps an unlinked Local place blocked and never inherits Sandbox bypass permissions", async () => {
  const { user } = newThread(
    [followed(greeter)],
    sandbox(),
    lastWith({
      place: SandboxPlace.make({ providerId: "fake" }),
      harness: "claude-code",
      permissionMode: "bypassPermissions",
    }),
  )

  const where = await screen.findByRole("combobox", { name: "Where the Thread runs" })
  const draft = newThreadDraft()
  await user.type(within(draft).getByRole("textbox", { name: "Message" }), "Unsent work")
  expect(within(draft).queryByRole("combobox", { name: "Permission mode" })).toBeNull()
  await user.click(where)
  await user.click(await screen.findByRole("option", { name: "Local" }))
  await waitFor(() =>
    expect(
      within(newThreadDraft()).getByRole("combobox", { name: "Repository" }).textContent,
    ).toContain("No repositories"),
  )
  expect(within(newThreadDraft()).getByRole("textbox", { name: "Message" })).toHaveProperty(
    "textContent",
    "Unsent work",
  )
  expect(within(newThreadDraft()).getByRole("button", { name: "Send" })).toHaveProperty(
    "disabled",
    true,
  )
  expect(
    within(within(newThreadDraft()).getByRole("combobox", { name: "Permission mode" })).getByText(
      "Auto",
    ),
  ).toBeTruthy()
})

it("starts a Sandbox Thread on the default branch, listing other branches only when asked", async () => {
  const creating: Creating = []
  const listedModels: Array<string | null> = []
  let listedBranches = 0

  const { user } = newThread([linkedCheckout(greeter), followed(lamp)], {
    ...creatingIn(creating),
    ...sandbox({
      harnesses: ["claude-code", "pi"],
      defaultBranch: "trunk",
      branches: Effect.sync(() => {
        listedBranches += 1

        return ["trunk", "release"]
      }),
    }),
    WatchHarnesses: (payload) => {
      listedModels.push(placeKey(payload.place))

      return usableHarnesses()
    },
  })

  const draft = await findDraft()
  await user.click(await within(draft).findByRole("combobox", { name: "Where the Thread runs" }))
  await user.click(await screen.findByRole("option", { name: "Fake Sandboxes" }))

  await baseBranchShows("trunk")
  expect(within(newThreadDraft()).getByText("The agent works on a branch of its own.")).toBeTruthy()
  expect(within(newThreadDraft()).queryByRole("combobox", { name: "Permission mode" })).toBeNull()
  await eventually(() => expect(listedModels).toContain("sandbox:fake"))
  expect(listedBranches).toBe(0)

  await user.click(within(newThreadDraft()).getByRole("combobox", { name: "Base branch" }))
  await user.click(await screen.findByRole("option", { name: "release" }))
  expect(listedBranches).toBe(1)

  await send(user, "Fix the bug")

  expect(await created(creating)).toMatchObject({
    repository: lamp,
    baseBranch: "release",
    place: SandboxPlace.make({ providerId: "fake" }),
    permissionMode: null,
  })
  await waitFor(() => expect(window.location.hash).toBe(`#/threads/${thread.id}`))
})

it("offers only the Agent harnesses a Sandbox provider runs", async () => {
  const { user } = newThread(
    [linkedCheckout(greeter), followed(lamp)],
    sandbox({ harnesses: ["pi"], defaultBranch: "trunk" }),
  )

  const draft = await findDraft()
  await within(draft).findByRole("button", { name: "Claude Code: Opus 5.5" })
  await user.click(await within(draft).findByRole("combobox", { name: "Where the Thread runs" }))
  await user.click(await screen.findByRole("option", { name: "Fake Sandboxes" }))

  await user.click(await within(await findDraft()).findByRole("button", { name: "pi: gpt-test" }))

  const harnesses = within(await screen.findByRole("dialog")).getByRole("group", {
    name: "Agent harness",
  })

  expect(
    within(harnesses)
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["pi"])
})

it("starts a Thread with the last one's harness, model, and effort, in the Default Permission mode", async () => {
  const creating: Creating = []

  const { user } = newThread(
    [linkedCheckout(greeter)],
    creatingIn(creating),
    lastWith({
      harness: "claude-code",
      model: "sonnet",
      effort: "high",
      permissionMode: "bypassPermissions",
    }),
  )

  const draft = await findDraft()
  await within(draft).findByRole("button", { name: "Claude Code: Sonnet 5.5" })
  expect(
    within(within(draft).getByRole("combobox", { name: "Effort" })).getByText("High"),
  ).toBeTruthy()

  await send(user, "Fix the bug")

  expect(await created(creating)).toMatchObject({
    harness: "claude-code",
    model: "sonnet",
    effort: "high",
    permissionMode: null,
  })
  await waitFor(() => expect(window.location.hash).toBe(`#/threads/${thread.id}`))
})

it("narrows the models to every typed word, by name or id, and picks the match on Enter", async () => {
  const { user } = newThread([linkedCheckout(greeter)])

  const draft = await findDraft()
  await user.click(await within(draft).findByRole("button", { name: "Claude Code: Opus 5.5" }))
  const picker = await screen.findByRole("dialog")
  await user.click(choice(picker, "Agent harness", "pi"))

  expect((await modelOption(/^Default/)).getAttribute("aria-current")).toBe("true")

  const search = await within(picker).findByRole("combobox", { name: "Search models" })
  await user.type(search, "test think")

  await waitFor(() =>
    expect(
      within(picker)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["Thinker"]),
  )

  await user.keyboard("{Enter}")

  await within(draft).findByRole("button", { name: "pi: Thinker" })
})

it("opens on the last Thread's Sandbox when Sandbox providers and Threads load after the checkouts", async () => {
  const loaded = Deferred.makeUnsafe<void>()
  const modelPlaces: Array<string> = []
  const last = lastWith({ place: SandboxPlace.make({ providerId: "fake" }) })
  const { ListSandboxProviders, ...branches } = sandbox()

  newThread([linkedCheckout(greeter), followed(greeter)], {
    ...branches,
    ListLocalCheckouts: (payload, options) =>
      Effect.ensuring(passThrough(payload, options), Deferred.done(loaded, Exit.void)),
    WatchThreads: () =>
      threadChanges(Stream.fromEffect(Deferred.await(loaded).pipe(Effect.as([last])))),
    ListSandboxProviders: () => Deferred.await(loaded).pipe(Effect.andThen(ListSandboxProviders())),
    WatchHarnesses: (payload) => {
      modelPlaces.push(placeKey(payload.place))

      return usableHarnesses()
    },
  })

  const draft = await findDraft()
  const where = within(draft).getByRole("combobox", { name: "Where the Thread runs" })
  expect(within(where).getByText("Fake Sandboxes")).toBeTruthy()
  expect(within(draft).queryByRole("combobox", { name: "Permission mode" })).toBeNull()
  expect(modelPlaces).not.toContain(placeKey(localPlace))
})

it("keeps the New Thread region on screen when first switching to a Sandbox", async () => {
  const { user } = newThread(
    [linkedCheckout(greeter), followed(greeter)],
    sandbox({ defaultBranch: "trunk" }),
  )

  const draft = await findDraft()
  await user.click(await within(draft).findByRole("combobox", { name: "Where the Thread runs" }))
  const sandboxOption = await screen.findByRole("option", { name: "Fake Sandboxes" })
  let vanished = false

  const observer = new MutationObserver(() => {
    if (screen.queryByRole("region", { name: "New Thread" }) === null) vanished = true
  })

  observer.observe(document.body, { childList: true, subtree: true })
  await user.click(sandboxOption)

  await waitFor(() =>
    expect(
      within(
        within(newThreadDraft()).getByRole("combobox", { name: "Where the Thread runs" }),
      ).getByText("Fake Sandboxes"),
    ).toBeTruthy(),
  )
  observer.disconnect()
  expect(vanished).toBe(false)
})
