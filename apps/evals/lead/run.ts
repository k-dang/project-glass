import { Predicate } from "effect"
import { spawn, spawnSync } from "node:child_process"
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
import {
  leadInstructions,
  leadNotesInstructions,
} from "../../server/src/agentHost/leadInstructions"
import buildBundles from "../../server/test/buildBundles"
import { removeGlassHome } from "../../server/test/glassHome"
import { pinnedClaude } from "../../server/test/pinnedClaude"
import { claudeLoginEnvironment } from "../../server/test/recordClaudeLogin"
import { cases, type Case } from "./cases"
import { type Check, commonChecks, type Evidence } from "./evidence"
import { judge } from "./judge"
import { readTrace } from "./trace"
import { writeChecksPage } from "./checksPage"

const USAGE = `Runs the Lead prompt eval.

  pnpm --filter @glass/evals lead --lead oracle|null
  pnpm --filter @glass/evals lead --variant baseline|v<N> [--case <id>]... [--reps 3]

oracle and null replace the Lead with a scripted good or useless one. They are free and check the
eval itself. Naming a variant runs the real Lead on the prompt in src/agentHost/leadInstructions.ts
with your Claude Code login, and costs money. Finished runs are kept, so a second call continues.`

const { values } = parseArgs({
  options: {
    lead: { type: "string" },
    variant: { type: "string" },
    case: { type: "string", multiple: true },
    reps: { type: "string", default: "3" },
    parallel: { type: "string", default: "5" },
  },
})

const lead = values.lead ?? "claude"

const real = lead === "claude"

if (real ? !/^(baseline|v\d+)$/.test(values.variant ?? "") : !["oracle", "null"].includes(lead)) {
  console.log(USAGE)
  process.exit(1)
}

const CEILING_MS = 15 * 60_000

const evals = fileURLToPath(new URL("..", import.meta.url))

const flow = real ? join(evals, "results/lead") : join(mkdtempSync(join(tmpdir(), "lead-eval-")))

const folder = join(flow, values.variant ?? lead)

const results = join(folder, "results.jsonl")

const chosen =
  values.case === undefined ? cases : cases.filter(({ id }) => values.case!.includes(id))

const words = (text: string) => text.split(/\s+/).filter(Boolean).length

const promptWords = words(`${leadInstructions} ${leadNotesInstructions}`)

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
  const stand = fileURLToPath(new URL("gh.mjs", import.meta.url)).replaceAll("\\", "/")
  const node = process.execPath.replaceAll("\\", "/")
  writeFileSync(join(bin, "gh"), `#!/bin/sh\nexec "${node}" "${stand}" "$@"\n`, { mode: 0o755 })
  writeFileSync(join(bin, "gh.cmd"), `@"${node}" "${stand}" %*\r\n`)
  writeFileSync(join(home, "gh-calls"), "")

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
    EVAL_GH_STATE: join(home, "gh-state.json"),
    EVAL_GH_CALLS: join(home, "gh-calls"),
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

  if (code !== 0)
    throw Object.assign(new Error(output.slice(-4000)), { kind: timedOut ? "timeout" : "harness" })

  const evidence: Evidence = JSON.parse(readFileSync(out, "utf8"))

  return {
    ...evidence,
    ghCalls: readFileSync(join(home, "gh-calls"), "utf8").split("\n").filter(Boolean),
  }
}

const passed = (checks: ReadonlyArray<Check>) => (checks.every(({ pass }) => pass) ? 1 : 0)

const attempt = async (picked: Case, rep: number) => {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), "lead-eval-home-")))
  const name = `${picked.id}_rep${rep}`
  const out = join(folder, "evidence", `${name}.json`)
  const rawTrace = join(home, "trace.jsonl")
  const started = Date.now()

  try {
    const evidence = await runOnce(picked, home, rawTrace, out)
    const latency = (Date.now() - started) / 1000
    writeFileSync(out, JSON.stringify(evidence, null, 2))

    const trace = real ? readTrace(rawTrace) : undefined

    if (trace !== undefined)
      writeFileSync(join(folder, "traces", `${name}.json`), JSON.stringify(trace.turns, null, 2))

    const wrongModel = trace?.models.filter((model) => !model.startsWith("claude-opus-5-5"))

    if (wrongModel !== undefined && wrongModel.length > 0)
      throw Object.assign(new Error(`The Lead ran on ${wrongModel.join(", ")}`), { kind: "model" })

    const code = [...commonChecks(evidence, picked), ...picked.checks(evidence)]

    const judged =
      real && picked.questions.length > 0 ? await judge(evidence, picked.questions) : undefined

    const checks = [...code, ...(judged?.checks ?? [])]
    const replies = evidence.leadTurns.map(({ text }) => words(text)).filter((count) => count > 0)

    appendFileSync(
      results,
      `${JSON.stringify({
        prompt_id: picked.id,
        rep,
        prompt: picked.steps
          .map((step) =>
            "say" in step
              ? step.say
              : "pick" in step
                ? "[picks the first choice]"
                : "[the PR changes]",
          )
          .join("\n\n"),
        tags: [picked.area, picked.source],
        status: "ok",
        stop_reason: evidence.leadTurns.at(-1)?.ending,
        grade: {
          pass: passed(checks),
          code: passed(code),
          judge: judged && passed(judged.checks),
        },
        explanation: Object.fromEntries(
          Object.entries({ code, judge: judged?.checks ?? [] }).map(([kind, given]) => [
            kind,
            given
              .map(({ id, pass, detail }) => `${pass ? "PASS" : "FAIL"} ${id}: ${detail}`)
              .join("\n"),
          ]),
        ),
        checks,
        model: trace?.models[0] ?? lead,
        usage: trace?.usage,
        cost_usd: trace?.cost,
        judge_cost_usd: judged?.cost,
        judge_usage: judged?.usage,
        latency_s: latency,
        tool_calls: evidence.leadTurns.flatMap(({ calls }) => calls).length,
        reply_words: replies.reduce((sum, count) => sum + count, 0),
        prompt_words: promptWords,
      })}\n`,
    )

    const failed = checks.filter(({ pass }) => !pass)
    console.log(
      `${failed.length === 0 ? "pass" : "FAIL"} ${name} ${Math.round(latency)}s${trace?.cost === undefined ? "" : ` $${trace.cost.toFixed(2)}`} ${failed.map(({ id }) => id).join(", ")}`,
    )
  } catch (error) {
    const spent = real && existsSync(rawTrace) ? readTrace(rawTrace) : undefined
    const kind = Predicate.hasProperty(error, "kind") ? error.kind : "grader"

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
        status: "error",
        error_class: kind,
        error: String(error),
        model: spent?.models[0],
        usage: spent?.usage,
        cost_usd: spent?.cost,
      })}\n`,
    )
    console.log(`ERROR ${name} (${String(kind)}) ${String(error).slice(0, 1500)}`)
  } finally {
    try {
      await removeGlassHome(home)
    } catch (error) {
      console.warn(`Couldn't remove ${home}: ${String(error)}`)
    }
  }
}

mkdirSync(join(folder, "traces"), { recursive: true })

mkdirSync(join(folder, "evidence"), { recursive: true })

if (real)
  writeFileSync(
    join(flow, "_state.json"),
    JSON.stringify(
      {
        metrics: [
          { id: "pass", label: "All checks", kind: "binary" },
          { id: "code", label: "Code checks", kind: "binary" },
          { id: "judge", label: "Judge checks", kind: "binary" },
        ],
      },
      null,
      2,
    ),
  )

buildBundles()

const packed = spawnSync("pnpm exec vp pack", {
  cwd: evals,
  shell: true,
  encoding: "utf8",
})

if (packed.status !== 0) throw new Error(packed.stderr)

const finished = new Set(rows().map(({ prompt_id, rep }) => `${prompt_id}#${rep}`))

const waiting = Array.from({ length: real ? Number(values.reps) : 1 }, (_, rep) =>
  chosen.map((picked) => ({ picked, rep })),
)
  .flat()
  .filter(({ picked, rep }) => !finished.has(`${picked.id}#${rep}`))

await Promise.all(
  Array.from({ length: Number(values.parallel) }, async () => {
    for (let next = waiting.shift(); next !== undefined; next = waiting.shift())
      await attempt(next.picked, next.rep)
  }),
)

const page = writeChecksPage(flow, folder, rows())

console.log(
  `${rows().filter(({ grade }) => grade.pass === 1).length} of ${rows().length} pass. ${page}`,
)

process.exit(0)
