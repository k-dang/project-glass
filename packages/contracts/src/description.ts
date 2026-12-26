import { Schema } from "effect"
import { ConnectionError } from "./connection"

export class SavedDescription extends Schema.Class<SavedDescription>("SavedDescription")({
  description: Schema.String,
  descriptionHtml: Schema.String,
  updatedAt: Schema.DateTimeUtcFromString,
}) {}

export class DescriptionChanged extends Schema.TaggedError<DescriptionChanged>()(
  "DescriptionChanged",
  { current: Schema.String },
) {}

export class DescriptionRejected extends Schema.TaggedError<DescriptionRejected>()(
  "DescriptionRejected",
  { message: Schema.String },
) {}

export const UpdateDescriptionError = Schema.Union([
  DescriptionChanged,
  DescriptionRejected,
  ConnectionError,
])
