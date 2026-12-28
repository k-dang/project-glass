import { Clock, Effect } from "effect"

export const inRealTime = Effect.provideService(Clock.Clock, Clock.Clock.defaultValue())
