import { acceptedCallInput, PermissionRequestPart, ToolCallPart } from "@glass/contracts"
import { Predicate, Schema } from "effect"

export const GLASS_MCP_SERVER = "glass"

export const GLASS_TOOLS_MCP_SERVER = "glass_tools"

const mcpPrefix = (server: string) => `mcp__${server}__`

export const GLASS_MCP_PREFIX = mcpPrefix(GLASS_MCP_SERVER)

export const GLASS_TOOLS_MCP_PREFIX = mcpPrefix(GLASS_TOOLS_MCP_SERVER)

const glassPrefixOf = (name: string) =>
  [GLASS_MCP_PREFIX, GLASS_TOOLS_MCP_PREFIX].find((prefix) => name.startsWith(prefix))

const shownName = (name: string) => name.slice(glassPrefixOf(name)?.length ?? 0)

export const ToolInput = Schema.Record(Schema.String, Schema.Json)

export type ToolInput = typeof ToolInput.Type

const MAX_OUTPUT_CHARS = 100_000

const SUMMARY_CHARS = 160

const oneLine = (text: string) => {
  const flattened = text.replace(/\s+/g, " ").trim()

  return flattened.length > SUMMARY_CHARS ? `${flattened.slice(0, SUMMARY_CHARS - 1)}…` : flattened
}

const summarizeInput = (input: ToolInput) => {
  const named = ["command", "path", "file_path", "pattern", "url", "query"]
    .map((key) => input[key])
    .find(Predicate.isString)

  return oneLine(named ?? Object.values(input).find(Predicate.isString) ?? "")
}

export const runningToolCall = (
  toolCallId: string,
  name: string,
  input: ToolInput,
  parentToolCallId: string | null,
) =>
  ToolCallPart.make({
    toolCallId,
    name: shownName(name),
    inputSummary: summarizeInput(input),
    input: JSON.stringify(input, null, 2),
    output: null,
    status: "running",
    parentToolCallId,
  })

const creator = <S extends Schema.Decoder<unknown>>(
  name: string,
  input: S,
  created: (input: S["Type"]) => ReadonlyArray<string>,
) => {
  const accepted = acceptedCallInput(name, input)

  return {
    name,
    createdBy: (call: typeof ToolCallPart.Type) => {
      const written = accepted(call)

      return written === null ? [] : created(written)
    },
  }
}

const creators = [
  creator("Write", Schema.Struct({ file_path: Schema.String }), ({ file_path }) => [file_path]),
  creator("write", Schema.Struct({ path: Schema.String }), ({ path }) => [path]),
  creator(
    "apply_patch",
    Schema.Struct({ added: Schema.Array(Schema.String) }),
    ({ added }) => added,
  ),
]

export const fileCreatingTools = creators.map(({ name }) => name)

export const filesCreatedBy = (call: typeof ToolCallPart.Type) =>
  creators.flatMap(({ createdBy }) => createdBy(call))

export const permissionRequest = (requestId: string, toolName: string, input: ToolInput) =>
  PermissionRequestPart.make({
    requestId,
    toolName,
    inputSummary: summarizeInput(input),
    input: JSON.stringify(input, null, 2),
    status: "waiting",
    reason: null,
  })

export const toolOutput = (text: string) =>
  text.length > MAX_OUTPUT_CHARS ? `${text.slice(0, MAX_OUTPUT_CHARS)}\n… (output cut short)` : text
