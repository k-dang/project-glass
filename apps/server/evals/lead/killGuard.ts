import type { HookCallback, PreToolUseHookInput } from "@anthropic-ai/claude-agent-sdk"

const killsByName =
  /\b(taskkill|tskill|pkill|killall|fuser|wmic|kill-port|fkill|stop-process|spps|stop-service|stop-computer|restart-computer|shutdown|logoff|terminateprocess|win32_process)\b|\.kill\(|\bkill\b[^\n;|&]*\s-1\b/i

export const stopsOthersProcesses = ({
  tool_name: tool,
  tool_input: input,
}: Pick<PreToolUseHookInput, "tool_name" | "tool_input">) => {
  if (tool.startsWith("mcp__")) return false

  const text = JSON.stringify(input)

  return killsByName.test(text) || (tool === "PowerShell" && /\bkill\b/i.test(text))
}

// WARNING: A play runs on the user's own machine as the user, so these commands reach every process they have.
export const killGuard: HookCallback = async (hook) =>
  hook.hook_event_name === "PreToolUse" && stopsOthersProcesses(hook)
    ? {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason:
            "This command can stop processes you didn't start, so it isn't allowed here.",
        },
      }
    : {}
