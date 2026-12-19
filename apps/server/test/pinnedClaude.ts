import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { installedProgram } from "./replay"

export const pinnedClaude = () => {
  const sdk = createRequire(import.meta.url).resolve("@anthropic-ai/claude-agent-sdk")

  const platform = createRequire(sdk).resolve(
    `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/package.json`,
  )

  return join(platform, "..", process.platform === "win32" ? "claude.exe" : "claude")
}

export const pinnedClaudeProgram = () =>
  installedProgram(
    join(
      dirname(createRequire(import.meta.url).resolve("@anthropic-ai/claude-agent-sdk")),
      "package.json",
    ),
  )

export const withoutClaude = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^(CLAUDE|ANTHROPIC)/i.test(name)),
  )

export const isolatedClaudeEnvironment = (home: string) => ({
  CLAUDE_CONFIG_DIR: join(home, ".claude"),
  ANTHROPIC_BASE_URL: "",
  ANTHROPIC_API_KEY: "",
  ANTHROPIC_AUTH_TOKEN: "",
  CLAUDE_CODE_OAUTH_TOKEN: "",
  CLAUDE_CODE_USE_BEDROCK: "",
  CLAUDE_CODE_USE_VERTEX: "",
  CLAUDE_CODE_USE_FOUNDRY: "",
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
})

export const fakeAnthropicEnvironment = (home: string, url: string) => ({
  ...isolatedClaudeEnvironment(home),
  ANTHROPIC_BASE_URL: url,
  ANTHROPIC_API_KEY: "sk-ant-glass-test-fake",
})
