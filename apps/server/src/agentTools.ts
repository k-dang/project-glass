export type AgentTools = "none" | "read-only"

const claudeReadTools = ["Read", "Grep", "Glob"]

type ToolList = Record<"read-only" | "review", ReadonlyArray<string>>

export const claudeTools: ToolList = {
  "read-only": claudeReadTools,
  review: [...claudeReadTools, "Bash"],
}

const piReadTools = ["read", "grep", "find", "ls"]

export const piTools: ToolList = {
  "read-only": piReadTools,
  review: [...piReadTools, "bash"],
}

export const isolatedPiResources = [
  "--no-extensions",
  "--no-mcp",
  "--no-skills",
  "--no-prompt-templates",
  "--no-themes",
  "--no-context-files",
  "--no-approve",
]

export const claudeTaskFlags: Record<AgentTools, ReadonlyArray<string>> = {
  none: ["--setting-sources", "", "--tools", ""],
  "read-only": ["--restricted", "--tools", claudeTools["read-only"].join(",")],
}

export const piTaskFlags = (tools: AgentTools) => [
  ...isolatedPiResources,
  ...(tools === "none" ? ["--no-tools"] : ["--tools", piTools[tools].join(",")]),
]
