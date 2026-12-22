import { spawn, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import buildBundles from "../../server/test/buildBundles"
import { removeGlassHome } from "../../server/test/glassHome"
import { pinnedClaude } from "../../server/test/pinnedClaude"
import { claudeLoginEnvironment } from "../../server/test/recordClaudeLogin"
import { cases, type Case } from "./cases"
import { commonChecks, type Evidence } from "./evidence"
import { judge } from "./judge"
import { readTrace } from "./trace"
import { writeChecksPage, writeComparePage } from "./checksPage"

const USAGE = `Runs the Lead prompt eval.

  pnpm --filter @glass/evals lead --lead oracle|null|mistakes
  pnpm --filter @glass/evals lead --variant baseline|v<N> [--ref <git ref>] [--case <id>]... [--reps 3]

oracle, null and mistakes replace the Lead with a scripted one: good, useless, or making the one
mistake each case's checks must catch. They check the eval itself; mistakes asks the judge, for
about $1. Naming a variant runs the real Lead on the prompt in src/agentHost/leadInstructions.ts,
or on that file at --ref, with your Claude Code login, and costs money. Finished runs are kept, so a
second call continues.`

const { values } = parseArgs({
  options: {
    lead: { type: "string" },
    variant: { type: "string" },
    ref: { type: "string" },
    case: { type: "string", multiple: true },
    reps: { type: "string", default: "3" },
  },
})

const lead = values.lead ?? "claude"

const real = lead === "claude"

if (
  real
    ? !/^(baseline|v\d+)$/.test(values.variant ?? "")
    : !["oracle", "null", "mistakes"].includes(lead)
) {
  console.log(USAGE)
  process.exit(1)
}

const CEILING_MS = 15 * 60_000

const AT_ONCE = 5

const evals = fileURLToPath(new URL("..", import.meta.url))

const flow = real ? join(evals, "results/lead") : mkdtempSync(join(tmpdir(), "lead-eval-"))

const folder = join(flow, values.variant ?? lead)

const results = join(folder, "results.jsonl")

const chosen =
  values.case === undefined ? cases : cases.filter(({ id }) => values.case!.includes(id))

for (const id of values.case ?? [])
  if (!cases.some((known) => known.id === id)) throw new Error(`No case ${id}`)

const words = (text: string) => text.split(/\s+/).filter(Boolean).length

const repository = join(evals, "../..")

const promptFile = join(repository, "apps/server/src/agentHost/leadInstructions.ts")

const hash = (text: string) => createHash("sha256").update(text).digest("hex")

const evalHash = hash(
  ["cases.ts", "evidence.ts", "judge.ts", "runCase.ts", "scriptedAgent.ts", "world.ts"]
    .map((name) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8"))
    .join("\n"),
)

const rows = () =>
  existsSync(results)
    ? readFileSync(results, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : []

const environment = (home: string, trace: string) => {
  const bin = join(home, "bin")
  mkdirSync(bin)
  const refusal = "gh isn't logged in. Use Glass's tools instead."
  writeFileSync(join(bin, "gh"), `#!/bin/sh\necho "${refusal}" >&2\nexit 1\n`, { mode: 0o755 })
  writeFileSync(join(bin, "gh.cmd"), `@echo ${refusal} 1>&2\r\n@exit /b 1\r\n`)

  mkdirSync(join(home, ".claude"))
  writeFileSync(
    join(home, ".claude", "settings.json"),
    JSON.stringify({
      claudeMdExcludes: ["**/CLAUDE.md", "**/CLAUDE.local.md", "**/.claude/rules/**"],
    }),
  )

  const login = real ? claudeLoginEnvironment(home) : {}
  const pathName = Object.keys(process.env).find((name) => name.toUpperCase() === "PATH") ?? "PATH"

  return {
    ...process.env,
    ...login,
    ANTHROPIC_MODEL: "",
    ENABLE_CLAUDEAI_MCP_SERVERS: "false",
    HOME: home,
    USERPROFILE: home,
    [pathName]: `${bin}${delimiter}${process.env[pathName]}`,
    GH_TOKEN: "not-a-real-token",
    GH_CONFIG_DIR: join(home, "gh"),
    GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: "Shelf Demo",
    GIT_AUTHOR_EMAIL: "demo@shelf.invalid",
    GIT_COMMITTER_NAME: "Shelf Demo",
    GIT_COMMITTER_EMAIL: "demo@shelf.invalid",
    GLASS_EVAL_CLAUDE: pinnedClaude(),
    GLASS_EVAL_REAL_LEAD: String(real),
    GLASS_EVAL_TRACE: trace,
  }
}

const runOnce = async (picked: Case, home: string, trace: string, out: string) => {
  const child = spawn(
    process.execPath,
    [
      join(evals, "node_modules/jiti/lib/jiti-cli.mjs"),
      fileURLToPath(new URL("runCase.ts", import.meta.url)),
      picked.id,
      lead,
      home,
      out,
    ],
    {
      cwd: evals,
      env: environment(home, trace),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    },
  )

  let output = ""
  child.stdout.on("data", (data) => (output += String(data)))
  child.stderr.on("data", (data) => (output += String(data)))
  let timedOut = false

  const ceiling = setTimeout(() => {
    timedOut = true
    child.kill()
  }, CEILING_MS)

  const code = await new Promise<number | null>((exited) => child.once("exit", exited))
  clearTimeout(ceiling)

  if (timedOut) throw new Error(`Timed out. ${output.slice(-4000)}`)

  if (code !== 0) throw new Error(output.slice(-4000))

  const evidence: Evidence = JSON.parse(readFileSync(out, "utf8"))

  return evidence
}

let errored = 0

const attempt = async (picked: Case, rep: number) => {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), "lead-eval-home-")))
  const name = `${picked.id}_rep${rep}`
  const out = join(folder, "evidence", `${name}.json`)
  const rawTrace = join(home, "trace.jsonl")
  const started = Date.now()

  try {
    const evidence = await runOnce(picked, home, rawTrace, out)
    const latency = (Date.now() - started) / 1000

    const trace = real ? readTrace(rawTrace) : undefined

    if (trace !== undefined)
      writeFileSync(join(folder, "traces", `${name}.json`), JSON.stringify(trace.turns, null, 2))

    const wrongModel = trace?.models.filter((model) => !model.startsWith("claude-opus-5-5")) ?? []

    if (wrongModel.length > 0) throw new Error(`The Lead ran on ${wrongModel.join(", ")}`)

    const code = [...commonChecks(evidence, picked), ...(picked.checks?.(evidence) ?? [])]

    const judged =
      (real || lead === "mistakes") && picked.questions !== undefined
        ? await judge(evidence, picked.questions)
        : undefined

    const checks = [...code, ...(judged?.checks ?? [])]

    const pass =
      lead === "mistakes"
        ? checks.some(({ id, pass: passed }) => id === picked.mistake.fails && !passed)
        : checks.every(({ pass: passed }) => passed)

    const replies = evidence.leadTurns.map(({ text }) => words(text)).filter((count) => count > 0)

    appendFileSync(
      results,
      `${JSON.stringify({
        prompt_id: picked.id,
        rep,
        grade: { pass: pass ? 1 : 0 },
        checks,
        model: trace?.models[0] ?? lead,
        usage: trace?.usage,
        cost_usd: trace?.cost,
        judge_cost_usd: judged?.cost,
        latency_s: latency,
        tool_calls: evidence.leadTurns.flatMap(({ calls }) => calls).length,
        reply_words: replies.reduce((sum, count) => sum + count, 0),
        prompt_words: words(prompt),
        prompt_hash: promptHash,
        eval_hash: evalHash,
      })}\n`,
    )

    const failed = checks.filter(({ pass: passed }) => !passed)
    console.log(
      `${pass ? "pass" : "FAIL"} ${name} ${Math.round(latency)}s${trace?.cost === undefined ? "" : ` $${trace.cost.toFixed(2)}`} ${failed.map(({ id }) => id).join(", ")}`,
    )
  } catch (error) {
    errored += 1

    const spent = real && existsSync(rawTrace) ? readTrace(rawTrace) : undefined

    if (spent !== undefined)
      writeFileSync(
        join(folder, "traces", `${name}.failed.json`),
        JSON.stringify(spent.turns, null, 2),
      )

    appendFileSync(
      join(folder, "errors.jsonl"),
      `${JSON.stringify({
        prompt_id: picked.id,
        rep,
        error: String(error),
        model: spent?.models[0],
        usage: spent?.usage,
        cost_usd: spent?.cost,
      })}\n`,
    )
    console.log(`ERROR ${name} ${String(error).slice(0, 1500)}`)
  } finally {
    try {
      await removeGlassHome(home)
    } catch (error) {
      console.warn(`Couldn't remove ${home}: ${String(error)}`)
    }
  }
}

const current = readFileSync(promptFile, "utf8")

if (values.ref !== undefined) {
  const shown = spawnSync(
    "git",
    ["show", `${values.ref}:apps/server/src/agentHost/leadInstructions.ts`],
    { cwd: repository, encoding: "utf8" },
  )

  if (shown.status !== 0) throw new Error(shown.stderr)

  writeFileSync(promptFile, shown.stdout)
}

let prompt: string

try {
  const measured = await import(promptFile)
  prompt = `${measured.leadInstructions} ${measured.leadNotesInstructions}`

  if (
    rows().some(
      ({ prompt_hash, eval_hash }) => prompt_hash !== hash(prompt) || eval_hash !== evalHash,
    )
  )
    throw new Error("This variant was measured on another prompt or eval. Use a new v<N>.")

  buildBundles()

  const packed = spawnSync("pnpm exec vp pack", {
    cwd: evals,
    shell: true,
    encoding: "utf8",
  })

  if (packed.status !== 0) throw new Error(packed.stderr)
} finally {
  writeFileSync(promptFile, current)
}

const promptHash = hash(prompt)

mkdirSync(join(folder, "traces"), { recursive: true })

mkdirSync(join(folder, "evidence"), { recursive: true })

const finished = new Set(rows().map(({ prompt_id, rep }) => `${prompt_id}#${rep}`))

const waiting = Array.from({ length: real ? Number(values.reps) : 1 }, (_, rep) =>
  chosen.map((picked) => ({ picked, rep })),
)
  .flat()
  .filter(({ picked, rep }) => !finished.has(`${picked.id}#${rep}`))

await Promise.all(
  Array.from({ length: AT_ONCE }, async () => {
    for (let next = waiting.shift(); next !== undefined; next = waiting.shift())
      await attempt(next.picked, next.rep)
  }),
)

const page = writeChecksPage(flow, folder, rows())

console.log(
  `${rows().filter(({ grade }) => grade.pass === 1).length} of ${rows().length} pass, ${errored} errored. ${page}`,
)

if (real) console.log(`Each check, by prompt: ${writeComparePage(flow)}`)

process.exit(errored === 0 ? 0 : 1)
