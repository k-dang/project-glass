import { flow, Record, Result, Schema } from "effect"

interface ToolReply {
  readonly accepted: boolean
  readonly text: string
}

const replyTo = <A>(schema: Schema.ConstraintDecoder<A>, reply: (value: A) => ToolReply) =>
  flow(
    Schema.decodeUnknownResult(schema, { errors: "all" }),
    Result.match({
      onFailure: (error): ToolReply => ({ accepted: false, text: error.message }),
      onSuccess: reply,
    }),
  )

export const hostTool = <A, Key extends string>({
  input,
  descriptions,
  reply,
  ...tool
}: {
  readonly name: string
  readonly label: string
  readonly description: string
  readonly input: Schema.ConstraintDecoder<A> & {
    readonly fields: Record.ReadonlyRecord<Key, Schema.Top>
  }
  readonly descriptions: NoInfer<Record.ReadonlyRecord<Key, string>>
  readonly reply: (value: A) => ToolReply
}) => {
  const properties = Record.map(descriptions, (description, key) => ({
    ...Schema.toJsonSchemaDocument(input.fields[key]).schema,
    description,
  }))

  return {
    ...tool,
    parameters: {
      type: "object",
      properties,
      required: Object.keys(properties),
      additionalProperties: false,
    } as const,
    reply: replyTo(input, reply),
  }
}

export type HostTool = ReturnType<typeof hostTool>
