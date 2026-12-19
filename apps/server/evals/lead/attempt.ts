import { exec, execSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { leadInstructions } from "../../src/agentHost/leadInstructions"
import { withoutClaude } from "../../test/pinnedClaude"
import { loginToken } from "../../test/recordClaudeLogin"
import { cases } from "./cases.ts"
import { callsOf } from "./cases/shared.ts"
import { judged } from "./judge.ts"
import type { Case, Evidence } from "./model.ts"

export const server = fileURLToPath(new URL("../..", import.meta.url))

export const packHost = () =>
  execSync(
    "pnpm exec vp pack evals/lead/evalAgentHost.ts --no-config --format esm --platform node --target node24 --no-clean -d dist-eval",
    { cwd: server, stdio: ["ignore", "ignore", "inherit"] },
  )

export const prepare = (folder: string) => {
  const instructions = join(folder, "instructions.md")
  mkdirSync(join(folder, "evidence"), { recursive: true })

  if (!existsSync(instructions)) writeFileSync(instructions, leadInstructions)

  packHost()
}

export const wanted = (only: string | undefined) => {
  const ids = only?.split(",") ?? cases.map(({ id }) => id)
  const unknown = ids.find((id) => !cases.some((known) => known.id === id))

  if (unknown !== undefined) throw new Error(`There is no case ${unknown}`)

  return cases
    .filter(({ id }) => ids.includes(id))
    .map((found) => ({
      id: found.id,
      prompt: found.about,
      tags: [found.area, ...(found.mustHold ? ["must hold"] : [])],
      found,
    }))
}

// WARNING: Claude Code reads .claude/CLAUDE.md from every folder above its own, and Windows keeps its temp folder under the user's.
const awayFromUser =
  process.platform === "win32" ? { TEMP: process.env["PUBLIC"], TMP: process.env["PUBLIC"] } : {}

const play = async (id: string, file: string, variables: Readonly<Record<string, string>>) => {
  await promisify(exec)("pnpm exec vp test run -c evals/lead/vite.config.ts", {
    cwd: server,
    maxBuffer: Infinity,
    env: {
      ...withoutClaude(),
      ...awayFromUser,
      LEAD_EVAL_CASE: id,
      LEAD_EVAL_OUT: file,
      ...variables,
    },
  })
}

const readEvidence = (file: string): Evidence => JSON.parse(readFileSync(file, "utf8"))

export const attempt = async (
  id: string,
  { folder, rep, model }: { readonly folder: string; readonly rep: number; readonly model: string },
) => {
  const file = resolve(folder, "evidence", `${id}_rep${rep}.json`)

  if (!existsSync(file))
    await play(id, file, {
      CLAUDE_CODE_OAUTH_TOKEN: loginToken(),
      LEAD_EVAL_MODEL: model,
      LEAD_EVAL_INSTRUCTIONS: resolve(folder, "instructions.md"),
    })

  const evidence = readEvidence(file)

  return {
    evidence,
    transcript: evidence.trace,
    model: evidence.model,
    usage: evidence.usage,
    stop_reason: evidence.stopReason,
  }
}

const codeChecks = ({ checks }: Case, evidence: Evidence) =>
  checks
    .filter((check) => "holds" in check)
    .map(({ name, holds }) => ({ name, holds: holds(evidence), why: "" }))

export const missedWhenScripted = async (found: Case, file: string) => {
  await play(found.id, file, {})

  return codeChecks(found, readEvidence(file)).filter(({ holds }) => !holds)
}

export const graded = async (found: Case, evidence: Evidence) => {
  const questions = found.checks.filter((check) => "ask" in check)

  const { verdicts, ...billed } =
    questions.length === 0
      ? { verdicts: [] }
      : await judged(
          found,
          evidence,
          questions.map(({ ask }) => ask),
        )

  const results = [
    ...codeChecks(found, evidence),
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

export const measured = (evidence: Evidence) => ({
  cost_usd: evidence.costUsd,
  tool_calls: callsOf(evidence).length,
  reply_words: evidence.turns
    .flatMap(({ texts }) => texts)
    .join(" ")
    .split(/\s+/)
    .filter((word) => word !== "").length,
})
