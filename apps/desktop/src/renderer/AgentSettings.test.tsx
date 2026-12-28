// @vitest-environment happy-dom
import { defaultReviewPrompt, SettingsError } from "@glass/contracts"
import { cleanup, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { Effect, Stream, SubscriptionRef } from "effect"
import { afterEach, expect, it } from "vite-plus/test"
import { AgentReviewSettings, TourSettings } from "./AgentSettings"
import { backendLayerAtom } from "./backend"
import { type Handlers, hold, next, testLayer, type HeldCall } from "../../test/testBackend"
import { RegistryProvider } from "../../test/registry"
import { choice, modelOption, usableHarnesses } from "../../test/threadApp"

afterEach(cleanup)

type EngineSettingsSave = HeldCall<"SetEngineSettings">

type PromptSave = HeldCall<"SetReviewPrompt">

const settled = (field: HTMLElement) =>
  waitFor(() => expect(field.closest("[aria-busy]")?.getAttribute("aria-busy")).toBe("false"))

const mount = (handlers: Partial<Handlers> = {}) => {
  const backend = testLayer({ handlers: { WatchHarnesses: () => usableHarnesses(), ...handlers } })

  const tree = (show: boolean) => (
    <RegistryProvider initialValues={[[backendLayerAtom, backend]]}>
      {show && (
        <>
          <TourSettings />
          <AgentReviewSettings />
        </>
      )}
    </RegistryProvider>
  )

  const view = render(tree(true))

  return {
    user: userEvent.setup(),
    show: (show: boolean) => view.rerender(tree(show)),
  }
}

const openTourEngine = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  const tours = within(await screen.findByRole("region", { name: "Tours" }))
  await user.click(await tours.findByRole("button", { name }))

  return { tours, picker: await screen.findByRole("dialog") }
}

it("saves each chosen harness and model immediately, without saving other settings", async () => {
  const saves: Array<EngineSettingsSave> = []
  const prompts: Array<PromptSave> = []
  const { user } = mount({ SetEngineSettings: hold(saves), SetReviewPrompt: hold(prompts) })
  const { tours, picker } = await openTourEngine(user, "Claude Code: Opus 5.5")

  await user.click(choice(picker, "Agent harness", "pi"))
  const harness = await next(saves)
  expect(harness.payload).toEqual({
    feature: "tours",
    engineSettings: { harness: "pi", model: null, effort: null },
  })
  const engine = tours.getByRole("group", { name: "Tour engine" })
  expect(engine.closest("[aria-busy]")?.getAttribute("aria-busy")).toBe("true")
  harness.proceed()
  await settled(engine)

  expect(tours.getByRole("button", { name: "pi: gpt-test" })).toBeDefined()
  await user.click(await modelOption("Thinker"))
  const model = await next(saves)
  expect(model.payload.engineSettings).toEqual({
    harness: "pi",
    model: "glass-test/thinker",
    effort: null,
  })
  model.proceed()
  await settled(engine)
  expect(tours.getByRole("button", { name: "pi: Thinker" })).toBeDefined()
  expect(prompts).toHaveLength(0)
})

it("refuses an empty prompt, saves edits trimmed on blur, and restores the default immediately", async () => {
  const prompts: Array<PromptSave> = []
  const { user } = mount({ SetReviewPrompt: hold(prompts) })
  const box = await screen.findByRole("textbox", { name: "Review prompt" })
  await user.clear(box)
  await user.click(screen.getByRole("heading", { name: "Agent reviews" }))
  expect(prompts).toHaveLength(0)
  expect(
    screen.getByText("Write a review prompt. Agent reviews need it to know how you review."),
  ).toBeDefined()

  await user.type(box, "  Look only at naming.\n")
  expect(prompts).toHaveLength(0)
  await user.click(screen.getByRole("heading", { name: "Agent reviews" }))
  const edit = await next(prompts)
  expect(edit.payload).toEqual({ prompt: "Look only at naming." })
  edit.proceed()
  await waitFor(() => expect(box).toHaveProperty("value", "Look only at naming."))
  await settled(box)

  await user.click(
    within(screen.getByRole("region", { name: "Agent reviews" })).getByRole("button", {
      name: "Restore default",
    }),
  )
  const restore = await next(prompts)
  expect(restore.payload).toEqual({ prompt: defaultReviewPrompt })
  restore.proceed()
  await waitFor(() => expect(box).toHaveProperty("value", defaultReviewPrompt))
})

it.each([
  ["Tours", "Tour engine", "tours"],
  ["Agent reviews", "Agent review engine", "agentReviews"],
])("offers Codex for %s", async (region, group, feature) => {
  const saves: Array<EngineSettingsSave> = []
  const { user } = mount({ SetEngineSettings: hold(saves) })
  const engine = within(await screen.findByRole("region", { name: region }))

  await user.click(
    await within(await engine.findByRole("group", { name: group })).findByRole("button"),
  )
  await user.click(choice(await screen.findByRole("dialog"), "Agent harness", "Codex"))

  const save = await next(saves)
  expect(save.payload).toEqual({
    feature,
    engineSettings: { harness: "codex", model: null, effort: null },
  })
  save.proceed()
})

it("keeps failed edits visible and retries them without repeating another setting's save", async () => {
  const saves: Array<EngineSettingsSave> = []
  const prompts: Array<PromptSave> = []
  const { user } = mount({ SetEngineSettings: hold(saves), SetReviewPrompt: hold(prompts) })
  const { tours, picker } = await openTourEngine(user, "Claude Code: Opus 5.5")
  await user.click(choice(picker, "Agent harness", "pi"))
  const saving = await next(saves)
  saving.answer(Effect.fail(new SettingsError({ message: "Disk full." })))
  expect((await tours.findByRole("alert")).textContent).toContain("Disk full.")
  expect(tours.getByRole("button", { name: "pi: gpt-test" })).toBeDefined()
  await user.click(tours.getByRole("button", { name: "Retry" }))
  const retry = await next(saves)
  expect(retry.payload).toEqual(saving.payload)
  retry.proceed()
  await waitFor(() => expect(tours.queryByRole("alert")).toBeNull())
  expect(prompts).toHaveLength(0)
})

it("keeps an unfinished edit when leaving Settings and returning", async () => {
  const { show, user } = mount()
  const box = await screen.findByRole("textbox", { name: "Review prompt" })
  await user.clear(box)
  show(false)
  show(true)
  expect(await screen.findByRole("textbox", { name: "Review prompt" })).toHaveProperty("value", "")
})

it("keeps the field when reading its setting again fails", async () => {
  const settings = await Effect.runPromise(SubscriptionRef.make(0))
  let reads = 0

  mount({
    WatchSettingsChanges: () => SubscriptionRef.changes(settings).pipe(Stream.as(undefined)),
    GetReviewPrompt: () =>
      Effect.suspend(() =>
        ++reads === 1
          ? Effect.succeed("Look only at naming.")
          : Effect.fail(new SettingsError({ message: "Couldn't read settings." })),
      ),
  })

  const box = await screen.findByRole("textbox", { name: "Review prompt" })
  await Effect.runPromise(SubscriptionRef.set(settings, 1))
  await waitFor(() => expect(reads).toBe(2))
  expect(screen.getByRole("textbox", { name: "Review prompt" })).toBe(box)
  expect(box).toHaveProperty("value", "Look only at naming.")
})

it("follows later changes after reading a saved prompt back fails", async () => {
  const settings = await Effect.runPromise(SubscriptionRef.make(0))
  let stored = "Look only at naming."
  let failing = false

  const { user } = mount({
    WatchSettingsChanges: () => SubscriptionRef.changes(settings).pipe(Stream.as(undefined)),
    GetReviewPrompt: () =>
      Effect.suspend(() =>
        failing
          ? Effect.fail(new SettingsError({ message: "Couldn't read settings." }))
          : Effect.succeed(stored),
      ),
    SetReviewPrompt: ({ prompt }) =>
      Effect.sync(() => {
        stored = prompt
        failing = true

        return prompt
      }),
  })

  const box = await screen.findByRole("textbox", { name: "Review prompt" })
  await user.type(box, " And tests.")
  await user.click(screen.getByRole("heading", { name: "Agent reviews" }))
  await waitFor(() => expect(failing).toBe(true))
  await settled(box)
  expect(box).toHaveProperty("value", "Look only at naming. And tests.")

  stored = "Changed by the Global chat."
  failing = false
  await Effect.runPromise(SubscriptionRef.set(settings, 1))
  await waitFor(() => expect(box).toHaveProperty("value", stored))
})

it("keeps a visible harness chosen while the previous model saves", async () => {
  const saves: Array<EngineSettingsSave> = []
  const { user } = mount({ SetEngineSettings: hold(saves) })
  await openTourEngine(user, "Claude Code: Opus 5.5")
  await user.click(await modelOption("Sonnet 5.5"))
  const { tours, picker } = await openTourEngine(user, "Claude Code: Sonnet 5.5")
  await user.click(choice(picker, "Agent harness", "pi"))
  expect(await tours.findByRole("button", { name: "pi: gpt-test" })).toBeDefined()

  const previous = await next(saves)
  expect(previous.payload.engineSettings).toEqual({
    harness: "claude-code",
    model: "sonnet",
    effort: null,
  })
  expect(saves).toHaveLength(0)
  previous.proceed()

  const latest = await next(saves)
  expect(latest.payload.engineSettings).toEqual({ harness: "pi", model: null, effort: null })
  latest.proceed()
  await settled(tours.getByRole("group", { name: "Tour engine" }))
})

it("saves the latest committed prompt after an earlier write fails, even after leaving Settings", async () => {
  const saves: Array<PromptSave> = []
  const { show, user } = mount({ SetReviewPrompt: hold(saves) })
  const box = await screen.findByRole("textbox", { name: "Review prompt" })
  const leaveField = () => user.click(screen.getByRole("heading", { name: "Agent reviews" }))
  await user.type(box, " First edit.")
  await leaveField()
  const first = await next(saves)

  await user.type(box, " Second edit.")
  await leaveField()
  await user.type(box, " Latest edit.")
  await leaveField()
  expect(saves).toHaveLength(0)
  show(false)
  first.answer(Effect.fail(new SettingsError({ message: "First write failed." })))

  const latest = await next(saves)
  expect(latest.payload.prompt).toBe(`${defaultReviewPrompt} First edit. Second edit. Latest edit.`)
  latest.proceed()
  show(true)
  const reviews = within(await screen.findByRole("region", { name: "Agent reviews" }))
  const returned = await screen.findByRole("textbox", { name: "Review prompt" })
  await settled(returned)
  expect(returned).toHaveProperty("value", latest.payload.prompt)
  expect(reviews.queryByRole("alert")).toBeNull()
})

it("retains the last successful value when a later queued write fails", async () => {
  const saves: Array<PromptSave> = []
  const { user } = mount({ SetReviewPrompt: hold(saves) })
  const box = await screen.findByRole("textbox", { name: "Review prompt" })
  const leaveField = () => user.click(screen.getByRole("heading", { name: "Agent reviews" }))
  await user.type(box, " First edit.")
  await leaveField()
  const first = await next(saves)
  await user.type(box, " Second edit.")
  await leaveField()
  first.proceed()
  const second = await next(saves)
  second.answer(Effect.fail(new SettingsError({ message: "Second write failed." })))
  const reviews = within(await screen.findByRole("region", { name: "Agent reviews" }))
  expect((await reviews.findByRole("alert")).textContent).toContain("Second write failed.")

  await user.clear(box)
  await user.type(box, first.payload.prompt)
  await leaveField()
  expect(saves).toHaveLength(0)
  expect(reviews.queryByRole("alert")).toBeNull()
  expect(box).toHaveProperty("value", first.payload.prompt)
})
