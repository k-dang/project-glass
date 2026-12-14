import {
  _electron,
  type ElectronApplication,
  expect,
  type Locator,
  type Page,
  test as base,
  type TestInfo,
} from "@playwright/test"
import { Effect } from "effect"
import { mkdtemp } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { TourAnswer } from "../../server/src/tourPrompt"
import { writeAgentCommands } from "../../server/test/agentCommands"
import { bundledPi } from "../../server/test/demoThread"
import { startFakeAnthropic } from "../../server/test/fakeAnthropic"
import { type FakeModelSettings, fakeModelProvider } from "../../server/test/fakeModelProvider"
import { type FakeGitHub, startFakeGitHub } from "../../server/test/fakeGitHub"
import { type FakePullRequest, VIEWER } from "../../server/test/fakePullRequest"
import { fakeAnthropicEnvironment, pinnedClaude } from "../../server/test/pinnedClaude"
import { removeGlassHome } from "../../server/test/glassHome"

const desktopDir = join(import.meta.dirname, "..")

const electronPath: string = createRequire(import.meta.url)("electron")

const UNINHERITED = new Set(["VITE_DEV_SERVER_URL", "ELECTRON_RUN_AS_NODE", "GLASS_HOME"])

const READY_LIMIT = 30_000

const CLOSE_LIMIT = 20_000

const within = <A>(promise: Promise<A>, limit: number, overrun: () => A) => {
  let timer: NodeJS.Timeout | undefined

  const late = new Promise<A>((resolve) => {
    timer = setTimeout(() => resolve(Promise.resolve().then(overrun)), limit)
  })

  return Promise.race([promise, late]).finally(() => clearTimeout(timer))
}

const ready = async (app: ElectronApplication) => {
  const page = await app.firstWindow()

  await within(page.evaluate("window.glass.backendEndpoint()"), READY_LIMIT, () => {
    throw new Error(`Glass's backend was not ready ${READY_LIMIT / 1000}s after launch`)
  })

  return page
}

const close = (app: ElectronApplication, testInfo: TestInfo) =>
  within(app.close(), CLOSE_LIMIT, () => {
    testInfo.annotations.push({
      type: "warning",
      description: `Glass didn't close within ${CLOSE_LIMIT / 1000}s and was killed`,
    })
    app.process().kill()
  })

interface Claude {
  readonly answer: (tour: TourAnswer) => Promise<void>
  readonly command: string
  readonly environment: Readonly<Record<string, string>>
}

interface Glass {
  readonly home: string
  readonly git: boolean
  readonly github: FakeGitHub
  readonly claude: Claude
  readonly piModel: FakeModelSettings
  readonly pi: {
    readonly command: string
    readonly model: Effect.Success<ReturnType<typeof fakeModelProvider>>
  }
  readonly app: ElectronApplication
  readonly window: Page
  readonly relaunch: () => Promise<Page>
}

const launch = (glass: Pick<Glass, "github" | "claude" | "pi" | "home">) => {
  const { github, claude, pi, home } = glass
  writeAgentCommands(join(home, ".project-glass"), {
    "claude-code": claude.command,
    pi: pi.command,
  })

  const inherited = Object.entries(process.env).flatMap(([key, value]) =>
    value === undefined || UNINHERITED.has(key) ? [] : [[key, value]],
  )

  return _electron.launch({
    executablePath: electronPath,
    args: [
      "-r",
      join(import.meta.dirname, "background.cjs"),
      desktopDir,
      `--user-data-dir=${join(home, "user-data")}`,
    ],
    env: {
      ...Object.fromEntries(inherited),
      HOME: home,
      USERPROFILE: home,
      PI_CODING_AGENT_DIR: join(home, ".pi", "agent"),
      GH_TOKEN: VIEWER.token,
      GLASS_GITHUB_API_URL: github.url,
      ...claude.environment,
      PI_OFFLINE: "1",
      GLASS_GIT_REMOTE: github.gitUrl,
    },
  })
}

export const test = base.extend<Glass>({
  // oxlint-disable-next-line no-empty-pattern -- Playwright reads a fixture's dependencies from it.
  home: async ({}, use) => {
    const home = await mkdtemp(join(tmpdir(), "glass-e2e-"))

    await use(home)
    await removeGlassHome(home)
  },
  git: [false, { option: true }],
  github: async ({ git }, use) => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.flatMap(startFakeGitHub({ git }), (github) => Effect.promise(() => use(github))),
      ),
    )
  },
  claude: async ({ home }, use) => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.flatMap(startFakeAnthropic(), (anthropic) =>
          Effect.promise(() =>
            use({
              answer: (tour) =>
                Effect.runPromise(
                  anthropic.respond(() => ({ type: "text", text: JSON.stringify(tour) })),
                ),
              command: pinnedClaude(),
              environment: fakeAnthropicEnvironment(home, anthropic.url),
            }),
          ),
        ),
      ),
    )
  },
  piModel: [{}, { option: true }],
  pi: async ({ piModel, home }, use) => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.flatMap(fakeModelProvider(home, piModel, { retry: { enabled: false } }), (model) =>
          Effect.promise(() => use({ command: bundledPi, model })),
        ),
      ),
    )
  },
  app: async ({ github, claude, pi, home }, use, testInfo) => {
    const app = await launch({ github, claude, pi, home })

    await use(app)
    await close(app, testInfo)
  },
  window: async ({ app }, use) => {
    await use(await ready(app))
  },
  relaunch: async ({ app, github, claude, pi, home }, use, testInfo) => {
    const relaunched: Array<ElectronApplication> = []

    await use(async () => {
      await close(relaunched.at(-1) ?? app, testInfo)
      const next = await launch({ github, claude, pi, home })
      relaunched.push(next)

      return ready(next)
    })

    for (const launched of relaunched) await close(launched, testInfo)
  },
})

export { expect }

export const openPullRequest = async (window: Page, pr: FakePullRequest) => {
  await window.getByRole("link", { name: "Reviews", exact: true }).click()
  await window.getByRole("textbox", { name: "Open a PR" }).fill(pr.url)
  await window.getByRole("button", { name: "Open", exact: true }).click()
  await expect(window.getByRole("heading", { name: `${pr.title} #${pr.number}` })).toBeVisible()
}

export const startLineDraft = async (changes: Locator, line: string) => {
  const start = changes.getByRole("button", { name: "Start a Draft on this line" })

  await expect(async () => {
    await changes.getByText(line, { exact: true }).hover()
    await start.click({ timeout: 5000 })
    await expect(changes.getByRole("textbox", { name: /^Draft on / })).toBeVisible({
      timeout: 5000,
    })
  }).toPass()
}
