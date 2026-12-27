import * as NodeServices from "@effect/platform-node/NodeServices"
import type { EngineSettings } from "@glass/contracts"
import { Effect, Schema, Stream } from "effect"
import { ChildProcessSpawner } from "effect/process"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { AgentRunners } from "../src/agentRunners"
import { piModelId } from "../src/piModelId"
import { launchCommand } from "../src/processes"
import { recordingExecutable } from "./recordingExecutable"
import {
  type CliHarness,
  Recording,
  type RunnerScenario,
  recordingFile,
  recordingSpawner,
  runnerScenarios,
  runnersLayer,
  scenarioTask,
  seedCheckout,
} from "./runnerReplay"

const USAGE = `Records how the real Claude Code and pi CLIs answer Glass's agent runners.

  pnpm --filter @glass/server record:runners --pi-model <provider/model> [--claude-model haiku] [--only <scenario>]

Uses your own claude and pi logins (GLASS_CLAUDE_COMMAND and GLASS_PI_COMMAND pick other
executables) and writes test/recordings/runners/<scenario>.json. Pick cheap models. Fields
that look personal (email, org, account) are blanked; check the files before committing them.`

const { values } = parseArgs({
  options: {
    "claude-model": { type: "string", default: "haiku" },
    "pi-model": { type: "string" },
    only: { type: "string" },
    help: { type: "boolean" },
  },
})

const pnpmPath = process.env["npm_execpath"]

if (values.help || values["pi-model"] === undefined || pnpmPath === undefined) {
  console.log(USAGE)
  process.exit(values.help ? 0 : 1)
}

const piModel = values["pi-model"]

const [provider = ""] = piModel.split("/")

const commands = {
  "claude-code": process.env["GLASS_CLAUDE_COMMAND"] ?? "claude",
  pi: process.env["GLASS_PI_COMMAND"] ?? "pi",
}

const version = (command: string, cwd: string) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

      const handle = yield* spawner.spawn(
        launchCommand(command, ["--version"], { cwd, stdin: "ignore", stderr: "ignore" }),
      )

      const [output, code] = yield* Effect.all(
        [handle.stdout.pipe(Stream.decodeText(), Stream.mkString), handle.exitCode],
        { concurrency: "unbounded" },
      )

      const program = output.trim().split("\n")[0]?.trim()

      if (code !== 0 || !program)
        throw new Error(`Couldn't read ${command} --version (exit ${code}).`)

      return program
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

const applyEnv = (env: Readonly<Record<string, string | undefined>>) => {
  for (const [name, value] of Object.entries(env))
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
}

const withEnv = <A>(env: Readonly<Record<string, string | undefined>>, run: () => Promise<A>) => {
  const saved = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]))

  applyEnv(env)

  return run().finally(() => applyEnv(saved))
}

const record = async (scenario: RunnerScenario, checkout: string) => {
  const models: Record<CliHarness, string> = {
    "claude-code": values["claude-model"],
    pi:
      scenario.piModelId === undefined ? piModel : piModelId({ provider, id: scenario.piModelId }),
  }

  const engine: EngineSettings = {
    harness: scenario.harness,
    model: models[scenario.harness],
    effort: null,
  }

  const command = recordingExecutable(commands[scenario.harness])
  const program = await version(command, checkout)
  seedCheckout(checkout)
  const recorder = recordingSpawner({ "<checkout>": checkout, "<home>": homedir() })

  const outcome = await Effect.runPromise(
    Effect.gen(function* () {
      const runner = yield* (yield* AgentRunners).select(engine)

      return yield* runner.run(scenarioTask(scenario, checkout))
    }).pipe(
      Effect.scoped,
      Effect.match({
        onSuccess: (answer) => ({ answer }),
        onFailure: (failure) => ({ failure: failure.reason }),
      }),
      Effect.provide(runnersLayer({ [scenario.harness]: command }, recorder.layer)),
    ),
  )

  if ((await version(command, checkout)) !== program)
    throw new Error(
      `${command} changed versions while recording ${scenario.name}. Record it again.`,
    )

  const recording = Schema.encodeSync(Recording)({
    scenario: scenario.name,
    program,
    engine,
    outcome,
    spawns: recorder.spawns,
  })

  const file = fileURLToPath(recordingFile(scenario.name))
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(recording, null, 2)}\n`)
  console.log(`${scenario.name}: ${JSON.stringify(outcome)}`)
}

for (const scenario of runnerScenarios) {
  if (values.only !== undefined && values.only !== scenario.name) continue

  const checkout = mkdtempSync(join(tmpdir(), "glass-recording-"))

  try {
    await withEnv(scenario.recordEnv ?? {}, () => record(scenario, checkout))
  } finally {
    rmSync(checkout, { recursive: true, force: true })
  }
}

process.exit(
  spawnSync(process.execPath, [pnpmPath, "exec", "vp", "fmt", "test/recordings/runners"], {
    stdio: "inherit",
  }).status ?? 1,
)
