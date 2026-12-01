import { Effect, Predicate } from "effect"
import type { HostEvent } from "../src/agentHost/protocol"

export const reportingTurns =
  (
    report: (event: HostEvent) => Effect.Effect<unknown>,
    turnChanged: (turnId: string | null) => Effect.Effect<void>,
  ) =>
  (event: HostEvent) =>
    report(event).pipe(
      Effect.andThen(
        Effect.suspend(() => {
          if (Predicate.isTagged(event, "TurnStarted")) return turnChanged(event.turnId)

          if (Predicate.isTagged(event, "TurnEnded")) return turnChanged(null)

          return Effect.void
        }),
      ),
    )
