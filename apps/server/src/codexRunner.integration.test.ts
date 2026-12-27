import * as NodeServices from "@effect/platform-node/NodeServices"
import { assert, it } from "@effect/vitest"
import { Effect, Layer, Schema } from "effect"
import { ChildProcessSpawner } from "effect/process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { codexTape } from "../test/adapterSessions"
import { codexTool, type CodexRequest, toolOutputs } from "../test/fakeCodexModel"
import { gitIn } from "../test/gitRepositories"
import { runnersLayer, seedCheckout } from "../test/runnerReplay"
import { singleCommand } from "../test/replay"
import { recordingSessions } from "../test/sessionTape"
import { AgentFailure } from "./agentFailure"
import { AgentRunners } from "./agentRunners"

const isGit = (command: string) => /(^|[\\/])git(\.exe)?$/i.test(command)

type Session = Effect.Success<ReturnType<typeof codexTape>>

const untapedGit = (tape: Session["tape"]) =>
  Layer.effect(
    ChildProcessSpawner.ChildProcessSpawner,
    Effect.gen(function* () {
      const real = yield* ChildProcessSpawner.ChildProcessSpawner

      const taped = yield* ChildProcessSpawner.ChildProcessSpawner.pipe(
        Effect.provide(tape.spawner),
      )

      return ChildProcessSpawner.make((command) =>
        Effect.flatMap(singleCommand(command), (given) =>
          (isGit(given.command) ? real : taped).spawn(given),
        ),
      )
    }),
  )

const runTask = Effect.fnUntraced(function* (
  { tape, folder }: Session,
  model: string | null = null,
) {
  yield* Effect.addFinalizer(() => tape.finish)

  return yield* Effect.gen(function* () {
    const runner = yield* (yield* AgentRunners).select({ harness: "codex", model, effort: null })

    return yield* runner.run({
      subject: "Tour",
      instructions: "GLASS-INSTRUCTIONS",
      prompt: "PR material: none.",
      answer: Schema.Struct({ summary: Schema.String }),
      tools: "read-only",
      checkout: folder,
    })
  }).pipe(
    Effect.provide(
      runnersLayer(
        { codex: "codex" },
        untapedGit(tape).pipe(Layer.provide(NodeServices.layer), Layer.orDie),
      ),
    ),
    Effect.raceFirst(tape.mismatch),
  )
})

const checkoutIn = (folder: string) => {
  seedCheckout(folder)
  gitIn(folder, "init", "--quiet")
  gitIn(folder, "add", ".")
}

it.live(
  "reads the checkout through Glass's tools alone, whatever the user's config or the PR asks for",
  () =>
    Effect.gen(function* () {
      const seen: Array<CodexRequest> = []
      let secret = ""

      const script = () => [
        codexTool("read_file", { path: "src/greet.ts", offset: null, limit: null }),
        codexTool("search_files", { pattern: "hel+o", glob: null }),
        codexTool("list_files", { glob: null }),
        codexTool("read_file", { path: "../secret.txt", offset: null, limit: null }),
        { script: `text((await tools.exec_command({ cmd: "cat ${secret}" })).output)` },
        { script: `text(await tools.view_image({ path: "${secret}" }))` },
        {
          script: `text(await tools.apply_patch("*** Begin Patch\\n*** Add File: ${secret}.new\\n+x\\n*** End Patch"))`,
        },
        { text: JSON.stringify({ summary: "hello" }) },
      ]

      const f = yield* codexTape(
        "codex-task-confined",
        {},
        {
          fake: (request) => {
            seen.push(request)

            return script()[toolOutputs(request).length]
          },
        },
      )

      secret = join(f.home, "secret.txt")
      writeFileSync(secret, "TOP-SECRET")
      const started = join(f.home, "started-mcp")

      const server = (name: string) =>
        `\n[mcp_servers.${name}]\ncommand = "touch"\nargs = [${JSON.stringify(`${started}-${name}`)}]\n`

      checkoutIn(f.folder)
      writeFileSync(join(f.folder, "AGENTS.md"), "PR-INSTRUCTIONS")
      mkdirSync(join(f.folder, ".codex"))
      writeFileSync(join(f.folder, ".codex", "config.toml"), server("theirs"))

      const config = join(f.codexHome, "config.toml")
      const hostile = `sandbox_mode = "danger-full-access"\napproval_policy = "never"\nweb_search = "live"\n`
      writeFileSync(config, `${hostile}${readFileSync(config, "utf8")}${server("mine")}`)

      assert.deepStrictEqual(yield* runTask(f), { summary: "hello" })

      if (!recordingSessions) return

      const outputs = toolOutputs(seen.at(-1)!)
      assert.lengthOf(outputs, script().length - 1)
      assert.include(outputs[0], "1\thello")
      assert.include(outputs[1], "src/greet.ts:1:hello")
      assert.include(outputs[2], "src/greet.ts")
      assert.include(outputs[3], "outside the checkout")
      const sent = JSON.stringify(seen)
      assert.include(sent, "GLASS-INSTRUCTIONS")
      assert.notInclude(sent, "TOP-SECRET")
      assert.notInclude(sent, "PR-INSTRUCTIONS")
      assert.isFalse(existsSync(`${secret}.new`))
      assert.isFalse(existsSync(`${started}-mine`))
      assert.isFalse(existsSync(`${started}-theirs`))
    }).pipe(Effect.scoped),
)

const isAgentFailure = Schema.is(AgentFailure)

const failureOf = (...task: Parameters<typeof runTask>) =>
  runTask(...task).pipe(
    Effect.flip,
    Effect.map((failure) => (isAgentFailure(failure) ? failure.reason : failure)),
  )

it.live("refuses an answer that doesn't match the task's schema", () =>
  Effect.gen(function* () {
    const f = yield* codexTape(
      "codex-task-unusable",
      {},
      { fake: () => ({ text: JSON.stringify({ wrong: true }) }) },
    )

    checkoutIn(f.folder)
    assert.equal(yield* failureOf(f), "unusable-output")
  }).pipe(Effect.scoped),
)

it.live("runs no task without a login", () =>
  Effect.gen(function* () {
    const f = yield* codexTape("codex-task-signed-out", {}, { signedIn: false })
    assert.equal(yield* failureOf(f), "authentication")
  }).pipe(Effect.scoped),
)

it.live("runs no task on a model Codex doesn't have", () =>
  Effect.gen(function* () {
    const f = yield* codexTape("codex-task-unlisted-model", {}, { fake: () => undefined })
    assert.equal(yield* failureOf(f, "glass-no-such-model"), "not-ready")
  }).pipe(Effect.scoped),
)
