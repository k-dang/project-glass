import type { AgentCommand, AgentModels, RequestAnswer, RequestNotWaiting } from "@glass/contracts"
import type { Effect, Scope } from "effect"
import type { DeliveredMessage, DeliveredTurn } from "./deliveredMessage"
import type {
  GlassToolsAccess,
  HostThreadError,
  HostEvent,
  ReviewBrief,
  SteersNotTakenIn,
  TurnSettings,
} from "./protocol"
import type { WrittenSkills } from "./sentSkills"
import type { StopEnding } from "./turnLoop"

export interface HarnessSession {
  readonly configure: (settings: TurnSettings) => Effect.Effect<void, HostThreadError>
  readonly startTurn: (
    turnId: string,
    message: DeliveredTurn,
  ) => Effect.Effect<void, HostThreadError>
  readonly steer: (message: DeliveredMessage) => Effect.Effect<void, HostThreadError>
  readonly stopTurn: (turnId: string, ending: StopEnding) => Effect.Effect<SteersNotTakenIn | null>
  readonly stopBackgroundTask: (taskId: string) => Effect.Effect<void, HostThreadError>
  readonly answer: (
    requestId: string,
    answer: RequestAnswer,
  ) => Effect.Effect<void, RequestNotWaiting | HostThreadError>
  readonly closed: Effect.Effect<void>
  readonly stopped: Effect.Effect<boolean>
}

export interface SessionStart {
  readonly folder: string
  readonly thread: string
  readonly skills: ReadonlyArray<WrittenSkills>
  readonly report: (event: HostEvent) => Effect.Effect<void>
  readonly turnChanged: (turnId: string | null) => Effect.Effect<void>
}

export type StartedSession = Effect.Effect<HarnessSession, HostThreadError, Scope.Scope>

export interface HarnessAdapter {
  readonly models: Effect.Effect<AgentModels, HostThreadError>
  readonly commands: (
    folder: string,
    skills: ReadonlyArray<WrittenSkills>,
  ) => Effect.Effect<ReadonlyArray<AgentCommand>, HostThreadError>
  readonly start: (
    options: SessionStart & { readonly tools: GlassToolsAccess; readonly instructions: string },
  ) => StartedSession
  readonly startReview: (options: SessionStart & { readonly review: ReviewBrief }) => StartedSession
}

export interface PiHarnessAdapter extends HarnessAdapter {
  readonly startGlobalChat: (
    options: SessionStart & { readonly tools: GlassToolsAccess },
  ) => StartedSession
}
