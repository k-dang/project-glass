import * as NodeServices from "@effect/platform-node/NodeServices"
import { assert, it } from "@effect/vitest"
import { Effect, Layer, Option } from "effect"
import { ChildProcessSpawner } from "effect/process"
import { vi } from "vite-plus/test"
import { AgentRunners } from "../src/agentRunners"
import { ThreadNames } from "../src/ThreadNames"
import { TourAnswer, tourInstructions } from "../src/tourPrompt"
import { fakeAgentRunners } from "./fakeAgentRunners"
import { enabledWith, fixedSettings } from "./fixedSettings"
import { isolatedHome } from "./harness"

const runnersWithoutProcesses = (nameFor: Parameters<typeof fakeAgentRunners>[0]) =>
  fakeAgentRunners(nameFor).pipe(
    Layer.provide(
      Layer.succeed(
        ChildProcessSpawner.ChildProcessSpawner,
        ChildProcessSpawner.make(() => Effect.die("Unexpected agent launch")),
      ),
    ),
    Layer.provide(fixedSettings(enabledWith({ pi: "pi", "claude-code": "claude" }))),
    Layer.provide(NodeServices.layer),
  )

it.live("names a demo Thread from its request without launching an agent", () => {
  const request = "Fix the greeting\n\nIt should say hello."
  const name = { title: "Fix the greeting", branch: "fix/greeting" }

  return Effect.gen(function* () {
    const suggested = yield* (yield* ThreadNames).suggest(request)

    assert.deepStrictEqual(suggested, Option.some(name))
  }).pipe(
    Effect.provide(
      ThreadNames.layer.pipe(
        Layer.provide(runnersWithoutProcesses((asked) => (asked === request ? name : undefined))),
        Layer.provide(NodeServices.layer),
      ),
    ),
  )
})

it.live("refuses an external pi Tour model before launching pi with inherited credentials", () =>
  Effect.gen(function* () {
    vi.stubEnv("OPENAI_API_KEY", "dummy")
    const checkout = yield* isolatedHome

    const runner = yield* (yield* AgentRunners).select({
      harness: "pi",
      model: "openai/gpt-5",
      effort: null,
    })

    const failure = yield* runner
      .run({
        subject: "Tour",
        prompt: "Write a Tour",
        instructions: tourInstructions,
        answer: TourAnswer,
        tools: "read-only",
        checkout,
      })
      .pipe(Effect.flip)

    assert.strictEqual(failure.reason, "not-ready")
    assert.include(failure.message, "glass-test")
  }).pipe(Effect.provide(runnersWithoutProcesses(() => undefined))),
)
