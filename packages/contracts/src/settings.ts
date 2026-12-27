import { Schema } from "effect"

export class SettingsError extends Schema.TaggedError<SettingsError>()("SettingsError", {
  message: Schema.String,
}) {}

export class InvalidWorktreesFolder extends Schema.TaggedError<InvalidWorktreesFolder>()(
  "InvalidWorktreesFolder",
  { message: Schema.String },
) {}
