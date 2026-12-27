import { Schema } from "effect"

export const GraphQLError = Schema.Struct({
  type: Schema.optional(Schema.String),
  message: Schema.String,
  path: Schema.optional(Schema.Array(Schema.Union([Schema.String, Schema.Number]))),
})

export type GraphQLError = typeof GraphQLError.Type

const missingTypes = new Set(["NOT_FOUND", "FORBIDDEN"])

export const isMissing = ({ type }: GraphQLError) => missingTypes.has(type ?? "")

// WARNING: Accepting a forbidden field inside a PR would show checks it hides as absent.
export const isMissingNode = (error: GraphQLError) =>
  isMissing(error) && error.path?.length === 2 && error.path[0] === "nodes"
