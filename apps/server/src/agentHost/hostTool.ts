import { flow, Record, Result, Schema } from "effect"

export interface ToolReply {
  readonly accepted: boolean
  readonly text: string
}

export interface ToolOptions<A, Key extends string, Reply> {
  readonly name: string
  readonly description: string
  readonly input: Schema.ConstraintDecoder<A> & {
    readonly fields: Record.ReadonlyRecord<Key, Schema.Top>
  }
  readonly descriptions: NoInfer<Record.ReadonlyRecord<Key, string>>
  readonly reply: (value: A) => Reply
}

export const decodeCall = <A>(schema: Schema.ConstraintDecoder<A>) =>
  flow(
    Schema.decodeUnknownResult(schema, { errors: "all" }),
    Result.mapError(({ message }): ToolReply => ({ accepted: false, text: message })),
  )

export const toolParameters = <Key extends string>(
  input: { readonly fields: Record.ReadonlyRecord<Key, Schema.Top> },
  descriptions: NoInfer<Record.ReadonlyRecord<Key, string>>,
) => {
  const properties = Record.map(descriptions, (description, key) => ({
    ...Schema.toJsonSchemaDocument(input.fields[key]).schema,
    description,
  }))

  return {
    type: "object",
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  } as const
}

export const hostTool = <A, Key extends string>({
  input,
  descriptions,
  reply,
  ...tool
}: ToolOptions<A, Key, ToolReply> & { readonly label: string }) => ({
  ...tool,
  parameters: toolParameters(input, descriptions),
  reply: flow(decodeCall(input), Result.map(reply), Result.merge),
})

export type HostTool = ReturnType<typeof hostTool>
