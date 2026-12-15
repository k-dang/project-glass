import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import { assert, it } from "@effect/vitest"
import { Effect, Layer, Option } from "effect"
import { type ScriptedReply, scriptedAgentRunners } from "../test/scriptedAgentRunners"
import { ThreadNames } from "./ThreadNames"

const suggest = Effect.fnUntraced(function* (reply: ScriptedReply) {
  const runners = yield* scriptedAgentRunners({ reply })

  const threadNames = yield* ThreadNames.pipe(
    Effect.provide(
      ThreadNames.layer.pipe(Layer.provide(runners.layer), Layer.provide(NodeFileSystem.layer)),
    ),
  )

  return {
    suggested: yield* threadNames.suggest("The login button errors"),
    selections: runners.selections,
  }
})

it.effect("asks Claude Code for a title and a branch name, and cleans up both", () =>
  Effect.gen(function* () {
    const { suggested, selections } = yield* suggest({
      answer: {
        title: " Fix the login\n button errors. ",
        branch: " Fix/Login  Button..Errors!/ ",
      },
    })

    assert.deepStrictEqual(
      suggested,
      Option.some({ title: "Fix the login button errors", branch: "fix/login-button-errors" }),
    )
    assert.deepStrictEqual(selections, ["claude-code"])
  }),
)

it.effect("suggests nothing when Claude Code can't answer", () =>
  Effect.gen(function* () {
    assert.deepStrictEqual((yield* suggest({ fail: "not-installed" })).suggested, Option.none())

    for (const answer of [
      { title: "Fix the login", branch: "!!!" },
      { title: " . ", branch: "fix/login" },
    ])
      assert.deepStrictEqual((yield* suggest({ answer })).suggested, Option.none())
  }),
)
