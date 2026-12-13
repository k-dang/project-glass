import { Effect } from "effect"
import { createServer } from "node:http"
import { join } from "node:path"
import { WebSocketServer } from "ws"
import { bundledPi } from "../../server/test/demoThread"
import { installFakeSandboxProvider } from "../../server/test/fakeSandboxProvider"
import { seedClone } from "../../server/test/gitRepositories"
import { portOf } from "../../server/test/ports"
import type { Page } from "@playwright/test"
import { expect, test as glass } from "./glass"

const repository = { owner: "glass-demo", repo: "greeter" }

const reply = "Finished while you were away."

const appPage = `<!doctype html>
<title>Loading</title>
<script>
  const signIn = document.cookie || "no sign-in"
  document.cookie = "signed-in=yes; max-age=3600"
  new WebSocket("ws://" + location.host + "/live").onmessage = ({ data }) => {
    document.title = data + ", " + signIn
  }
</script>`

const test = glass.extend<{
  sandboxes: ReturnType<typeof installFakeSandboxProvider>
  followedGreeter: void
  startPiSandboxThread: () => Promise<string>
  sandboxApp: string
}>({
  // oxlint-disable-next-line no-empty-pattern -- Playwright reads a fixture's dependencies from it.
  sandboxApp: async ({}, use) => {
    const server = createServer((_request, response) =>
      response.writeHead(200, { "content-type": "text/html" }).end(appPage),
    )

    const live = new WebSocketServer({ server, path: "/live" })
    live.on("connection", (socket) => socket.send("Live from the Sandbox"))

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    await use(`localhost:${portOf(server)}`)

    for (const socket of live.clients) socket.terminate()

    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  },
  sandboxes: [
    async ({ home }, use) => {
      const { origin } = seedClone(join(home, "repositories"), repository.owner, repository.repo)

      const sandboxes = installFakeSandboxProvider(home, {
        root: join(home, "sandboxes"),
        cloneFrom: origin,
        piCommand: bundledPi,
        claudeCommand: "glass-missing-claude",
        home: join(home, "sandbox-home"),
      })

      await use(sandboxes)
      await sandboxes.stopHosts()
    },
    { auto: true },
  ],
  followedGreeter: async ({ github, window }, use) => {
    github.seedBranches(repository, { defaultBranch: "main", branches: ["main"] })

    await window.getByRole("link", { name: "Settings" }).click()
    await window
      .getByRole("textbox", { name: "Repository", exact: true })
      .fill("glass-demo/greeter")
    await window.getByRole("button", { name: "Follow" }).click()
    await expect(window.getByRole("list", { name: "Followed repositories" })).toContainText(
      "glass-demo/greeter",
    )
    await use()
  },
  startPiSandboxThread: async ({ followedGreeter: _followed, pi: { model }, window }, use) => {
    let started = 0

    await use(async () => {
      await window.getByRole("link", { name: "Threads" }).click()
      await window.getByRole("link", { name: "New Thread" }).click()
      await window.getByRole("combobox", { name: "Where the Thread runs" }).click()
      await window.getByRole("option", { name: "Fake Sandboxes" }).click()
      await expect(window.getByRole("combobox", { name: "Base branch" })).toContainText("main")

      const claudeCode = window.getByRole("button", { name: /^Claude Code:/ })

      if (await claudeCode.isVisible()) {
        await claudeCode.click()
        await window
          .getByRole("group", { name: "Agent harness" })
          .getByRole("button", { name: "pi" })
          .click()
        await window.keyboard.press("Escape")
      }

      const before = window.url()
      const message = window.getByRole("textbox", { name: "Message" })
      await message.fill("Keep working")
      await message.press("Enter")

      await Effect.runPromise(model.received(++started))
      await expect.poll(() => window.url()).not.toBe(before)
      const threadId = /#\/threads\/([^/?]+)/.exec(window.url())?.[1]

      if (threadId === undefined || threadId === "new")
        throw new Error(`No Thread in ${window.url()}`)

      return threadId
    })
  },
})

test.use({ piModel: { output: reply, hang: true } })

const openInBrowserPane = async (window: Page, address: string) => {
  await window.keyboard.press("ControlOrMeta+d")
  await window
    .getByRole("complementary", { name: "Pane picker" })
    .getByRole("button", { name: "Browser" })
    .click()

  const pane = window.getByRole("complementary", { name: "Browser" })
  await pane.getByRole("textbox", { name: "Address" }).fill(address)
  await pane.getByRole("textbox", { name: "Address" }).press("Enter")

  return pane
}

// Flaky: the Browser pane never showed the Sandbox app's page in a CI e2e run (heading stayed "Browser"), and it timed out once in a loaded local run; passed on rerun both times.
test.skip("shows localhost from a Sandbox Thread's own Sandbox, with sign-ins kept apart, and says when the Sandbox is stopped", async ({
  sandboxApp,
  sandboxes,
  startPiSandboxThread,
  window,
}, testInfo) => {
  testInfo.setTimeout(120_000)
  await startPiSandboxThread()
  const first = await openInBrowserPane(window, sandboxApp)

  await expect(first.getByRole("heading")).toHaveText("Live from the Sandbox, no sign-in")
  await first.getByRole("button", { name: "Reload" }).click()
  await expect(first.getByRole("heading")).toHaveText("Live from the Sandbox, signed-in=yes")

  const second = await startPiSandboxThread()
  const pane = await openInBrowserPane(window, sandboxApp)

  await expect(pane.getByRole("heading")).toHaveText("Live from the Sandbox, no sign-in")

  await sandboxes.killHost(second)
  await expect(
    window
      .getByRole("navigation", { name: "Threads list" })
      .getByRole("link", { description: /Can't reach its Sandbox/ }),
  ).toBeVisible()
  await pane.getByRole("button", { name: "Reload" }).click()

  await expect(pane.getByText("This Thread's Sandbox is stopped")).toBeVisible()
})
