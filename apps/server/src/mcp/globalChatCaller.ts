import { Effect, Predicate } from "effect"
import { explained, GlassToolFailure } from "./glassTools"
import { McpCaller } from "./McpCredentials"

const callingGlobalChat = McpCaller.current.pipe(
  Effect.filterOrFail(
    Predicate.isTagged("GlobalChat"),
    () => new GlassToolFailure({ message: "Only the Global chat can use this tool." }),
  ),
)

export const asGlobalChat = <A, E extends Parameters<typeof explained>[0]>(
  work: Effect.Effect<A, E>,
) => Effect.andThen(callingGlobalChat, work.pipe(Effect.mapError(explained)))
