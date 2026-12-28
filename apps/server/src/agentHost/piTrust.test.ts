import { ProjectTrustStore } from "@earendil-works/pi-coding-agent"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { assert, it } from "@effect/vitest"
import { Effect, Predicate } from "effect"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { vi } from "vite-plus/test"
import { bundledPi } from "../../test/demoThread"
import { isolatedHome, stubHome } from "../../test/harness"
import { fakeModelProvider } from "../../test/fakeModelProvider"
import { glassToolsBackend } from "../../test/adapterSessions"
import { piAdapter } from "./piAdapter"
import { asWritten } from "../prompt"

it.live("resets effort from only the settings pi trusts in this session", () =>
  Effect.gen(function* () {
    const home = yield* isolatedHome
    stubHome(home)
    vi.stubEnv("PI_OFFLINE", "1")
    const folder = join(home, "work")
    const agent = join(home, ".pi", "agent")
    const model = "glass-test/gpt-test-thinking"
    const requested: Array<string | undefined> = []

    const provider = yield* fakeModelProvider(home, {
      output: (input) => {
        requested.push(input.reasoning_effort)

        return "ok"
      },
    })

    writeFileSync(
      join(agent, "settings.json"),
      JSON.stringify({
        defaultProvider: "glass-test",
        defaultModel: "gpt-test-thinking",
        defaultThinkingLevel: "high",
      }),
    )
    mkdirSync(join(folder, ".pi"), { recursive: true })
    const store = new ProjectTrustStore(agent)
    store.set(folder, true)
    const { tools } = yield* glassToolsBackend("trust")
    const adapter = yield* piAdapter(bundledPi)

    const statuses: Array<string> = []

    const open = (start: typeof adapter.start) =>
      Effect.gen(function* () {
        writeFileSync(
          join(folder, ".pi", "settings.json"),
          JSON.stringify({ modelThinkingLevels: { [model]: "minimal" } }),
        )

        const session = yield* start({
          folder,
          instructions: "Follow the user",
          thread: randomUUID(),
          skills: [],
          tools,
          turnChanged: () => Effect.void,
          workingChanged: () => Effect.void,
          report: (event) =>
            Effect.sync(() => {
              if (Predicate.isTagged(event, "AgentStatusesChanged"))
                statuses.push(...event.agentStatuses)

              return false
            }),
        })

        yield* session.configure({ model, effort: "low", permissionMode: null })
        writeFileSync(
          join(folder, ".pi", "settings.json"),
          JSON.stringify({ modelThinkingLevels: { [model]: "medium" } }),
        )
        yield* session.configure({ model, effort: null, permissionMode: null })
        const next = requested.length + 1
        yield* session.startTurn("check", {
          prompt: asWritten("Reply OK"),
          message: "Reply OK",
          images: [],
          context: null,
        })
        yield* provider.received(next)
      }).pipe(Effect.scoped)

    yield* open(adapter.startGlobalChat)
    yield* open((options) =>
      adapter.startReview({
        ...options,
        review: { instructions: "Review the file", diffLines: { old: {}, new: {} } },
      }),
    )

    store.set(folder, false)
    yield* open(adapter.start)
    mkdirSync(join(agent, "extensions"))
    writeFileSync(
      join(agent, "extensions", "trust.js"),
      `export default (pi) => {
  pi.on("project_trust", () => ({ trusted: "yes" }))
}`,
    )
    yield* open(adapter.start)
    assert.deepStrictEqual(requested, ["high", "high", "high", "minimal"])
    assert.isEmpty(statuses)
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
)
