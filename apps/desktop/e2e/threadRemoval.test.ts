import { appendFileSync, copyFileSync, existsSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { seedClone } from "../../server/test/gitRepositories"
import { expect, test } from "./glass"

test.use({ piModel: { output: "Done." } })

test("removes a Thread whose worktree has Electron installed", async ({ app, home, window }) => {
  const { checkout } = seedClone(join(home, "repositories"), "glass-demo", "greeter")
  appendFileSync(join(checkout, ".git", "info", "exclude"), "\n*.asar\n")

  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [path] })
  }, checkout)

  await window.getByRole("link", { name: "Threads" }).click()
  await window.getByRole("link", { name: "New Thread" }).click()
  await window.getByRole("combobox", { name: "Repository" }).click()
  await window.getByRole("option", { name: "Choose folder…" }).click()
  await expect(window.getByRole("combobox", { name: "Base branch" })).toContainText("main")

  await window.getByRole("button", { name: /^Claude Code:/ }).click()
  await window
    .getByRole("group", { name: "Agent harness" })
    .getByRole("button", { name: "pi" })
    .click()
  await window.keyboard.press("Escape")

  const message = window.getByRole("textbox", { name: "Message" })
  await message.fill("Say hello")
  await message.press("Enter")
  await expect(window.getByText("Done.", { exact: true })).toBeVisible()

  const worktrees = join(home, ".project-glass", "worktrees", "glass-demo", "greeter", "agent")
  const [name] = readdirSync(worktrees)

  if (name === undefined) throw new Error("The Thread has no worktree")
  const worktree = join(worktrees, name)
  const resources = await app.evaluate(() => process.resourcesPath)
  copyFileSync(join(resources, "default_app.asar"), join(worktree, "default_app.asar"))

  await window.getByRole("button", { name: /^Settle agent\// }).click()
  await window.getByRole("button", { name: "Remove Settled Threads" }).click()
  await window
    .getByRole("alertdialog", { name: "Remove 1 Settled Thread?" })
    .getByRole("button", { name: "Remove Threads" })
    .click()

  const notifications = window.getByRole("region", { name: "Notifications" })
  await expect(notifications.getByText("Removed 1 Settled Thread")).toBeVisible()
  expect(existsSync(worktree)).toBe(false)
  await expect.poll(() => readdirSync(join(home, ".project-glass", "removed"))).toEqual([])
  await expect(window.getByRole("region", { name: "Couldn't remove" })).toHaveCount(0)
})
