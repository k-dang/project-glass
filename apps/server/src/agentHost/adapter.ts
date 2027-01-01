import type { AgentCommand, AgentModels, HostAnswer, RequestNotWaiting } from "@glass/contracts"
import { Effect, type Scope } from "effect"
import type { DeliveredMessage, DeliveredTurn } from "./deliveredMessage"
import {
  type GlassToolsAccess,
  HostThreadError,
  type HostEvent,
  type ReviewBrief,
  type TurnSettings,
} from "./protocol"
import type { WrittenSkills } from "./sentSkills"

export interface RunningTurn {
  readonly id: string
  readonly mark: string | null
}

export interface HarnessSession {
  readonly fresh: boolean
  readonly commands: Effect.Effect<ReadonlyArray<AgentCommand>, HostThreadError>
  readonly configure: (settings: TurnSettings) => Effect.Effect<void, HostThreadError>
  readonly startTurn: (
    turnId: string,
    message: DeliveredTurn,
  ) => Effect.Effect<"taken" | "notTaken", HostThreadError>
  readonly steer: (message: DeliveredMessage) => Effect.Effect<void, HostThreadError>
  readonly stopTurn: (turnId: string) => Effect.Effect<boolean>
  readonly stopBackgroundTask: (taskId: string) => Effect.Effect<void, HostThreadError>
  readonly answer: (
    requestId: string,
    answer: HostAnswer,
  ) => Effect.Effect<void, RequestNotWaiting | HostThreadError>
  readonly closed: Effect.Effect<void>
  readonly stopped: Effect.Effect<boolean>
  readonly runningTurn: Effect.Effect<RunningTurn | null>
}

export interface SessionCopy {
  readonly thread: string
  readonly runningTurn: Effect.Effect<RunningTurn | null>
  readonly leavesOut: (turnId: string | null) => Effect.Effect<void>
  readonly instructions: string
}

export const readBesideRunningTurn = Effect.fnUntraced(function* <A, E, R>(
  { runningTurn, leavesOut }: SessionCopy,
  read: Effect.Effect<A, E, R>,
) {
  let before = yield* runningTurn

  while (true) {
    const saved = yield* read
    const after = yield* runningTurn

    if (before?.id === after?.id && before?.mark === after?.mark) {
      yield* leavesOut(after?.id ?? null)

      return { saved, mark: after?.mark ?? null }
    }

    before = after
  }
})

export const nothingToCopy = new HostThreadError({
  message: "The Thread has no agent session to copy yet, so its side chat can't start.",
})

export interface SessionStart {
  readonly folder: string
  readonly thread: string
  readonly skills: ReadonlyArray<WrittenSkills>
  readonly report: (event: HostEvent) => Effect.Effect<boolean>
  readonly turnChanged: (turnId: string | null) => Effect.Effect<void>
  readonly workingChanged: (working: boolean) => Effect.Effect<void>
}

export type StartedSession = Effect.Effect<HarnessSession, HostThreadError, Scope.Scope>

export interface HarnessAdapter {
  readonly models: Effect.Effect<AgentModels, HostThreadError>
  readonly commands: (
    folder: string,
    skills: ReadonlyArray<WrittenSkills>,
  ) => Effect.Effect<ReadonlyArray<AgentCommand>, HostThreadError>
  readonly start: (
    options: SessionStart & {
      readonly tools: GlassToolsAccess
      readonly instructions: string
      readonly copy?: SessionCopy
    },
  ) => StartedSession
  readonly startReview: (options: SessionStart & { readonly review: ReviewBrief }) => StartedSession
}

export interface PiHarnessAdapter extends HarnessAdapter {
  readonly startGlobalChat: (
    options: SessionStart & { readonly tools: GlassToolsAccess },
  ) => StartedSession
}
