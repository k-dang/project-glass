import { exec } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { promisify } from "node:util"
import { fileURLToPath } from "node:url"
import { withoutClaude } from "../../test/pinnedClaude"
import { loginToken } from "../../test/recordClaudeLogin"
import { callsOf } from "./cases/shared.ts"
import { judged } from "./judge.ts"
import type { Case, Evidence } from "./model.ts"

// WARNING: Claude Code reads .claude/CLAUDE.md from every folder above its own, and Windows keeps its temp folder under the user's.
const awayFromUser =
  process.platform === "win32" ? { TEMP: process.env["PUBLIC"], TMP: process.env["PUBLIC"] } : {}

const play = async (id: string, file: string, scripted: boolean): Promise<Evidence> => {
  if (scripted || !existsSync(file))
    await promisify(exec)("pnpm exec vp test run -c evals/lead/vite.config.ts", {
      cwd: fileURLToPath(new URL("../..", import.meta.url)),
      maxBuffer: Infinity,
      env: {
        ...withoutClaude(),
        ...awayFromUser,
        CLAUDE_CODE_OAUTH_TOKEN: scripted ? "" : loginToken(),
        LEAD_EVAL_CASE: id,
        LEAD_EVAL_OUT: file,
        LEAD_EVAL_SCRIPTED: scripted ? "1" : "",
      },
    })

  return JSON.parse(readFileSync(file, "utf8"))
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

export const attempt = async (found: Case, file: string, scripted: boolean) => {
  const evidence = await play(found.id, file, scripted)

  return {
    checks: await grade(found, evidence, scripted),
    costUsd: evidence.costUsd,
    toolCalls: callsOf(evidence).length,
    replyWords: evidence.turns
      .flatMap(({ texts }) => texts)
      .join(" ")
      .split(/\s+/)
      .filter((word) => word !== "").length,
  }
}
