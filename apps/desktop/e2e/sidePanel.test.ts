import { join } from "node:path"
import { seedClone } from "../../server/test/gitRepositories"
import { expect, startPiThread, test } from "./glass"

test.use({ piModel: { output: "Done." } })

test("resizes the side panel when dragged from over the chat's scrollbar", async ({
  app,
  home,
  window,
}) => {
  const { checkout } = seedClone(join(home, "repositories"), "glass-demo", "greeter")
  await startPiThread(app, window, checkout)
  await expect(window.getByText("Done.", { exact: true })).toBeVisible()
  await window.getByRole("button", { name: "Show side panel" }).click()

  const edge = window.getByRole("separator", { name: "Resize the Side panel" })
  const left = () => edge.evaluate((element) => element.getBoundingClientRect().x)
  const start = await left()

  await window.mouse.move(start - 3, 400)
  await window.mouse.down()
  await window.mouse.move(start + 97, 400, { steps: 5 })
  await window.mouse.up()

  await expect.poll(left).toBeCloseTo(start + 100, 0)
})
