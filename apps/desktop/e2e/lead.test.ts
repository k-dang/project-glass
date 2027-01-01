import { localPlace } from "@glass/contracts"
import { join } from "node:path"
import { glassTool } from "../../server/test/demoScript"
import {
  type FakeModelDelta,
  type FakeModelRequest,
  lastUserText,
} from "../../server/test/fakeModelProvider"
import { gitIn, seedClone } from "../../server/test/gitRepositories"
import { choosePiIn, expect, test } from "./glass"

const repository = { owner: "glass-demo", repo: "greeter" }

const brief = "Get a greeting written."

const task = "Write greeting.txt and commit it."

const threadName = "Write the greeting"

const finished = "Committed greeting.txt."

const reply = (input: FakeModelRequest): ReadonlyArray<FakeModelDelta> => {
  const asked = lastUserText(input)
  const calledTool = input.messages.at(-1)?.role === "tool"

  if (asked.includes("<glass_update>"))
    return [{ text: asked.includes(finished) ? "The greeting is written." : "Unexpected Update." }]

  if (asked.includes(brief))
    return calledTool
      ? [{ text: "I started a Thread for it." }]
      : [
          {
            toolCall: {
              id: "start",
              ...glassTool("create_thread", {
                repository,
                baseBranch: "main",
                place: localPlace,
                harness: "pi",
                model: null,
                effort: null,
                name: threadName,
                message: task,
              }),
            },
          },
        ]

  return calledTool
    ? [{ text: finished }]
    : [
        {
          toolCall: {
            id: "write",
            name: "bash",
            arguments: {
              command:
                "echo hello > greeting.txt && git add greeting.txt && git -c user.name=Demo -c user.email=demo@example.com commit -qm 'Add a greeting'",
            },
          },
        },
      ]
}

test.use({ piModel: { reply } })

test("a Lead's pi starts a Thread, which works in its own worktree, and hears when it finishes", async ({
  app,
  home,
  window,
}) => {
  const { checkout } = seedClone(join(home, "repositories"), repository.owner, repository.repo)

  await window.getByRole("link", { name: "Threads" }).click()
  await window.getByRole("button", { name: "New Lead" }).click()
  const dialog = window.getByRole("dialog", { name: "New Lead" })
  await dialog.getByRole("textbox", { name: "Lead name" }).fill("Greeter")
  await choosePiIn(app, window, dialog, checkout)
  await dialog.getByRole("button", { name: "Start Lead" }).click()
  await expect(dialog).toBeHidden()

  const message = window.getByRole("textbox", { name: "Message" })
  await message.fill(brief)
  await message.press("Enter")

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
