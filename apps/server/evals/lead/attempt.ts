import { exec } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { withoutClaude } from "../../test/pinnedClaude"
import { loginToken } from "../../test/recordClaudeLogin"
import { callsOf } from "./cases/shared.ts"
import { judged } from "./judge.ts"
import type { Case, Evidence } from "./model.ts"

export const LEAD = "claude-opus-5-5"

export const server = fileURLToPath(new URL("../..", import.meta.url))

export interface Run {
  readonly folder: string
  readonly scripted: boolean
}

interface Graded {
  readonly checks: ReadonlyArray<{
    readonly name: string
    readonly holds: boolean
    readonly why: string
  }>
  readonly costUsd: number
  readonly toolCalls: number
  readonly replyWords: number
}

// WARNING: Claude Code reads .claude/CLAUDE.md from every folder above its own, and Windows keeps its temp folder under the user's.
const awayFromUser =
  process.platform === "win32" ? { TEMP: process.env["PUBLIC"], TMP: process.env["PUBLIC"] } : {}

const readJson = (file: string) => JSON.parse(readFileSync(file, "utf8"))

const play = async (id: string, file: string, { folder, scripted }: Run): Promise<Evidence> => {
  if (scripted || !existsSync(file))
    await promisify(exec)("pnpm exec vp test run -c evals/lead/vite.config.ts", {
      cwd: server,
      maxBuffer: Infinity,
      env: {
        ...withoutClaude(),
        ...awayFromUser,
        CLAUDE_CODE_OAUTH_TOKEN: scripted ? "" : loginToken(),
        LEAD_EVAL_CASE: id,
        LEAD_EVAL_LIVE: scripted ? "oracle" : "claude",
        LEAD_EVAL_OUT: file,
        LEAD_EVAL_INSTRUCTIONS: join(folder, "instructions.md"),
        LEAD_EVAL_HOST: join(server, "dist-eval/evalAgentHost.mjs"),
        LEAD_EVAL_MODEL: LEAD,
      },
    })

  return readJson(file)
}

const grade = async (found: Case, evidence: Evidence, scripted: boolean) => {
  const questions = scripted ? [] : found.checks.filter((check) => "ask" in check)

  const verdicts =
    questions.length === 0
      ? []
      : await judged(
          found,
          evidence,
          questions.map(({ ask }) => ask),
        )

  return [
    ...found.checks
      .filter((check) => "holds" in check)
      .map(({ name, holds }) => ({ name, holds: holds(evidence), why: "" })),
    ...verdicts.map(({ answer, reason }, index) => ({
      name: questions[index]?.name ?? "",
      holds: answer === "yes",
      why: ` (${reason})`,
    })),
  ]
}

export const attempt = async (found: Case, rep: number, run: Run): Promise<Graded> => {
  const name = `${found.id}_${rep}.json`
  const file = join(run.folder, "grades", name)

  if (!run.scripted && existsSync(file)) return readJson(file)

  const evidence = await play(found.id, join(run.folder, "evidence", name), run)

  const graded: Graded = {
    checks: await grade(found, evidence, run.scripted),
    costUsd: evidence.costUsd,
    toolCalls: callsOf(evidence).length,
    replyWords: evidence.turns
      .flatMap(({ texts }) => texts)
      .join(" ")
      .split(/\s+/)
      .filter((word) => word !== "").length,
  }

  writeFileSync(file, JSON.stringify(graded, null, 2))

  return graded
}
