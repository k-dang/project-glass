import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk"

// SAFETY: each message carries only the fields Glass reads; Claude Code sends many more.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-unsafe-dictionary-type -- See SAFETY above.
export const sdkMessage = (fields: Readonly<Record<string, unknown>>) => fields as SDKMessage
