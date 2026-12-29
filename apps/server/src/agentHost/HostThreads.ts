import {
  type AgentCommand,
  type AgentHarness,
  type HostAnswer,
  RequestNotWaiting,
  TurnCutOff,
  TurnEnded,
} from "@glass/contracts"
import { leadInstructions, leadNotesInstructions } from "./leadInstructions"
import {
  instructionsForLeads,
  instructionsWithoutCheckout,
  PICTURES,
  sideChatInstructions,
  threadInstructions,
} from "./threadInstructions"
import { join } from "node:path"
import {
  Context,
  DateTime,
  Duration,
  Effect,
  Exit,
  FiberHandle,
  FileSystem,
  Layer,
  Match,
  Option,
  Scope,
  SubscriptionRef,
} from "effect"
import type {
  HarnessAdapter,
  HarnessSession,
  PiHarnessAdapter,
  SessionStart,
  StartedSession,
} from "./adapter"
import type { DeliveredMessage, DeliveredTurn } from "./deliveredMessage"
import { HostGlassTools } from "./HostGlassTools"
import { HostHarnesses } from "./HostHarnesses"
import {
  type IdleEffect,
  type IdleEvent,
  startingIdleRelease,
  stepIdleRelease,
} from "./idleRelease"
import { WriteLock } from "../writeLock"
import { Journal } from "./Journal"
import { cachedFreshCommands } from "./commandListings"
import { writeSentSkills } from "./sentSkills"
import {
  type GlobalChatStart,
  type ThreadStart,
  type ThreadStarted,
  type StartOutcome,
  HostThreadError,
  type HostEvent,
  type UnacknowledgedTurn,
  type SkillSource,
  type TurnSettings,
} from "./protocol"
import { warn } from "../diagnosticLog"

const threadLock = WriteLock.keyed("HostThreads.thread")

export type Harnesses = Readonly<Record<AgentHarness, HarnessAdapter>> & {
  readonly pi: PiHarnessAdapter
}

interface Running {
  readonly harness: AgentHarness
  readonly scope: Scope.Closeable
  readonly session: HarnessSession
  readonly touch: Effect.Effect<void>
  applied: TurnSettings
}

export const releaseIdleAfter = Duration.minutes(10)

const sameSettings = (a: TurnSettings, b: TurnSettings) =>
  a.model === b.model && a.effort === b.effort && a.permissionMode === b.permissionMode

export class HostThreads extends Context.Service<
  HostThreads,
  {
    readonly commands: (listing: {
      readonly harness: AgentHarness
      readonly folder: string
      readonly skills: ReadonlyArray<SkillSource>
      readonly threadId: string | null
    }) => Effect.Effect<ReadonlyArray<AgentCommand>, HostThreadError>
    readonly start: (start: ThreadStart) => Effect.Effect<ThreadStarted, HostThreadError>
    readonly startGlobalChat: (
      start: GlobalChatStart,
    ) => Effect.Effect<StartOutcome, HostThreadError>
    readonly startTurn: (
      threadId: string,
      turnId: string,
      message: DeliveredTurn,
      settings: TurnSettings,
    ) => Effect.Effect<void, HostThreadError>
    readonly steer: (
      threadId: string,
      message: DeliveredMessage,
    ) => Effect.Effect<void, HostThreadError>
    readonly stopTurn: (threadId: string, turnId: string) => Effect.Effect<boolean>
    readonly stopBackgroundTask: (
      threadId: string,
      taskId: string,
    ) => Effect.Effect<void, HostThreadError>
    readonly answer: (
      threadId: string,
      requestId: string,
      answer: HostAnswer,
    ) => Effect.Effect<void, RequestNotWaiting | HostThreadError>
    readonly stop: (threadId: string) => Effect.Effect<void>
    readonly runningTurns: SubscriptionRef.SubscriptionRef<ReadonlyMap<string, string>>
    readonly unacknowledgedTurns: Effect.Effect<ReadonlyArray<UnacknowledgedTurn>>
  }
>()("@glass/server/agentHost/HostThreads") {
  static readonly layer = Layer.effect(
    HostThreads,
    Effect.gen(function* () {
      const harnesses = yield* HostHarnesses
      const journal = yield* Journal
      const glassTools = yield* HostGlassTools
      const fs = yield* FileSystem.FileSystem

      const written = (folder: string, skills: ReadonlyArray<SkillSource>) =>
        writeSentSkills(folder, skills).pipe(Effect.provideService(FileSystem.FileSystem, fs))

      const freshCommands = yield* cachedFreshCommands(written)

      const keepPicturesOutOfGit = (folder: string) =>
        Effect.gen(function* () {
          const ignore = `${PICTURES}/.gitignore`

          for (const path of [PICTURES, ignore])
            if (yield* fs.readLink(join(folder, path)).pipe(Effect.isSuccess))
              yield* new HostThreadError({
                message: `${path} in the Thread's folder is a link, and Glass doesn't write through links. Delete it there, then try again.`,
              })

          yield* fs.makeDirectory(join(folder, PICTURES), { recursive: true })
          yield* fs.writeFileString(join(folder, ignore), "*\n")
        }).pipe(
          Effect.catchTag("PlatformError", (cause) =>
            warn("Couldn't make a Thread's picture folder", cause).pipe(
              Effect.andThen(
                Effect.fail(
                  new HostThreadError({
                    message: "Glass couldn't make the Thread's picture folder. Try again.",
                  }),
                ),
              ),
            ),
          ),
        )

      const hostScope = yield* Scope.Scope
      const threadScopes = yield* Scope.fork(hostScope, "parallel")
      const running = new Map<string, Running>()
      const untoldLeftOut = new Map<string, string>()
      const runningTurns = yield* SubscriptionRef.make<ReadonlyMap<string, string>>(new Map())

      const setTurn = (threadId: string, turnId: string | null) =>
        SubscriptionRef.update(runningTurns, (turns) => {
          const next = new Map(turns)

          if (turnId === null) next.delete(threadId)
          else next.set(threadId, turnId)

          return next
        })

      const runningTurn = (threadId: string) =>
        SubscriptionRef.get(runningTurns).pipe(Effect.map((turns) => turns.get(threadId) ?? null))

      const cutOffTurn = Effect.fnUntraced(function* (threadId: string) {
        const turnId = yield* runningTurn(threadId)

        if (turnId === null) return

        yield* journal.append(
          threadId,
          TurnEnded.make({
            turnId,
            ended: { at: yield* DateTime.now, ending: TurnCutOff.make({}) },
          }),
        )
        yield* setTurn(threadId, null)
      })

      const withThread = threadLock.exclusive

      const retire = (threadId: string, thread: Running | undefined) =>
        Effect.suspend(() => {
          if (thread === undefined) return Effect.void

          if (running.get(threadId) === thread) running.delete(threadId)

          return Scope.close(thread.scope, Exit.void)
        })

      const idleRelease = Effect.fnUntraced(function* (threadId: string, scope: Scope.Closeable) {
        const timer = yield* FiberHandle.make<void>().pipe(Scope.provide(scope))
        let state = startingIdleRelease

        const apply = (effect: IdleEffect): Effect.Effect<void> =>
          Match.value(effect).pipe(
            Match.discriminatorsExhaustive("type")({
              none: () => Effect.void,
              disarm: () => FiberHandle.clear(timer),
              arm: ({ token }) =>
                FiberHandle.run(
                  timer,
                  Effect.sleep(releaseIdleAfter).pipe(
                    Effect.andThen(release(token).pipe(Effect.forkIn(hostScope))),
                    Effect.asVoid,
                  ),
                ).pipe(Effect.asVoid),
              retire: () => retire(threadId, running.get(threadId)),
            }),
          )

        const send = (event: IdleEvent) =>
          Effect.suspend(() => {
            const step = stepIdleRelease(state, event)
            state = step.state

            return apply(step.effect)
          })

        const release = (token: number): Effect.Effect<void> =>
          withThread(
            threadId,
            Effect.suspend(() =>
              running.get(threadId)?.scope === scope
                ? send({ type: "elapsed", token })
                : Effect.void,
            ),
          )

        return {
          touch: send({ type: "touched" }),
          turnChanged: (turnId: string | null) =>
            send({ type: "turnChanged", running: turnId !== null }),
          workingChanged: (working: boolean) => send({ type: "workingChanged", working }),
        }
      })

      const open = Effect.fnUntraced(
        function* (
          threadId: string,
          harness: AgentHarness,
          startSession: (
            hooks: Pick<SessionStart, "report" | "turnChanged" | "workingChanged">,
          ) => StartedSession,
        ) {
          const current = running.get(threadId)

          if (current !== undefined) {
            if (!(yield* current.session.stopped)) {
              yield* current.touch

              return "alreadyRunning" as const
            }

            yield* retire(threadId, current)
          }

          const scope = yield* Scope.fork(threadScopes)

          yield* Scope.addFinalizer(
            scope,
            Effect.suspend(() =>
              running.get(threadId) === undefined ? cutOffTurn(threadId) : Effect.void,
            ),
          )

          const idle = yield* idleRelease(threadId, scope)

          const report = (event: HostEvent) => journal.append(threadId, event)

          const turnChanged = (turnId: string | null) =>
            setTurn(threadId, turnId).pipe(Effect.andThen(idle.turnChanged(turnId)))

          const session = yield* startSession({
            report,
            turnChanged,
            workingChanged: idle.workingChanged,
          }).pipe(
            Scope.provide(scope),
            Effect.onError(() => Scope.close(scope, Exit.void)),
          )

          const thread: Running = {
            harness,
            scope,
            session,
            touch: idle.touch,
            applied: { model: null, effort: null, permissionMode: null },
          }

          running.set(threadId, thread)
          yield* idle.touch

          yield* session.closed.pipe(
            Effect.andThen(withThread(threadId, retire(threadId, thread))),
            Effect.forkIn(scope),
          )

          return "started" as const
        },
        (effect, threadId) => withThread(threadId, effect),
      )

      const start = Effect.fn("HostThreads.start")(function* ({
        threadId,
        harness,
        folder,
        review,
        skills,
        lead,
        hasCheckout,
        sideChatOf,
      }: ThreadStart) {
        const adapter = yield* harnesses.adapter(harness)

        yield* open(threadId, harness, (hooks) =>
          Effect.gen(function* () {
            const options = {
              folder,
              thread: threadId,
              skills: yield* written(folder, skills),
              ...hooks,
            }

            if (review !== null) return yield* adapter.startReview({ ...options, review })

            if (hasCheckout) yield* keepPicturesOutOfGit(folder)

            const tools = yield* glassTools.access({
              threadId,
              lead,
              runningTurn: runningTurn(threadId),
            })

            if (sideChatOf !== null) {
              const sideChat = sideChatInstructions(sideChatOf)

              return yield* adapter.start({
                ...options,
                tools,
                instructions: `${instructionsWithoutCheckout}\n${sideChat}`,
                copy: {
                  thread: sideChatOf,
                  runningTurn: withThread(
                    sideChatOf,
                    Effect.suspend(
                      () => running.get(sideChatOf)?.session.runningTurn ?? Effect.succeed(null),
                    ),
                  ),
                  leavesOut: (turnId) =>
                    Effect.sync(() => {
                      if (turnId === null) untoldLeftOut.delete(threadId)
                      else untoldLeftOut.set(threadId, turnId)
                    }),
                  instructions: sideChat,
                },
              })
            }

            return yield* adapter.start({
              ...options,
              tools,
              instructions: lead
                ? `${instructionsForLeads}
${leadInstructions}
${leadNotesInstructions}`
                : hasCheckout
                  ? threadInstructions
                  : instructionsWithoutCheckout,
            })
          }),
        ).pipe(Effect.tapError(() => harnesses.recheck(harness)))

        return { leftOut: untoldLeftOut.get(threadId) ?? null }
      })

      const startGlobalChat = Effect.fn("HostThreads.startGlobalChat")(function* ({
        threadId,
        folder,
        tools,
      }: GlobalChatStart) {
        const pi = yield* harnesses.adapter("pi")

        return yield* open(threadId, "pi", (hooks) =>
          pi.startGlobalChat({ folder, thread: threadId, skills: [], tools, ...hooks }),
        ).pipe(Effect.tapError(() => harnesses.recheck("pi")))
      })

      const find = (threadId: string) =>
        Effect.suspend(() => {
          const thread = running.get(threadId)

          return thread === undefined
            ? Effect.fail(
                new HostThreadError({
                  message: "The Thread's harness isn't running.",
                }),
              )
            : Effect.succeed(thread)
        })

      const threads = HostThreads.of({
        commands: ({ harness, folder, skills, threadId }) =>
          Effect.gen(function* () {
            const fromSession =
              threadId === null
                ? Option.none()
                : yield* withThread(
                    threadId,
                    Effect.gen(function* () {
                      const thread = running.get(threadId)

                      return thread === undefined || (yield* thread.session.stopped)
                        ? Option.none()
                        : Option.some(yield* thread.session.commands)
                    }),
                  )

            if (Option.isSome(fromSession)) return fromSession.value

            const adapter = yield* harnesses.adapter(harness)

            return yield* freshCommands(adapter, { harness, folder, skills }).pipe(
              Effect.provideService(FileSystem.FileSystem, fs),
            )
          }).pipe(Effect.scoped),
        start,
        startGlobalChat,
        startTurn: Effect.fnUntraced(
          function* (threadId, turnId, message, settings) {
            const thread = yield* find(threadId)
            yield* thread.touch
            yield* harnesses.adapter(thread.harness)

            if (!sameSettings(thread.applied, settings)) {
              yield* thread.session.configure(settings)
              thread.applied = settings
            }

            yield* thread.session.startTurn(turnId, message).pipe(
              Effect.tap((outcome) =>
                Effect.sync(() => {
                  if (outcome === "taken") untoldLeftOut.delete(threadId)
                }),
              ),
              Effect.uninterruptible,
            )
          },
          (effect, threadId) => withThread(threadId, effect),
        ),
        steer: (threadId, message) =>
          find(threadId).pipe(Effect.flatMap(({ session }) => session.steer(message))),
        stopTurn: (threadId, turnId) =>
          Effect.suspend(
            () => running.get(threadId)?.session.stopTurn(turnId) ?? Effect.succeed(false),
          ),
        stopBackgroundTask: (threadId, taskId) =>
          Effect.suspend(
            () =>
              running.get(threadId)?.session.stopBackgroundTask(taskId) ??
              Effect.fail(new HostThreadError({ message: "The Thread's agent isn't running." })),
          ),
        answer: (threadId, requestId, answer) =>
          Effect.suspend(() => {
            const thread = running.get(threadId)

            return thread === undefined
              ? Effect.fail(new RequestNotWaiting())
              : thread.session.answer(requestId, answer)
          }),
        stop: (threadId) =>
          withThread(
            threadId,
            Effect.suspend(() => retire(threadId, running.get(threadId))),
          ),
        runningTurns,
        unacknowledgedTurns: Effect.all(
          [SubscriptionRef.get(runningTurns), journal.unacknowledgedEnds],
          { concurrency: 1 },
        ).pipe(
          Effect.map(([turns, ended]) => [
            ...Array.from(turns, ([threadId, turnId]) => ({ threadId, turnId })),
            ...ended,
          ]),
        ),
      })

      return threads
    }),
  )
}
