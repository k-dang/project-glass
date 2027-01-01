import { globalChatReply } from "../../server/test/fakeGlobalChat"
import { expect, test } from "./glass"

test.use({ piModel: { reply: globalChatReply } })

test("restores the Global chat after Glass restarts, with its waiting Turn cut off", async ({
  window,
  relaunch,
}) => {
  await window.getByRole("button", { name: "Global chat" }).click()
  const chat = window.getByRole("dialog", { name: "Global chat" })
  const message = chat.getByRole("textbox", { name: "Message" })
  await message.fill("Please ask me something")
  await message.press("Enter")

  const question = chat.getByRole("group", { name: "Which files should I look at?" })
  await expect(question).toBeVisible()
  const waiting = chat.getByText("Waiting on you")
  await expect(waiting).toBeInViewport()
  await expect(chat.getByText("Working…")).toBeHidden()

  await window.setViewportSize({ width: 720, height: 480 })
  await chat.getByText("Please ask me something").scrollIntoViewIfNeeded()
  await expect(question).toBeInViewport()

  const restarted = await relaunch()
  await restarted.getByRole("button", { name: "Global chat" }).click()
  const restored = restarted.getByRole("dialog", { name: "Global chat" })

  await expect(restored.getByText("Please ask me something")).toBeVisible()
  await expect(restored.getByText(/Cut off after .+ when Glass lost the Thread/)).toBeVisible()
  await expect(restored.getByText("No longer answerable: its Turn ended.")).toBeVisible()
  await expect(restored.getByText("Waiting on you")).toBeHidden()
})
