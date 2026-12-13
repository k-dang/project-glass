import { Context } from "effect"
import { randomUUID } from "node:crypto"

export const NewId = Context.Reference<() => string>("@glass/server/NewId", {
  defaultValue: () => randomUUID,
})
