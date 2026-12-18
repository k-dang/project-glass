import { assert, it } from "@effect/vitest"
import { Effect, Fiber, Schema } from "effect"
import { AgentRunners } from "../src/agentRunners"
import { isolatedHome } from "./harness"
import { scriptedAgentRunners } from "./scriptedAgentRunners"

it.effect("all held tasks keep their reply when one configures the next run", () =>
  Effect.gen(function* () {
    const checkout = yield* isolatedHome
    const script = yield* scriptedAgentRunners({ reply: "hold" })

    const runner = yield* AgentRunners.pipe(
      Effect.flatMap((runners) => runners.select({ harness: "pi", model: null, effort: null })),
      Effect.provide(script.layer),
    )

    const run = runner.run({
      checkout,
      prompt: "Describe the change.",
      instructions: "",
      tools: "none",
      subject: "test",
      answer: Schema.String,
    })

    const held = run.pipe(Effect.tap(() => script.configure({ reply: { answer: "next" } })))
    const pair = yield* Effect.forkChild(Effect.all([held, held], { concurrency: 2 }))
    yield* script.ran(2)
    yield* script.release({ answer: "first" })

    assert.deepStrictEqual(yield* Fiber.join(pair), ["first", "first"])
    assert.strictEqual(yield* run, "next")
  }),
)
