import { Schema } from "effect"
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { realHome } from "./isolateHome"
import { isolatedClaudeEnvironment } from "./pinnedClaude"

const Credentials = Schema.fromJsonString(
  Schema.Struct({
    claudeAiOauth: Schema.Struct({ accessToken: Schema.String, expiresAt: Schema.Number }),
  }),
)

const storedCredentials = (home: string) => {
  const config = process.env["CLAUDE_CONFIG_DIR"] || join(home, ".claude")
  const file = join(config, ".credentials.json")

  if (existsSync(file)) return readFileSync(file, "utf8")

  if (process.platform !== "darwin")
    throw new Error("No Claude Code login. Run claude once to sign in before recording.")

  return execFileSync(
    "/usr/bin/security",
    ["find-generic-password", "-s", "Claude Code-credentials", "-w"],
    {
      encoding: "utf8",
      env: { ...process.env, HOME: home },
    },
  )
}

export const loginToken = () => {
  const given = process.env["CLAUDE_CODE_OAUTH_TOKEN"]

  if (given) return given

  const { claudeAiOauth } = Schema.decodeUnknownSync(Credentials)(storedCredentials(realHome()))

  if (claudeAiOauth.expiresAt < Date.now())
    throw new Error("Your Claude Code login has expired. Run claude once to renew it.")

  return claudeAiOauth.accessToken
}

export const claudeLoginEnvironment = (home: string) => ({
  ...isolatedClaudeEnvironment(home),
  CLAUDE_CODE_OAUTH_TOKEN: loginToken(),
  ANTHROPIC_MODEL: "haiku",
})
