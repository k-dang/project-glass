import {
  AgentHarness,
  HarnessChecking,
  HarnessOff,
  HarnessSettings,
  type HarnessStatuses,
  harnessStatuses,
  HarnessUnusable,
  ThreadError,
  RPC_PATH,
} from "@glass/contracts"
import {
  Context,
  Data,
  Result,
  Duration,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Option,
  Predicate,
  PubSub,
  Schedule,
  Schema,
  Scope,
  Stream,
  SubscriptionRef,
} from "effect"
import type { RpcClientError } from "effect/rpc"
import { Socket } from "effect/socket"
import { SqlClient } from "effect/sql"
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { closeSync, mkdirSync, openSync } from "node:fs"
import { dirname } from "node:path"
import {
  HEALTH_PATH,
  HOST_TOKEN_HEADER,
  hostRecordPath,
  readHostRecord,
  RecordedHost,
  SHUTDOWN_PATH,
} from "./agentHost/hostAddress"
import {
  AgentHostRpcs,
  type HarnessesProbed,
  hostPort,
  type HostReplaced,
  newHostToken,
} from "./agentHost/protocol"
import { writeDataFile } from "./dataFiles"
import { followHost, greet } from "./hostJournal"
import {
  attachedOf,
  hostedOn,
  type LocalHostEvent,
  noHost,
  pendingFollow,
  stepLocalHost,
} from "./localHostState"
import { GlassToolRelay, ToolCallOrigin } from "./mcp/GlassToolRelay"
import type { ThreadHost } from "./ThreadTurns"
import { type HostClient, lostHost } from "./Placement"
import { nodeEntry } from "./processes"
import { connectRpcClient } from "./rpcSocket"
import { ServerConfig } from "./ServerConfig"
import { SettingsStore } from "./SettingsStore"
import { Transcripts } from "./Transcripts"
import { WriteLock } from "./writeLock"

const hostLock = WriteLock.keyed("LocalAgentHost.host")

const hostKey = "host"

const holdingHost = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.andThen(hostLock.held, effect)

const REATTACH_DEADLINE = "10 seconds"

const HEALTH_DEADLINE = "5 seconds"

export const JOURNAL_RETRY_SPACING = Duration.seconds(1)

class ReattachTimedOut extends Data.TaggedError("ReattachTimedOut") {}

const lostConnection = (error: RpcClientError.RpcClientError | ThreadError | HostReplaced) =>
  Predicate.isTagged(error, "RpcClientError")

const unavailable = () =>
  new ThreadError({
    message:
      "Glass couldn't start the process that runs Threads. Try again; Glass's backend log has the details.",
  })

const sameHarnesses = Schema.toEquivalence(HarnessSettings)

const hostUrl = (port: number, path: string) => `http://127.0.0.1:${port}${path}`

const glassStartedNoOtherTurn = (running: string | null, hostTurn: string) =>
  running === null || running === hostTurn

const busyWithItsTurns = Effect.succeed(false)

const gone = (port: number) =>
  Effect.tryPromise((signal) => fetch(hostUrl(port, HEALTH_PATH), { signal })).pipe(
    Effect.map((response) => !response.ok),
    Effect.timeoutOrElse({ duration: HEALTH_DEADLINE, orElse: () => busyWithItsTurns }),
    Effect.orElseSucceed(() => true),
  )

const shutDownHost = ({ port, token }: Pick<RecordedHost, "port" | "token">) =>
  Effect.tryPromise((signal) =>
    fetch(hostUrl(port, SHUTDOWN_PATH), {
      method: "POST",
      headers: { [HOST_TOKEN_HEADER]: token },
      signal,
    }),
  ).pipe(
    Effect.timeoutOrElse({ duration: HEALTH_DEADLINE, orElse: () => Effect.void }),
    Effect.ignore,
  )

export type CarriedOn = ReadonlySet<string>

interface Resumed {
  readonly reattached: boolean
  readonly carriedOn: CarriedOn
}

const notResumed: Resumed = { reattached: false, carriedOn: new Set() }

interface Attached {
  readonly client: HostClient
  readonly scope: Scope.Closeable
}

export class LocalAgentHost extends Context.Service<
  LocalAgentHost,
  {
    readonly client: Effect.Effect<HostClient, ThreadError>
    readonly clientFor: (threadId: string) => Effect.Effect<HostClient, ThreadError>
    readonly unhost: (threadId: string) => Effect.Effect<void>
    readonly running: Effect.Effect<Option.Option<HostClient>>
    readonly resume: Effect.Effect<Resumed>
    readonly followReattached: Effect.Effect<void>
    readonly lifetimeOf: (client: ThreadHost) => Effect.Effect<Option.Option<Scope.Scope>>
    readonly subscribeStopped: Effect.Effect<
      Stream.Stream<ReadonlyArray<string>>,
      never,
      Scope.Scope
    >
    readonly harnesses: Stream.Stream<HarnessStatuses>
    readonly refreshHarness: (harness: AgentHarness) => Effect.Effect<void>
  }
>()("@glass/server/LocalAgentHost") {
  static readonly layer = Layer.effect(
    LocalAgentHost,
    Effect.gen(function* () {
      const config = yield* ServerConfig
      const settings = yield* SettingsStore
      const fs = yield* FileSystem.FileSystem
      const sql = yield* SqlClient.SqlClient
      const transcripts = yield* Transcripts
      const relay = yield* GlassToolRelay
      const webSocketConstructor = yield* Socket.WebSocketConstructor
      const backendScope = yield* Scope.Scope
      const stopped = yield* PubSub.unbounded<ReadonlyArray<string>>()
      const recordPath = hostRecordPath(config.dataDirectory)
      let host = noHost<Attached>()

      const savedHarnesses = settings.read().pipe(Effect.map(({ harnesses }) => harnesses))

      const statuses = yield* SubscriptionRef.make(
        harnessStatuses(AgentHarness.literals, () => HarnessChecking.make({})),
      )

      const hostless = (problem: string) =>
        savedHarnesses.pipe(
          Effect.map((saved) => (harness: AgentHarness) => saved[harness].enabled),
          Effect.orElseSucceed(() => () => true),
          Effect.flatMap((enabled) =>
            SubscriptionRef.set(
              statuses,
              harnessStatuses(AgentHarness.literals, (harness) =>
                enabled(harness) ? HarnessUnusable.make({ problem }) : HarnessOff.make({}),
              ),
            ),
          ),
        )

      const configure = (client: HostClient, probe: HarnessesProbed) =>
        savedHarnesses.pipe(
          Effect.flatMap((harnesses) => client.ConfigureHarnesses({ harnesses, probe })),
        )

      const step = (event: LocalHostEvent<Attached>) => {
        const before = host
        host = stepLocalHost(before, event)

        return before
      }

      const readBundleFingerprint = fs
        .readFile(config.agentHostBundle)
        .pipe(Effect.map((bundle) => createHash("sha256").update(bundle).digest("base64url")))

      const readRecord = readHostRecord(fs, recordPath).pipe(Effect.option)

      const forget = fs.remove(recordPath, { force: true }).pipe(Effect.ignore)

      const record = (recorded: RecordedHost) =>
        writeDataFile(fs, recordPath, Schema.encodeSync(RecordedHost)(recorded))

      const stop = (attached: Attached) =>
        hostLock.step(hostKey, {
          check: Effect.sync(() => attachedOf(host) === attached),
          save: (current) =>
            holdingHost(current ? forget.pipe(Effect.as(true)) : Effect.succeed(false)),
          apply: (current) =>
            holdingHost(
              Effect.gen(function* () {
                if (!current) return

                const before = step({ type: "stopped", attached })

                if (host === before) return

                yield* Effect.logWarning("The agent host stopped")
                yield* PubSub.publish(stopped, hostedOn(before))
                yield* hostless(lostHost)
                yield* Scope.close(attached.scope, Exit.void)
              }),
            ),
        })

      const attach = (recorded: RecordedHost, source: "new" | "recorded") =>
        Effect.gen(function* () {
          const scope = yield* Scope.fork(backendScope)

          return yield* Effect.gen(function* () {
            const connectionScope = yield* Scope.fork(scope)

            const client = yield* connectRpcClient(
              AgentHostRpcs,
              `ws://127.0.0.1:${recorded.port}${RPC_PATH}`,
              { [HOST_TOKEN_HEADER]: recorded.token },
            ).pipe(
              Effect.provideService(Socket.WebSocketConstructor, webSocketConstructor),
              Scope.provide(connectionScope),
            )

            const hostId = yield* greet(client)

            yield* configure(client, "all")

            const savedByThread = sql<{ readonly id: string; readonly saved: number }>`
              SELECT id, journal_saved AS saved FROM thread WHERE journal_host = ${hostId}
            `.pipe(
              Effect.map((rows) => new Map(rows.map(({ id, saved }) => [id, saved]))),
              Effect.orDie,
            )

            const attached: Attached = { client, scope }
            const fromOldestKept = { host: hostId, saved: 0 }

            const offer = followHost(client, fromOldestKept, {
              save: transcripts.save,
              savedByThread,
              relay,
              origin: ToolCallOrigin.ThisDevice(),
              calls: backendScope,
            })

            const reconnect = offer.pipe(Effect.flatten)
            const first = source === "new" ? yield* offer : reconnect

            yield* client.WatchHarnesses().pipe(
              Stream.runForEach((watched) => SubscriptionRef.set(statuses, watched)),
              Effect.retry({
                while: lostConnection,
                schedule: Schedule.spaced(JOURNAL_RETRY_SPACING),
              }),
              Effect.ignore,
              Effect.forkIn(connectionScope),
            )

            const follow = Effect.gen(function* () {
              let watching = first

              for (;;) {
                const ended = yield* Effect.result(watching)

                if (Result.isSuccess(ended)) return

                yield* Effect.logWarning("Lost the agent host's journal", ended.failure)

                if (!lostConnection(ended.failure) || (yield* gone(recorded.port))) break

                yield* Effect.sleep(JOURNAL_RETRY_SPACING)
                watching = reconnect
              }

              yield* Scope.close(connectionScope, Exit.void)
              yield* shutDownHost(recorded)
              yield* stop(attached)
            }).pipe(Effect.forkIn(scope), Effect.asVoid)

            return { attached, follow }
          }).pipe(
            Scope.provide(scope),
            Effect.onError(() => Scope.close(scope, Exit.void)),
          )
        })

      const carriedOn = (client: HostClient) =>
        client.UnacknowledgedTurns().pipe(
          Effect.flatMap((unacknowledged) =>
            Effect.filter(
              unacknowledged,
              ({ threadId, turnId }) =>
                transcripts.runningTurn(threadId).pipe(
                  Effect.map((running) => glassStartedNoOtherTurn(running, turnId)),
                  Effect.orElseSucceed(() => false),
                ),
              { concurrency: 1 },
            ),
          ),
          Effect.map((kept): CarriedOn => new Set(kept.map(({ threadId }) => threadId))),
        )

      const reattach = Effect.gen(function* () {
        const found = yield* readRecord

        if (Option.isNone(found)) return Option.none()

        const recorded = found.value

        const giveUp = shutDownHost(recorded).pipe(
          Effect.andThen(forget),
          Effect.as(
            Option.none<{
              readonly attached: Attached
              readonly follow: Effect.Effect<void>
              readonly carriedOn: CarriedOn
            }>(),
          ),
        )

        if (recorded.fingerprint !== (yield* readBundleFingerprint))
          return yield* Effect.logWarning(
            "The agent host an earlier launch left running is from another build",
          ).pipe(Effect.andThen(giveUp))

        if (yield* gone(recorded.port))
          return yield* Effect.logWarning(
            "The agent host an earlier launch left running doesn't answer",
          ).pipe(Effect.andThen(giveUp))

        return yield* attach(recorded, "recorded").pipe(
          Effect.flatMap(({ attached, follow }) =>
            carriedOn(attached.client).pipe(
              Effect.map((carried) => Option.some({ attached, follow, carriedOn: carried })),
              Effect.onError(() => Scope.close(attached.scope, Exit.void)),
            ),
          ),
          Effect.timeoutOrElse({
            duration: REATTACH_DEADLINE,
            orElse: () => Effect.fail(new ReattachTimedOut()),
          }),
          Effect.catchCause((cause) =>
            Effect.logWarning("Couldn't reattach to the agent host", cause).pipe(
              Effect.andThen(giveUp),
            ),
          ),
        )
      })

      const launch = Effect.gen(function* () {
        const token = newHostToken()
        const known = yield* readBundleFingerprint

        const started = Effect.acquireRelease(
          Effect.tryPromise(async () => {
            mkdirSync(dirname(config.logFile), { recursive: true })
            const log = openSync(config.logFile, "a")

            try {
              const entry = nodeEntry(config.agentHostBundle)

              const child = spawn(entry.command, entry.args, {
                env: {
                  ...process.env,
                  ...entry.env,
                  GLASS_HOST_TOKEN: token,
                  GLASS_HOST_RECORD: recordPath,
                },
                detached: true,
                windowsHide: true,
                stdio: ["ignore", log, log, "pipe"],
              })

              await once(child, "spawn")
              child.unref()

              return child
            } finally {
              closeSync(log)
            }
          }),
          (child, exit) => (Exit.isSuccess(exit) ? Effect.void : Effect.sync(() => child.kill())),
        )

        return yield* Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            const child = yield* started
            const port = yield* restore(Effect.tryPromise(() => hostPort(child)))
            const made = { port, token, fingerprint: known }

            yield* record(made)

            const { attached, follow } = yield* restore(attach(made, "new")).pipe(
              Effect.onError(() => forget),
            )

            yield* follow

            return attached
          }),
        ).pipe(Effect.scoped)
      })

      const resume = yield* hostLock
        .step(hostKey, {
          check: reattach,
          save: (reattached) => holdingHost(Effect.succeed(reattached)),
          apply: (reattached) =>
            holdingHost(
              Effect.sync(() => {
                if (Option.isNone(reattached)) return notResumed

                step({ type: "reattached", ...reattached.value })

                return { reattached: true, carriedOn: reattached.value.carriedOn }
              }),
            ),
        })
        .pipe(
          Effect.tapCause((cause) => Effect.logWarning("Couldn't resume the agent host", cause)),
          Effect.orElseSucceed(() => notResumed),
          Effect.cached,
        )

      const clientHosting = (threadId: string | null) =>
        resume.pipe(
          Effect.andThen(
            hostLock.step(hostKey, {
              check: Effect.gen(function* () {
                const running = attachedOf(host)

                if (running !== null) return { launched: false, attached: running }

                return { launched: true, attached: yield* launch }
              }),
              save: (ready) => holdingHost(Effect.succeed(ready)),
              apply: (ready) =>
                holdingHost(
                  Effect.sync(() => {
                    if (ready.launched) step({ type: "launched", attached: ready.attached })

                    if (threadId !== null) step({ type: "hosted", threadId })

                    return ready.attached.client
                  }),
                ),
            }),
          ),
          Effect.tapCause((cause) => Effect.logWarning("Couldn't start the agent host", cause)),
          Effect.mapError(unavailable),
        )

      const withRunning = (use: (client: HostClient) => Effect.Effect<void>) =>
        hostLock.exclusive(
          hostKey,
          Effect.suspend(() => {
            const attached = attachedOf(host)

            return attached === null ? Effect.void : use(attached.client)
          }),
        )

      const hostOrProblem = clientHosting(null).pipe(
        Effect.catch(({ message }) => hostless(message)),
        Effect.asVoid,
      )

      yield* settings.changes.pipe(
        Stream.map(({ harnesses }) => harnesses),
        Stream.changesWith(sameHarnesses),
        Stream.runForEach(() =>
          hostOrProblem.pipe(
            Effect.andThen(
              withRunning((client) =>
                configure(client, "changed").pipe(
                  Effect.tapError((cause) =>
                    Effect.logWarning("Couldn't configure the harnesses", cause),
                  ),
                  Effect.ignore,
                ),
              ),
            ),
          ),
        ),
        Effect.forkIn(backendScope),
      )

      return LocalAgentHost.of({
        client: clientHosting(null),
        clientFor: clientHosting,
        unhost: (threadId) =>
          Effect.sync(() => {
            step({ type: "unhosted", threadId })
          }),
        running: Effect.sync(() => Option.fromNullishOr(attachedOf(host)?.client)),
        resume,
        followReattached: resume.pipe(
          Effect.andThen(
            Effect.suspend(() => pendingFollow(step({ type: "followed" })) ?? Effect.void),
          ),
        ),
        lifetimeOf: (client) =>
          Effect.sync(() => {
            const attached = attachedOf(host)

            return attached?.client === client ? Option.some(attached.scope) : Option.none()
          }),
        subscribeStopped: PubSub.subscribe(stopped).pipe(Effect.map(Stream.fromSubscription)),
        harnesses: Stream.unwrap(hostOrProblem.pipe(Effect.as(SubscriptionRef.changes(statuses)))),
        refreshHarness: (harness) =>
          hostOrProblem.pipe(
            Effect.andThen(
              withRunning((client) =>
                client.RecheckHarness({ harness }).pipe(
                  Effect.tapError((cause) =>
                    Effect.logWarning("Couldn't recheck the harness", cause),
                  ),
                  Effect.ignore,
                ),
              ),
            ),
          ),
      })
    }),
  )
}
