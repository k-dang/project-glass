import { assert, it } from "@effect/vitest"

const runWith = async (source: string, failOn?: string) => {
  const { runSteps } = await import("../../../.agents/skills/verify-glass/scripts/steps")
  const ran: Array<Array<string>> = []

  const failure = await runSteps(
    source,
    async (args) => {
      ran.push(args)

      if (args[0] === failOn) throw new Error("no button")
    },
    async () => ["failed-step.png"],
  ).then(
    () => undefined,
    (error: Error) => error.message,
  )

  return { ran, failure }
}

it("runs each step with its quoted values whole", async () => {
  const { ran, failure } = await runWith(
    `# open Reviews\r\nclick --role link --name "Don't merge"\r\n\r\nwait --text 'My "PRs"'\n`,
  )

  assert.strictEqual(failure, undefined)
  assert.deepStrictEqual(ran, [
    ["click", "--role", "link", "--name", "Don't merge"],
    ["wait", "--text", 'My "PRs"'],
  ])
})

it("stops at the first failed step and reports it with its capture", async () => {
  const { ran, failure } = await runWith("text\nclick\nsnapshot after", "click")

  assert.deepStrictEqual(ran, [["text"], ["click"]])
  assert.strictEqual(
    failure,
    "step 2 of 3 failed, so the rest did not run: no button\n  failed-step.png",
  )
})

it.each([
  ["an unknown command", "text\nclik", /can't take "clik"/],
  ["an unclosed quote", "text\nwait --text Don't", /unclosed quote/],
  ["no steps", "# nothing", /at least one step/],
])("runs nothing when given %s", async (_, source, message) => {
  const { ran, failure } = await runWith(source)

  assert.deepStrictEqual(ran, [])
  assert.match(failure ?? "", message)
})
