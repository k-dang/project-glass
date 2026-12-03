import { BrowserPageReady } from "@glass/contracts"
import { Effect, Stream } from "effect"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { chromium } from "playwright-core"
import { eventually } from "./eventually"
import { realHome } from "./isolateHome"
import type { Fixture } from "./threadsFixture"

// WARNING: Chrome hangs at launch in the empty home folder the tests give each run, so it gets the real one.
const launchChrome = Effect.acquireRelease(
  Effect.promise(async () => {
    const profile = await mkdtemp(join(tmpdir(), "glass-test-chrome-"))

    const context = await chromium.launchPersistentContext(profile, {
      channel: "chrome",
      headless: true,
      env: { ...process.env, HOME: realHome(), USERPROFILE: realHome() },
      args: ["--remote-debugging-port=0"],
    })

    return { profile, context }
  }),
  ({ profile, context }) =>
    Effect.promise(async () => {
      await context.close()
      await rm(profile, { recursive: true, force: true, maxRetries: 10 })
    }),
)

const endpointOf = (profile: string) =>
  eventually(
    Effect.tryPromise(() => readFile(join(profile, "DevToolsActivePort"), "utf8")).pipe(
      Effect.map((written) => {
        const [port, path] = written.split("\n")

        return `ws://127.0.0.1:${port}${path}`
      }),
    ),
  )

export const answeringBrowserPanes = Effect.fnUntraced(function* (f: Fixture) {
  const { profile } = yield* launchChrome
  const endpoint = yield* endpointOf(profile)
  const answered = new Set<string>()

  yield* f.client.WatchBrowserPageRequests().pipe(
    Stream.runForEach((requests) =>
      Effect.forEach(
        requests.filter(({ id }) => !answered.has(id)),
        ({ id }) => {
          answered.add(id)

          return f.client.AnswerBrowserPageRequest({
            id,
            answer: BrowserPageReady.make({ endpoint }),
          })
        },
        { discard: true },
      ),
    ),
    Effect.forkScoped,
  )
})
