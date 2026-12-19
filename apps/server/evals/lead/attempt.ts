import { execFileSync, spawn } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { leadInstructions } from "../../src/agentHost/leadInstructions"
import { cases } from "./cases.ts"
import { judged } from "./judge.ts"
import type { Case, Evidence } from "./model.ts"

const server = fileURLToPath(new URL("../..", import.meta.url))

const windows = process.platform === "win32"

export const prepare = (folder: string) => {
  const instructions = join(folder, "instructions.md")
  mkdirSync(join(folder, "evidence"), { recursive: true })

  if (!existsSync(instructions)) writeFileSync(instructions, leadInstructions)

  execFileSync(
    "pnpm exec vp pack evals/lead/evalAgentHost.ts --no-config --format esm --platform node --target node24 --no-clean -d dist-eval",
    { cwd: server, shell: true, stdio: "ignore" },
  )
}

export const wanted = (only: string | undefined) => {
  const ids = only?.split(",")
  const unknown = ids?.find((id) => !cases.some((known) => known.id === id))

  if (unknown !== undefined) throw new Error(`There is no case ${unknown}`)

  return cases
    .filter(({ id }) => ids === undefined || ids.includes(id))
    .map((found) => ({
      id: found.id,
      prompt: found.about,
      tags: [found.area, ...(found.mustHold ? ["must hold"] : [])],
      found,
    }))
}

// WARNING: Claude Code reads .claude/CLAUDE.md from every folder above its own, and Windows keeps its temp folder under the user's.
const awayFromUser =
  windows && process.env["PUBLIC"] !== undefined
    ? { TEMP: process.env["PUBLIC"], TMP: process.env["PUBLIC"] }
    : {}

const kill = (pid: number | undefined) => {
  if (pid === undefined) return

  if (windows) execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" })
  else process.kill(-pid, "SIGKILL")
}

const played = (variables: Readonly<Record<string, string>>, seconds: number) =>
  new Promise<void>((done, fail) => {
    const env = {
      ...Object.fromEntries(
        Object.entries(process.env).filter(([name]) => !/^(CLAUDE|ANTHROPIC)/i.test(name)),
      ),
      ...awayFromUser,
      ...variables,
    }

    const child = spawn("pnpm exec vp test run -c evals/lead/vite.config.ts", {
      cwd: server,
      env,
      shell: true,
      detached: !windows,
      stdio: ["ignore", "pipe", "pipe"],
    })

    let said = ""

    const limit = setTimeout(() => {
      fail(Object.assign(new Error(`Took over ${seconds}s`), { failure_class: "timeout" }))
      kill(child.pid)
    }, seconds * 1000)

    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (text) => {
        said += text
      })

    child.on("error", fail)
    child.on("close", (code) => {
      clearTimeout(limit)

      if (code === 0) done()
      else
        fail(
          new Error(
            said
              .split("\n")
              .filter((line) => line.includes("Error"))
              .slice(0, 3)
              .join("\n"),
          ),
        )
    })
  })

const PLAY_SECONDS = 15 * 60

export const attempt = async (
  id: string,
  {
    folder,
    rep,
    model,
    live,
  }: {
    readonly folder: string
    readonly rep: number
    readonly model: string
    readonly live: string
  },
) => {
  const file = resolve(folder, "evidence", `${id}_rep${rep}.json`)

  if (!existsSync(file))
    await played(
      {
        LEAD_EVAL_CASE: id,
        LEAD_EVAL_LIVE: live,
        LEAD_EVAL_OUT: file,
        LEAD_EVAL_INSTRUCTIONS: resolve(folder, "instructions.md"),
        LEAD_EVAL_HOST: join(server, "dist-eval", "evalAgentHost.mjs"),
        LEAD_EVAL_MODEL: model,
      },
      PLAY_SECONDS,
    )

  const evidence: Evidence = JSON.parse(readFileSync(file, "utf8"))

  if (evidence.model !== model) rmSync(file)

  return {
    evidence,
    transcript: evidence.trace,
    model: evidence.model,
    usage: evidence.usage,
    stop_reason: evidence.stopReason,
  }
}

export const graded = async (found: Case, evidence: Evidence, ask: typeof judged = judged) => {
  const questions = found.checks.flatMap((check) => ("ask" in check ? [check] : []))

  const { verdicts = [], ...billed } =
    questions.length === 0
      ? {}
      : await ask(
          found,
          evidence,
          questions.map((check) => check.ask),
        )

  const results = [
    ...found.checks.flatMap((check) =>
      "holds" in check ? [{ name: check.name, holds: check.holds(evidence), why: "" }] : [],
    ),
    ...questions.map(({ name }, index) => ({
      name,
      holds: verdicts[index]?.answer === "yes",
      why: ` (${verdicts[index]?.reason})`,
    })),
  ]

  const held = results.filter(({ holds }) => holds).length

  return {
    ...billed,
    grade: { pass: held === results.length ? 1 : 0, checks: held / results.length },
    explanation: {
      pass: results.map(({ name, holds, why }) => `${holds ? "✓" : "✗"} ${name}${why}`).join("\n"),
    },
  }
}

export const measured = ({ turns, costUsd }: Evidence) => ({
  cost_usd: costUsd,
  tool_calls: turns.flatMap(({ calls }) => calls).length,
  reply_words: turns
    .flatMap(({ texts }) => texts)
    .join(" ")
    .split(/\s+/)
    .filter((word) => word !== "").length,
})
