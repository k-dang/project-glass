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

const switchedOff = (features: ReadonlyArray<string>) =>
  Object.fromEntries(features.map((feature) => [feature, false]))

const codexExtras = [
  "apps",
  "config_tools",
  "default_mode_request_user_input",
  "goals",
  "hooks",
  "image_generation",
  "memories",
  "multi_agent",
  "multi_agent_v2",
  "plugins",
  "request_permissions_tool",
  "standalone_web_search",
]

const isolatedCodexConfig = (userServers: ReadonlyArray<string>) => ({
  web_search: "disabled",
  project_doc_max_bytes: 0,
  notify: [],
  skills: { include_instructions: false, bundled: { enabled: false } },
  mcp_servers: Object.fromEntries(userServers.map((name) => [name, { enabled: false }])),
})

// WARNING: Keep both the empty environments and the switched-off features: each confines a Codex that ignores the other.
export const codexTaskLimits = (userServers: ReadonlyArray<string>) =>
  ({
    environments: [],
    sandbox: "read-only",
    approvalPolicy: "never",
    config: {
      ...isolatedCodexConfig(userServers),
      features: switchedOff([...codexExtras, "shell_tool", "unified_exec", "view_image"]),
    },
  }) as const

// WARNING: Keep the read-only start and the untrusted mark. Codex trusts a folder it starts in with write access, and a worktree of a trusted clone, and then runs what the PR's .codex/config.toml names.
export const codexReviewLimits = (userServers: ReadonlyArray<string>, checkout: string) =>
  ({
    sandbox: "read-only",
    approvalPolicy: "never",
    config: {
      ...isolatedCodexConfig(userServers),
      projects: { [checkout]: { trust_level: "untrusted" } },
      features: switchedOff(codexExtras),
    },
  }) as const
