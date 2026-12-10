import { shortSha } from "@glass/contracts"
import { Effect } from "effect"
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import { WebSocketServer } from "ws"
import { GLASS_MCP_PREFIX } from "../../server/src/agentHost/toolCalls"
import { bundledPi } from "../../server/test/demoThread"
import { type FakeModelRequest, textOf } from "../../server/test/fakeModelProvider"
import { installFakeSandboxProvider } from "../../server/test/fakeSandboxProvider"
import { seedClone } from "../../server/test/gitRepositories"
import { portOf } from "../../server/test/ports"
import type { Page } from "@playwright/test"
import { sandboxBrowserPartition } from "@glass/contracts/desktop"
import { expect, test as glass } from "./glass"

const repository = { owner: "glass-demo", repo: "greeter" }

const reply = "Finished while you were away."

const checkedReply = "Checked the app in the Browser pane."

const isRunning = (pid: number) => {
  try {
    process.kill(pid, 0)

    return true
  } catch {
    return false
  }
}

const skill = (name: string, description: string) =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\nUse ${name} well.\n`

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

test("starts a Sandbox Thread, and fills in what it missed while its connection was down", async ({
  pi: { model },
  sandboxes,
  startPiSandboxThread,
  window,
}, testInfo) => {
  testInfo.setTimeout(90_000)
  const threadId = await startPiSandboxThread()
  await sandboxes.dropConnections(threadId)
  await expect(
    window
      .getByRole("navigation", { name: "Threads list" })
      .getByRole("link", { description: /Can't reach its Sandbox/ }),
  ).toBeVisible()

  await Effect.runPromise(model.release({ output: reply }))
  sandboxes.reconnect(threadId)

  const transcript = window.getByRole("region", { name: "Transcript" })
  await expect(transcript).toContainText(reply)
  await expect(transcript).toContainText(/Done in/)
  await expect(window.getByText(/Can't reach its Sandbox/)).toHaveCount(0)
})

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

test("shows localhost from a Sandbox Thread's own Sandbox, with sign-ins kept apart, and says when the Sandbox is stopped", async ({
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

const toolResults = ({ messages }: FakeModelRequest) =>
  messages.filter(({ role }) => role === "tool")

test("lets a Sandbox Thread's agent open and picture localhost in its Browser pane, until the user takes over the browser", async ({
  pi: { model },
  sandboxApp,
  startPiSandboxThread,
  window,
}, testInfo) => {
  testInfo.setTimeout(120_000)
  const threadId = await startPiSandboxThread()
  const app = `http://${sandboxApp}/`
  const asked: Array<FakeModelRequest> = []

  const calls = [
    { name: "open_browser", arguments: { url: app } },
    { name: "screenshot_browser", arguments: {} },
    { name: "open_browser", arguments: { url: `${app}again` } },
  ]

  const browsing = (input: FakeModelRequest) => {
    asked.push(input)
    const next = calls[toolResults(input).length]

    return next === undefined
      ? [{ text: checkedReply }]
      : [
          {
            toolCall: {
              id: `browser-${asked.length}`,
              name: `${GLASS_MCP_PREFIX}${next.name}`,
              arguments: next.arguments,
            },
          },
        ]
  }

  await Effect.runPromise(
    model.release({ reply: browsing, hang: (input) => toolResults(input).length === 2 }),
  )
  await Effect.runPromise(model.received(3))

  const pane = window.getByRole("complementary", { name: "Browser" })
  await expect(pane.getByRole("heading")).toHaveText("Live from the Sandbox, no sign-in")

  const page = window.locator("webview")
  await expect(page).toHaveAttribute("partition", sandboxBrowserPartition(threadId))
  await expect.poll(async () => (await page.boundingBox())?.x).toBeGreaterThan(0)
  const frame = await page.boundingBox()
  await window.mouse.click(frame!.x + frame!.width / 2, frame!.y + frame!.height / 2)
  await expect(pane.getByText("You took over the browser.")).toBeVisible()

  await Effect.runPromise(model.release({ reply: browsing }))
  await expect(window.getByRole("region", { name: "Transcript" })).toContainText(checkedReply)

  const [opened, pictured, refused] = toolResults(asked.at(-1)!).map(textOf)

  expect(opened).toContain(app)
  expect(pictured).toMatch(/Picture id [\da-f-]+\./)
  expect(refused).toContain("The user took over the browser")
  expect(
    asked
      .at(-1)!
      .messages.flatMap(({ content }) => (Array.isArray(content) ? content : []))
      .filter(({ image_url }) => image_url?.url.startsWith("data:image/png;base64,") === true),
  ).toHaveLength(1)
})

test("lets a Sandbox Thread's agent picture its Browser page while the user looks elsewhere in Glass", async ({
  pi: { model },
  sandboxApp,
  startPiSandboxThread,
  window,
}, testInfo) => {
  testInfo.setTimeout(120_000)
  await startPiSandboxThread()
  await window.getByRole("link", { name: "Settings" }).click()
  const asked: Array<FakeModelRequest> = []

  const calls = [
    { name: "open_browser", arguments: { url: `http://${sandboxApp}/` } },
    { name: "screenshot_browser", arguments: {} },
  ]

  await Effect.runPromise(
    model.release({
      reply: (input) => {
        asked.push(input)
        const next = calls[toolResults(input).length]

        return next === undefined
          ? [{ text: checkedReply }]
          : [
              {
                toolCall: {
                  id: `browser-${asked.length}`,
                  name: `${GLASS_MCP_PREFIX}${next.name}`,
                  arguments: next.arguments,
                },
              },
            ]
      },
    }),
  )
  await expect.poll(() => asked.length, { timeout: 90_000 }).toBe(3)

  const [, pictured] = toolResults(asked.at(-1)!).map(textOf)

  expect(pictured).toMatch(/Picture id [\da-f-]+\./)
})

// Flaky: failed once in a full e2e run on Windows, then passed in 17 reruns; error not kept.
test.skip("removes a Sandbox Thread after pi has run, deleting its Sandbox and stopping its host", async ({
  home,
  pi: { model },
  sandboxes,
  startPiSandboxThread,
  window,
}, testInfo) => {
  testInfo.setTimeout(90_000)
  const threadId = await startPiSandboxThread()
  await Effect.runPromise(model.release({ output: reply }))
  await expect(window.getByRole("region", { name: "Transcript" })).toContainText(/Done in/)
  const { pid } = sandboxes.host(threadId)
  const list = window.getByRole("navigation", { name: "Threads list" })
  await list.getByRole("button", { name: /^Remove / }).click()

  await expect.poll(() => existsSync(join(home, "sandboxes", threadId))).toBe(false)
  await expect(window.getByText(/Couldn't remove/)).toHaveCount(0)
  await expect(list.getByRole("link")).toHaveCount(0)
  expect(isRunning(pid)).toBe(false)
})

test("gives a Sandbox Thread a Skill pack and the Local skills, and shows both", async ({
  github,
  home,
  pi: { model },
  window,
}, testInfo) => {
  testInfo.setTimeout(90_000)
  await window.setViewportSize({ width: 1280, height: 800 })
  github.seedBranches(repository, { defaultBranch: "main", branches: ["main"] })

  const commit = github.pushRepository({ owner: "acme", repo: "skills" }, "main", {
    "team/architect/SKILL.md": skill("architect", "Shape a design."),
  })

  const dotfiles = join(home, "dotfiles", "grilling")
  mkdirSync(dotfiles, { recursive: true })
  writeFileSync(join(dotfiles, "SKILL.md"), skill("grilling", "Ask hard questions."))
  mkdirSync(join(home, ".agents", "skills"), { recursive: true })
  symlinkSync(dotfiles, join(home, ".agents", "skills", "grilling"))

  await window.getByRole("link", { name: "Settings" }).click()
  await window.getByRole("textbox", { name: "Repository", exact: true }).fill("glass-demo/greeter")
  await window.getByRole("button", { name: "Follow" }).click()
  await expect(window.getByRole("list", { name: "Followed repositories" })).toContainText(
    "glass-demo/greeter",
  )
  await window
    .getByRole("textbox", { name: "GitHub URL" })
    .fill("https://github.com/acme/skills/tree/main/team")
  await window.getByRole("button", { name: "Preview" }).click()
  await window.getByRole("button", { name: "Add pack" }).click()
  await expect(window.getByRole("list", { name: "Skill packs" })).toContainText("team")

  await window.getByRole("link", { name: "Threads" }).click()
  await window.getByRole("combobox", { name: "Where the Thread runs" }).click()
  await window.getByRole("option", { name: "Fake Sandboxes" }).click()
  await expect(window.getByRole("combobox", { name: "Base branch" })).toContainText("main")
  await window.getByRole("button", { name: /^Claude Code:/ }).click()
  await window
    .getByRole("group", { name: "Agent harness" })
    .getByRole("button", { name: "pi" })
    .click()
  await window.keyboard.press("Escape")
  await window.getByRole("combobox", { name: "Skill packs" }).click()
  await window.getByRole("option", { name: "team" }).click()
  await window.keyboard.press("Escape")
  await window.getByRole("checkbox", { name: "Local skills" }).click()
  const message = window.getByRole("textbox", { name: "Message" })
  await message.fill("Keep working")
  await message.press("Enter")

  await Effect.runPromise(model.received(1))
  await message.pressSequentially("/skill:")
  const commands = window.getByRole("listbox", { name: "Commands" })
  await expect(commands).toContainText("/skill:architect")
  await expect(commands).toContainText("/skill:grilling")

  await expect(
    window
      .getByRole("complementary", { name: "Details" })
      .getByText(`team @ ${shortSha(commit)} · Local skills`),
  ).toBeVisible()
})
