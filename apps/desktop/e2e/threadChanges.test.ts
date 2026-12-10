import { join } from "node:path"
import { runCommands } from "../../server/test/fakeModelProvider"
import { seedClone } from "../../server/test/gitRepositories"
import { expect, test } from "./glass"

test.use({
  piModel: {
    reply: runCommands({
      "Write a note": "printf 'hello from the agent\\n' > notes.txt",
      "Write another": "printf 'a second note\\n' > more.txt",
    }),
  },
})

// Flaky: in CI on PR #580 the "changed files since you opened these changes" note never showed in 20s; passed on rerun.
test.skip("reviews a local Thread's changes in a pane beside its Chat, held still until moved to the latest", async ({
  app,
  home,
  window,
}, testInfo) => {
  testInfo.setTimeout(90_000)
  await window.setViewportSize({ width: 1280, height: 800 })
  const { checkout } = seedClone(join(home, "repositories"), "glass-demo", "greeter")

  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, checkout)

  await window.getByRole("link", { name: "Threads" }).click()
  await window.getByRole("combobox", { name: "Repository" }).click()
  await window.getByRole("option", { name: "Choose folder…" }).click()
  await expect(window.getByRole("combobox", { name: "Base branch" })).toContainText("main")
  await window.getByRole("button", { name: /^Claude Code:/ }).click()
  await window
    .getByRole("group", { name: "Agent harness" })
    .getByRole("button", { name: "pi" })
    .click()
  await window.keyboard.press("Escape")
  await expect(window.getByRole("button", { name: /^pi:/ })).toBeVisible()
  const message = window.getByRole("textbox", { name: "Message" })
  await message.fill("Write a note")
  await message.press("Enter")
  await expect(window.getByText(/^Done in/)).toBeVisible()

  const details = window.getByRole("complementary", { name: "Details" })
  await details.getByRole("button", { name: "Changes" }).click()
  const changes = window.getByRole("complementary", { name: "Changes" })
  await changes.getByRole("button", { name: "Show notes.txt" }).click()
  await expect(changes.getByText("hello from the agent")).toBeVisible()

  await message.fill("Write another")
  await message.press("Enter")
  await expect(window.getByText(/^Done in/)).toHaveCount(2)

  await expect(changes.getByRole("note")).toContainText(
    "changed files since you opened these changes",
  )
  await expect(changes.getByText("more.txt")).toHaveCount(0)

  await changes.getByRole("button", { name: "Show latest" }).click()
  await expect(changes.getByText("more.txt")).toBeVisible()
  await changes.getByRole("button", { name: "Expand all files" }).click()
  await expect(changes.getByText("a second note")).toBeVisible()
  await expect(changes.getByText("hello from the agent")).toBeVisible()
})
