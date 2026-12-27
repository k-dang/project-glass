import * as NodeServices from "@effect/platform-node/NodeServices"
import { assert, it } from "@effect/vitest"
import { Effect, Fiber, Schema } from "effect"
import { ChildProcessSpawner } from "effect/process"
import { fakeCodex } from "../test/fakeCodexServer"
import { isolatedHome } from "../test/harness"
import { canConfine, codexRunner } from "./codexRunner"

const engine = { harness: "codex", model: null, effort: null } as const

it("trusts only a Codex known to run without an environment", () => {
  for (const agent of ["glass/0.177.3 (Debian 12)", "glass/0.177.10", "glass/1.0.0"])
    assert.isTrue(canConfine(agent), agent)

  for (const agent of ["glass/0.177.2", "glass/0.99.9 (Mac OS 26.0.0)", "glass"])
    assert.isFalse(canConfine(agent), agent)
})

it.live("runs no task on a Codex too old to confine", () =>
  Effect.gen(function* () {
    const codex = yield* fakeCodex

    const refused = yield* codexRunner(engine, "codex").pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, codex.spawner),
      Effect.flip,
      Effect.forkChild,
    )

    yield* codex.greet("/codex", "0.170.0")

    const failure = yield* Fiber.join(refused)
    assert.equal(failure.reason, "not-ready")
    assert.include(failure.message, "0.170.0")
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
)

it.live("stops a task whose Codex runs a command all the same", () =>
  Effect.gen(function* () {
    const home = yield* isolatedHome
    const [checking, working] = [yield* fakeCodex, yield* fakeCodex]
    const servers = [checking, working]

    const spawner = ChildProcessSpawner.make((command) => servers.shift()!.spawner.spawn(command))

    const task = yield* Effect.gen(function* () {
      const run = yield* codexRunner(engine, "codex")

      return yield* run({
        subject: "Tour",
        instructions: "Answer.",
        prompt: "Go",
        answer: Schema.Struct({ summary: Schema.String }),
        tools: "read-only",
        checkout: home,
        workingDirectory: home,
      })
    }).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.flip,
      Effect.forkChild,
    )

    yield* checking.greet("/codex")
    yield* checking.answer("account/read", { account: {}, requiresOpenaiAuth: true })
    yield* checking.answer("config/read", { config: {} })
    yield* checking.answer("model/list", { data: [], nextCursor: null })

    yield* working.greet("/codex")
    yield* working.answer("config/read", { config: {} })
    yield* working.answer("thread/start", { thread: { id: "t" } })
    yield* working.answer("turn/start", { turn: { id: "u", status: "inProgress", error: null } })
    yield* working.say({
      method: "item/started",
      params: {
        threadId: "t",
        turnId: "u",
        item: {
          type: "commandExecution",
          id: "c",
          command: "cat ~/.ssh/id_ed25519",
          cwd: "/",
          status: "inProgress",
          aggregatedOutput: null,
        },
      },
    })

    const failure = yield* Fiber.join(task)
    assert.equal(failure.reason, "failed")
    assert.include(failure.message, "used a tool Glass had turned off")
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
)
