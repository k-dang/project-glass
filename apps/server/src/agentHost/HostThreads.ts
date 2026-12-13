import {
  type AgentCommand,
  type AgentHarness,
  type AgentModels,
  type HostAnswer,
  RequestNotWaiting,
} from "@glass/contracts"
import { leadInstructions, leadNotesInstructions } from "./leadInstructions"
import { PICTURES, threadInstructions } from "./threadInstructions"
import { join } from "node:path"
import {
  Context,
  Duration,
  Effect,
  Exit,
  FiberHandle,
  FileSystem,
  Layer,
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
import { WriteLock } from "../writeLock"
import { Journal } from "./Journal"
import { writeSentSkills } from "./sentSkills"
import {
  type GlobalChatStart,
  type ThreadStart,
  type StartOutcome,
  HostThreadError,
  type HostEvent,
  type UnacknowledgedTurn,
  type SkillSource,
  type TurnSettings,
} from "./protocol"

const threadLock = WriteLock.keyed("HostThreads.thread")

export type Harnesses = Readonly<Record<AgentHarness, HarnessAdapter>> & {
  readonly pi: PiHarnessAdapter
}

interface Running {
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
    readonly models: (harness: AgentHarness) => Effect.Effect<AgentModels, HostThreadError>
    readonly commands: (
      harness: AgentHarness,
      folder: string,
      skills: ReadonlyArray<SkillSource>,
    ) => Effect.Effect<ReadonlyArray<AgentCommand>, HostThreadError>
    readonly start: (start: ThreadStart) => Effect.Effect<StartOutcome, HostThreadError>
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
  static readonly make = (adapters: Harnesses) =>
    Layer.effect(
      HostThreads,
      Effect.gen(function* () {
        const journal = yield* Journal
        const glassTools = yield* HostGlassTools
        const fs = yield* FileSystem.FileSystem

        const written = (folder: string, skills: ReadonlyArray<SkillSource>) =>
          writeSentSkills(folder, skills).pipe(Effect.provideService(FileSystem.FileSystem, fs))

        const keepPicturesOutOfGit = (folder: string) =>
          fs.makeDirectory(join(folder, PICTURES), { recursive: true }).pipe(
            Effect.andThen(fs.writeFileString(join(folder, PICTURES, ".gitignore"), "*\n")),
            Effect.catchTag("PlatformError", (cause) =>
              Effect.logWarning("Couldn't make a Thread's picture folder", cause).pipe(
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
        const running = new Map<string, Running>()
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

        const withThread = threadLock.exclusive

        const retire = (threadId: string, thread: Running | undefined) =>
          Effect.suspend(() => {
            if (thread === undefined) return Effect.void

            if (running.get(threadId) === thread) running.delete(threadId)

            return Scope.close(thread.scope, Exit.void)
          })

        // WARNING: Glass starts a Thread before each of its Turns, and that touch keeps the harness from being released in between.
        const idleRelease = Effect.fnUntraced(function* (threadId: string, scope: Scope.Closeable) {
          const timer = yield* FiberHandle.make<void>().pipe(Scope.provide(scope))
          let working = false
          let armed = 0

          const idle = runningTurn(threadId).pipe(
            Effect.map((turnId) => turnId === null && !working),
          )

          const release = (token: number) =>
            withThread(
              threadId,
              Effect.gen(function* () {
                const thread = running.get(threadId)

                if (thread?.scope === scope && token === armed && (yield* idle))
                  yield* retire(threadId, thread)
              }),
            )

          const touch = Effect.gen(function* () {
            const token = ++armed

            if (!(yield* idle)) return yield* FiberHandle.clear(timer)

            // WARNING: Retiring closes the scope that owns the timer, so the release runs in the host's scope.
            return yield* FiberHandle.run(
              timer,
              Effect.sleep(releaseIdleAfter).pipe(
                Effect.andThen(release(token).pipe(Effect.forkIn(hostScope))),
                Effect.asVoid,
              ),
            ).pipe(Effect.asVoid)
          })

          const workingChanged = (now: boolean) =>
            Effect.suspend(() => {
              working = now

              return touch
            })

          return { touch, workingChanged }
        })

        const open = Effect.fnUntraced(
          function* (
            threadId: string,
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

            const scope = yield* Scope.fork(hostScope)

            yield* Scope.addFinalizer(
              scope,
              Effect.suspend(() =>
                running.get(threadId) === undefined ? setTurn(threadId, null) : Effect.void,
              ),
            )

            const idle = yield* idleRelease(threadId, scope)

            const report = (event: HostEvent) => journal.append(threadId, event)

            const turnChanged = (turnId: string | null) =>
              setTurn(threadId, turnId).pipe(Effect.andThen(idle.touch))

            const session = yield* startSession({
              report,
              turnChanged,
              workingChanged: idle.workingChanged,
            }).pipe(
              Scope.provide(scope),
              Effect.onError(() => Scope.close(scope, Exit.void)),
            )

            const thread: Running = {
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
        }: ThreadStart) {
          return yield* open(threadId, (hooks) =>
            Effect.gen(function* () {
              const adapter = adapters[harness]

              const options = {
                folder,
                thread: threadId,
                skills: yield* written(folder, skills),
                ...hooks,
              }

              if (review !== null) return yield* adapter.startReview({ ...options, review })

              yield* keepPicturesOutOfGit(folder)
              const tools = yield* glassTools.access(threadId, runningTurn(threadId))

              return yield* adapter.start({
                ...options,
                tools,
                instructions: lead
                  ? `${threadInstructions}
${leadInstructions}
${leadNotesInstructions}`
                  : threadInstructions,
              })
            }),
          )
        })

        const startGlobalChat = Effect.fn("HostThreads.startGlobalChat")(function* ({
          threadId,
          folder,
          tools,
        }: GlobalChatStart) {
          return yield* open(threadId, (hooks) =>
            adapters.pi.startGlobalChat({ folder, thread: threadId, skills: [], tools, ...hooks }),
          )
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
          models: (harness) => adapters[harness].models,
          commands: (harness, folder, skills) =>
            written(folder, skills).pipe(
              Effect.flatMap((paths) => adapters[harness].commands(folder, paths)),
              Effect.scoped,
            ),
          start,
          startGlobalChat,
          startTurn: Effect.fnUntraced(function* (threadId, turnId, message, settings) {
            const thread = yield* find(threadId)

            if (!sameSettings(thread.applied, settings)) {
              yield* thread.session.configure(settings)
              thread.applied = settings
            }

            return yield* thread.session.startTurn(turnId, message).pipe(Effect.uninterruptible)
          }),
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
          unacknowledgedTurns: Effect.all([
            SubscriptionRef.get(runningTurns),
            journal.unacknowledgedEnds,
          ]).pipe(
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
