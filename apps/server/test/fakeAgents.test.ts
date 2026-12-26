import { query } from "@anthropic-ai/claude-agent-sdk"
import { assert, it } from "@effect/vitest"
import { Effect } from "effect"
import { join } from "node:path"
import { replyTo } from "./fakeAnthropic"
import { startFakeCodexModel } from "./fakeCodexModel"

it("the pinned Claude SDK can initialize and finish a Turn with the fake Sandbox", async () => {
  const session = query({
    prompt: "Hello",
    options: {
      pathToClaudeCodeExecutable: join(
        import.meta.dirname,
        "../../../examples/fake-sandboxes/claude.mjs",
      ),
      env: { PATH: process.env["PATH"] },
    },
  })

  try {
    const { models } = await session.initializationResult()
    assert.include(
      models.map(({ value }) => value),
      "default",
    )

    for await (const message of session) {
      if (message.type !== "result" || message.subtype !== "success") continue
      assert.strictEqual(message.result, "Fake reply from default at default effort to: Hello")

      return
    }

    assert.fail("Claude exited without a successful result")
  } finally {
    session.close()
  }
})

it.live("only the Codex guardian receives approval from the demo model", () =>
  Effect.gen(function* () {
    const url = yield* startFakeCodexModel(() => undefined)

    const ask = async (headers: Record<string, string>) => {
      const response = await fetch(`${url}/v1/responses`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: "test",
          input: [{ type: "message", role: "user", content: [{ text: "Hello" }] }],
        }),
      })

      assert.strictEqual(response.status, 200)

      return response.text()
    }

    const approval = JSON.stringify('{"outcome":"allow"}')
    assert.include(yield* Effect.promise(() => ask({ "x-openai-subagent": "guardian" })), approval)

    for (const headers of [{}, { "x-openai-subagent": "other" }]) {
      const response = yield* Effect.promise(() => ask(headers))
      assert.include(response, "Fake reply to: Hello")
      assert.notInclude(response, approval)
    }
  }).pipe(Effect.scoped),
)

it.each([
  ["Ask me which greeting test to fix first.", "tool_use"],
  ["Please ask me which files to read", "tool_use"],
  ["Which word did I ask you to remember?", "text"],
  ["<glass_update>\nThe user's message that asked for this work:\nAsk me first.", "text"],
])(
  "the fake Claude asks a Question only when the message starts by requesting one: %s",
  (content, type) => {
    assert.strictEqual(replyTo({ tools: [{}], messages: [{ role: "user", content }] }).type, type)
  },
)
