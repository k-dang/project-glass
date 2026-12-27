import { Ajv } from "ajv"
import { Option, Predicate, Schema } from "effect"
import { execSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { Notification, requestResults, ServerRequest } from "../src/agentHost/codex/protocol"
import { isJsonObject, type Json } from "./replay"

export const CODEX_PROGRAM = "codex-cli 0.177.3"

const methods = z.object({
  oneOf: z.array(
    z.object({
      properties: z.object({
        method: z.object({ enum: z.tuple([z.string()]) }),
        params: z.object({ $ref: z.string().optional() }).optional(),
      }),
    }),
  ),
})

type Side = "out" | "in"

type Check = (value: Json) => boolean

interface Exchange {
  readonly side: Side
  readonly message: Check
  readonly response?: Check
}

const glassResults = new Map(
  Object.entries(requestResults).map(([method, result]) => [
    method,
    Schema.decodeUnknownOption(result),
  ]),
)

const fromCodex = Schema.decodeUnknownOption(Schema.Union([Notification, ServerRequest]))

export const codexConversation = (envelope: Check, exchanges: ReadonlyMap<string, Exchange>) => {
  const pending = { in: new Map<Json, string>(), out: new Map<Json, string>() }

  const check = (side: Side, value: Json) => {
    if (
      !isJsonObject(value) ||
      !envelope(value) ||
      ["method", "error", "result"].filter((key) => key in value).length !== 1
    )
      return "Invalid Codex JSON-RPC envelope"

    const method = value["method"]
    const id = value["id"]

    if (Predicate.isString(method)) {
      const rule = exchanges.get(method)

      if (!rule && side === "out") return "Unknown outgoing Codex method"

      if (rule) {
        if (
          rule.side !== side ||
          (id === undefined) !== (rule.response === undefined) ||
          !rule.message(value)
        )
          return `Invalid Codex message for ${method}`

        if (side === "in" && Option.isNone(fromCodex(value)))
          return `Glass cannot read Codex ${method}`
      }

      if (id !== undefined) {
        if (pending[side].has(id)) return "Duplicate Codex request ID"
        pending[side].set(id, method)
      }

      return undefined
    }

    if (id === undefined) return "Codex response without an ID"
    const requests = pending[side === "in" ? "out" : "in"]
    const request = requests.get(id)

    if (request === undefined) return "Unexpected Codex response"
    requests.delete(id)

    if ("error" in value) return undefined
    const response = exchanges.get(request)?.response

    if (!response) return "Unexpected Codex result"
    const result = value["result"]

    if (result === undefined || !response(result)) return `Invalid Codex result for ${request}`
    const decode = glassResults.get(request)

    if (side === "in" && (!decode || Option.isNone(decode(result))))
      return `Glass cannot read the result of ${request}`

    return undefined
  }

  return {
    check,
    finish: () =>
      pending.in.size + pending.out.size > 0 ? "A Codex request had no response" : undefined,
  }
}

const loadProtocol = (home: string) => {
  const options = { cwd: home, env: { ...process.env, CODEX_HOME: home } }
  const installed = execSync("codex --version", options).toString().trim()

  if (installed !== CODEX_PROGRAM)
    throw new Error(
      `Recordings pin ${CODEX_PROGRAM}, but codex --version says ${installed}. Install it, or update CODEX_PROGRAM.`,
    )

  execSync("codex app-server generate-json-schema --experimental --out protocol", options)
  const file = join(home, "protocol", "codex_app_server_protocol.schemas.json")

  const bundle = z
    .looseObject({ definitions: z.looseObject({}) })
    .parse(JSON.parse(readFileSync(file, "utf8")))

  const validator = new Ajv({
    allowUnionTypes: true,
    strictTuples: true,
    strictTypes: false,
    validateFormats: false,
  }).addSchema(bundle, "codex")

  const compile = (path: string) => {
    const check = validator.getSchema(`codex${path}`)

    if (!check) throw new Error(`Missing ${CODEX_PROGRAM} schema for ${path}`)

    return check
  }

  const checked = new Map<string, Exchange>()

  const compileMethods = (name: string, used: ReadonlyArray<string>) => {
    const side = name.startsWith("Client") ? "out" : "in"
    const { oneOf } = methods.parse(bundle.definitions[name])

    for (const method of used) {
      const index = oneOf.findIndex(({ properties }) => properties.method.enum[0] === method)
      const match = oneOf[index]

      if (!match) throw new Error(`${CODEX_PROGRAM} no longer defines ${method}`)
      const message = compile(`#/definitions/${name}/oneOf/${index}`)

      if (name.endsWith("Request")) {
        const ref = match.properties.params?.$ref

        if (!ref?.endsWith("Params")) throw new Error(`Missing generated params for ${method}`)
        checked.set(method, {
          side,
          message,
          response: compile(ref.replace(/Params$/, "Response")),
        })
      } else checked.set(method, { side, message })
    }
  }

  compileMethods("ClientRequest", Object.keys(requestResults))

  compileMethods(
    "ServerRequest",
    ServerRequest.members.map((member) => member.fields.method.literal),
  )

  compileMethods(
    "ServerNotification",
    Notification.members.map((member) => member.fields.method.literal),
  )

  compileMethods("ClientNotification", ["initialized"])

  const envelope = compile("#/definitions/JSONRPCMessage")

  return () => codexConversation(envelope, checked)
}

let protocol: ReturnType<typeof loadProtocol> | undefined

export const checkCodexProtocol = (home: string) => (protocol ??= loadProtocol(home))
