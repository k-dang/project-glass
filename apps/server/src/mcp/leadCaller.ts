import { Effect, Option, Predicate } from "effect"
import type { Threads } from "../Threads"
import { GlassToolFailure } from "./glassTools"
import { McpCaller } from "./McpCredentials"

const notUnderALead = new GlassToolFailure({
  message: "Only a Lead and the Threads it started can use this tool, and you are neither.",
})

export const callingUnderLead = (threads: Threads["Service"]) =>
  Effect.gen(function* () {
    const caller = yield* McpCaller.current

    if (!Predicate.isTagged(caller, "Thread")) return yield* notUnderALead

    const leadId = yield* threads.leadOf(caller.threadId)

    if (Option.isNone(leadId)) return yield* notUnderALead

    return { writer: caller, leadId: leadId.value }
  })
