import { localPlace } from "@glass/contracts"
import type { ElectronApplication, Page } from "@playwright/test"
import { join } from "node:path"
import { glassTool } from "../../server/test/demoScript"
import {
  type FakeModelDelta,
  type FakeModelRequest,
  lastUserText,
  runCommands,
} from "../../server/test/fakeModelProvider"
import { gitIn, seedClone } from "../../server/test/gitRepositories"
import { choosePiIn, expect, test } from "./glass"

const repository = { owner: "glass-demo", repo: "greeter" }

const brief = "Get a greeting written."

const task = "Write greeting.txt and commit it."

const threadName = "Write the greeting"

const finished = "Done."

const longBrief = "Get the settings gathered."

const longThreadName = "Gather the settings"

const paragraphs = (about: string) =>
  Array.from({ length: 40 }, (_, index) => `${about} ${index + 1}.`).join("\n\n")

const longTask = `Gather the settings.\n\n${paragraphs("Setting")}`

const startThread = (name: string, message: string): FakeModelDelta => ({
  toolCall: {
    id: "start",
    ...glassTool("create_thread", {
      repository,
      baseBranch: "main",
      place: localPlace,
      harness: "pi",
      model: null,
      effort: null,
      name,
      message,
    }),
  },
})

const reply = (input: FakeModelRequest): ReadonlyArray<FakeModelDelta> => {
  const asked = lastUserText(input)

  if (asked.includes("<glass_update>"))
    return [
      {
        text: asked.includes(`<last_message>\n${finished}`)
          ? "The greeting is written."
          : "Unexpected Update.",
      },
    ]

  for (const [told, started] of [
    [brief, startThread(threadName, task)],
    [longBrief, startThread(longThreadName, longTask)],
  ] as const)
    if (asked.includes(told))
      return input.messages.at(-1)?.role === "tool"
        ? [{ text: "I started a Thread for it." }]
        : [started]

  if (asked.includes(longTask)) return [{ text: paragraphs("Gathered") }]

  return runCommands({
    [task]:
      "echo hello > greeting.txt && git add greeting.txt && git -c user.name=Demo -c user.email=demo@example.com commit -qm 'Add a greeting'",
  })(input)
}

test.use({ piModel: { reply } })

const tellNewLead = async (
  app: ElectronApplication,
  window: Page,
  checkout: string,
  text: string,
) => {
  await window.getByRole("link", { name: "Threads" }).click()
  await window.getByRole("button", { name: "New Lead" }).click()
  const dialog = window.getByRole("dialog", { name: "New Lead" })
  await dialog.getByRole("textbox", { name: "Lead name" }).fill("Greeter")
  await choosePiIn(app, window, dialog, checkout)
  await dialog.getByRole("button", { name: "Start Lead" }).click()
  await expect(dialog).toBeHidden()

  const message = window.getByRole("textbox", { name: "Message" })
  await message.fill(text)
  await message.press("Enter")
}

test("a Lead's pi starts a Thread, which works in its own worktree, and hears when it finishes", async ({
  app,
  home,
  window,
}) => {
  const { checkout } = seedClone(join(home, "repositories"), repository.owner, repository.repo)

  await tellNewLead(app, window, checkout, brief)

  await expect(window.getByText("The greeting is written.", { exact: true })).toBeVisible()

  await window
    .getByRole("list", { name: "Threads of Greeter" })
    .getByRole("link", { name: threadName })
    .click()
  await expect(window.getByText(finished, { exact: true })).toBeVisible()

  expect(gitIn(checkout, "log", "--format=%s", "--branches=agent/*", "--not", "main")).toBe(
    "Add a greeting",
  )
  expect(gitIn(checkout, "status", "--porcelain")).toBe("")
})

test("a Lead's long task stays on screen when it's closed from its end", async ({
  app,
  home,
  window,
}) => {
  const { checkout } = seedClone(join(home, "repositories"), repository.owner, repository.repo)
  await tellNewLead(app, window, checkout, longBrief)

  await window
    .getByRole("list", { name: "Threads of Greeter" })
    .getByRole("link", { name: longThreadName })
    .click()
  await expect(window.getByText("Gathered 40.", { exact: true })).toBeVisible()

  const bubble = window.getByRole("button", { name: /^From Greeter/ })
  await bubble.click()
  const showLess = window.getByRole("button", { name: "Show less" })
  await expect(async () => {
    await showLess.scrollIntoViewIfNeeded()
    await expect(showLess).toBeInViewport({ ratio: 1, timeout: 500 })
    await expect(bubble).not.toBeInViewport({ timeout: 500 })
  }).toPass()
  await showLess.click()

  await expect(window.getByText("Setting 40.", { exact: true })).toBeHidden()
  await expect(bubble).toBeInViewport({ ratio: 1 })
})
