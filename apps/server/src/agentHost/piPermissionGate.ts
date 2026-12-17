import type { PermissionMode } from "@glass/contracts"
import { Data, Effect, FileSystem, Option, Predicate, Schema } from "effect"
import { dirname, resolve } from "node:path"
import { isInside } from "./FolderFiles"
import { ToolInput } from "./toolCalls"

const GATE_FLAG = "glass-permission-gate"

// WARNING: pi keeps a flag's value across an extension reload, gives it to no other extension, and refuses to start when nothing registers it.
export const piPermissionGateFlags = (token: string) => [`--${GATE_FLAG}`, token]

// WARNING: pi loads extensions in the order of their flags, so this one, given first, takes the token out of process.argv before a user's extension can read it. pi blocks a tool call whose handler throws.
// WARNING: pi tells every extension a dialog's title, so the token goes in the placeholder, which it doesn't.
// WARNING: An extension can register any tool name, even a built-in's or one like Glass's, so the source comes only from where pi says the tool did.
export const piPermissionGateExtension = (glassTools: string) => `
const flag = ${JSON.stringify(GATE_FLAG)}
const glassTools = ${JSON.stringify(glassTools)}

const sourceOf = (path) => {
  if (path === glassTools) return "glass"
  return path?.startsWith("builtin:") ? path : null
}

export default function (pi) {
  const given = process.argv.indexOf("--" + flag)
  if (given !== -1) process.argv.splice(given, 2)

  pi.registerFlag(flag, { type: "string" })

  pi.on("tool_call", async ({ toolName, input }, ctx) => {
    const token = pi.getFlag(flag)
    if (typeof token !== "string") throw new Error("Glass can't check this tool call.")
    const tool = pi.getAllTools().find(({ name }) => name === toolName)
    const call = { toolName, source: sourceOf(tool?.sourceInfo?.path), input }
    const answer = await ctx.ui.input("Glass permission", token + JSON.stringify(call), { signal: ctx.signal })
    if (answer === undefined) return { block: true, reason: "Nobody answered this Permission request." }
    const { allowed, reason } = JSON.parse(answer)
    if (allowed !== true) return { block: true, reason }
  })
}
`

const GatedCall = Schema.Struct({
  toolName: Schema.String,
  source: Schema.NullOr(Schema.String),
  input: ToolInput,
})

export type Ruling = Data.TaggedEnum<{
  Answer: { readonly refusal: string | null }
  Ask: { readonly toolName: string; readonly input: ToolInput }
}>

export const Ruling = Data.taggedEnum<Ruling>()

export const gatedCallIn = (placeholder: string | undefined, token: string | null) =>
  token !== null && placeholder?.startsWith(token) ? placeholder.slice(token.length) : null

const decodeGatedCall = Schema.decodeUnknownOption(Schema.fromJsonString(GatedCall))

export const gateAnswer = (refusal: string | null) =>
  JSON.stringify(refusal === null ? { allowed: true } : { allowed: false, reason: refusal })

// WARNING: A codemode script reaches this device only through other tools, and pi sends each of those calls through the gate.
const neverAsks: ReadonlyMap<string, string> = new Map([
  ["read", "builtin:read"],
  ["grep", "builtin:grep"],
  ["find", "builtin:find"],
  ["ls", "builtin:ls"],
  ["codemode", "builtin:codemode"],
  ["tool_search", "builtin:tool-search"],
  ["list_mcp_resources", "builtin:mcp"],
  ["list_mcp_resource_templates", "builtin:mcp"],
  ["read_mcp_resource", "builtin:mcp"],
])

const editsFiles: ReadonlyMap<string, string> = new Map([
  ["edit", "builtin:edit"],
  ["write", "builtin:write"],
])

// WARNING: pi writes through links, and through one whose target is missing it creates the file there.
const staysIn = (
  root: string,
  path: string,
): Effect.Effect<boolean, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const real = yield* Effect.option(fs.realPath(path))

    if (Option.isSome(real)) return real.value === root || isInside(root, real.value)

    const isLink = Option.isSome(yield* Effect.option(fs.readLink(path)))

    return !isLink && dirname(path) !== path && (yield* staysIn(root, dirname(path)))
  })

// WARNING: pi expands a leading ~, @ or file: and turns unusual spaces into plain ones, so such a path can leave the folder without looking like it.
const isInFolder = (folder: string, path: Schema.Json | undefined) =>
  Predicate.isString(path) && !/^(?:[~@]|file:)|[^\S ]/i.test(path)
    ? FileSystem.FileSystem.pipe(
        Effect.flatMap((fs) => fs.realPath(folder)),
        Effect.flatMap((root) => staysIn(root, resolve(folder, path))),
        Effect.orElseSucceed(() => false),
      )
    : Effect.succeed(false)

export const rulingOn = Effect.fnUntraced(function* (
  gatedCall: string,
  mode: PermissionMode | null,
  folder: string,
) {
  const call = Option.getOrUndefined(decodeGatedCall(gatedCall))

  if (call === undefined)
    return Ruling.Answer({ refusal: "Glass couldn't read this tool call, so it blocked it." })

  if (mode === "bypassPermissions") return Ruling.Answer({ refusal: null })

  if (mode !== "default" && mode !== "acceptEdits")
    return Ruling.Answer({
      refusal: "Glass doesn't know this Thread's Permission mode, so it blocked this tool call.",
    })

  const { toolName, source, input } = call

  const isAllowed =
    source === "glass" ||
    neverAsks.get(toolName) === source ||
    (mode === "acceptEdits" &&
      editsFiles.get(toolName) === source &&
      (yield* isInFolder(folder, input["path"])))

  return isAllowed ? Ruling.Answer({ refusal: null }) : Ruling.Ask({ toolName, input })
})
