import * as Schema from "effect/Schema"

export const decodeEndpoint = Schema.decodeUnknownSync(
  Schema.Struct({ url: Schema.String, token: Schema.String }),
)
