import { Context } from "effect"
import { randomUUID } from "node:crypto"

export const NewId = Context.Reference<(subject: string) => string>("@glass/server/NewId", {
  defaultValue: () => () => randomUUID(),
})
