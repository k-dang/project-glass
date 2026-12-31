import { assert, it } from "@effect/vitest"
import { Schema } from "effect"
import { McpSchema, Tool } from "effect/ai"
import { GlassToolkit } from "./server"

const tools = Object.values(GlassToolkit.tools)

const decodeInput = Schema.decodeUnknownSync(McpSchema.ToolJson)

const isUnion = Schema.is(Schema.Struct({ anyOf: Schema.Array(Schema.JsonObject) }))

const optionalOfferingNull = (tool: Tool.Any) => {
  const { properties = {}, required = [] } = decodeInput(Tool.getJsonSchema(tool))

  return Object.entries(properties).flatMap(([name, property]) =>
    !required.includes(name) &&
    isUnion(property) &&
    property.anyOf.some(({ type }) => type === "null")
      ? [`${tool.name}: ${name}`]
      : [],
  )
}

it("makes every tool refuse unknown arguments", () => {
  assert.deepStrictEqual(
    tools.flatMap((tool) => (Tool.getStrictMode(tool) === true ? [] : [tool.name])),
    [],
  )
})

it("offers null for no tool's optional argument", () => {
  assert.deepStrictEqual(tools.flatMap(optionalOfferingNull), [])
})

const MAX_DESCRIPTION_CHARS = 600

it("keeps tool descriptions short, leaving details to arguments and refusals", () => {
  assert.deepStrictEqual(
    tools.flatMap(({ name, description = "" }) =>
      description.length > MAX_DESCRIPTION_CHARS ? [`${name}: ${description.length}`] : [],
    ),
    [],
  )
})
