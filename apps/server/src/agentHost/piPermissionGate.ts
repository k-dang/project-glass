import type { PermissionMode } from "@glass/contracts"
import { Data, Effect, FileSystem, Option, type PlatformError, Predicate, Schema } from "effect"
import { randomUUID } from "node:crypto"
import { dirname, relative, resolve } from "node:path"
import { isInside, withoutLinksIn } from "./FolderFiles"
import { piFilesFolder, storedFile } from "./piFiles"
import { ToolInput } from "./toolCalls"

const GATE_FLAG = "glass-permission-gate"

const gateExtension = (glassExtensions: ReadonlyArray<string>) => `
const flag = ${JSON.stringify(GATE_FLAG)}
const glassExtensions = ${JSON.stringify(glassExtensions)}

const sourceOf = (path) => {
  if (glassExtensions.includes(path)) return "glass"
  return path?.startsWith("builtin:") ? path : null
}

export default function (pi) {
  const given = process.argv.indexOf("--" + flag)
  if (given !== -1) process.argv.splice(given, 2)

  pi.registerFlag(flag, { type: "string" })

  const gateToken = () => {
    const token = pi.getFlag(flag)
    if (typeof token !== "string" || token === "") throw new Error("Glass can't check this tool call.")
    return token
  }

  pi.on("session_start", (_event, ctx) => {
    const { defaultThinkingLevel, modelThinkingLevels } = pi.getSettings()
    ctx.ui.setStatus(gateToken(), JSON.stringify({ defaultThinkingLevel, modelThinkingLevels }))
  })

  pi.on("tool_call", async ({ toolName, input }, ctx) => {
    const tool = pi.getAllTools().find(({ name }) => name === toolName)
    const call = { toolName, source: sourceOf(tool?.sourceInfo?.path), input }
    const answer = await ctx.ui.input("Glass permission", gateToken() + JSON.stringify(call), { signal: ctx.signal })
    if (answer === undefined) return { block: true, reason: "Nobody answered this Permission request." }
    const { allowed, reason } = JSON.parse(answer)
    if (allowed !== true) return { block: true, reason }
  })
}
`

export const piPermissionGate = Effect.fnUntraced(function* (
  glassExtensions: ReadonlyArray<string>,
) {
  const token = randomUUID()

  const path = yield* storedFile(
    piFilesFolder,
    "permission-gate.js",
    gateExtension(glassExtensions),
  )

  return { token, flags: [`--${GATE_FLAG}`, token, "--extension", path] }
})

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
  token !== null && token.length > 0 && placeholder?.startsWith(token)
    ? placeholder.slice(token.length)
    : null

const decodeGatedCall = Schema.decodeUnknownOption(Schema.fromJsonString(GatedCall))

export const gateAnswer = (refusal: string | null) =>
  JSON.stringify(refusal === null ? { allowed: true } : { allowed: false, reason: refusal })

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

const ifPresent = (inspect: Effect.Effect<string, PlatformError.PlatformError>) =>
  inspect.pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(undefined)))

// WARNING: Git and pi run commands that files in .git and .pi name, so writing there needs the same permission as a command.
const isOrdinaryPathIn = (root: string, path: string) =>
  isInside(root, path) &&
  !relative(root, path)
    .split(/[\\/]/)
    .some((part) => /^\.(?:git|pi)[. ]*(?::|$)|~\d/i.test(part))

const canEditUnasked = (folder: string, path: Schema.Json | undefined) =>
  Effect.gen(function* () {
    if (!Predicate.isString(path) || !path || /^(?:[~@]|file:)|[^\S ]/i.test(path)) return false

    if (process.platform === "win32" && /^(?:[/\\]|[a-z]:(?![/\\]))/i.test(path)) return false

    let target = resolve(folder, path)

    if (!isOrdinaryPathIn(folder, target)) return false

    const fs = yield* FileSystem.FileSystem
    const root = yield* fs.realPath(folder)

    // WARNING: realPath opens whatever a link leads to, so refuse a link that leaves the folder first.
    yield* withoutLinksIn(fs, folder, root, path)

    while (true) {
      const real = yield* ifPresent(fs.realPath(target))

      if (real !== undefined) return real === root || isOrdinaryPathIn(root, real)

      if ((yield* ifPresent(fs.readLink(target))) !== undefined) return false

      const parent = dirname(target)

      if (parent === target) return false
      target = parent
    }
  }).pipe(Effect.orElseSucceed(() => false))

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
      (yield* canEditUnasked(folder, input["path"])))

  return isAllowed ? Ruling.Answer({ refusal: null }) : Ruling.Ask({ toolName, input })
})
