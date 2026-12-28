import {
  hostHoldsPort,
  openOutbox,
  outboxPath,
  outboxBusy,
  journalWrites,
} from "./agentHost/outbox"
import {
  AgentHarness,
  HarnessChecking,
  HarnessOff,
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
import {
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
import { HOST_LOG_ARG } from "./agentHost/hostLog"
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
import { inRealTime } from "./realTime"
import { connectRpcClient } from "./rpcSocket"
import { ServerConfig } from "./ServerConfig"
import { SettingsStore } from "./SettingsStore"
import { Transcripts } from "./Transcripts"
import { WriteLock } from "./writeLock"
import { warn } from "./diagnosticLog"

const hostLock = WriteLock.keyed("LocalAgentHost.host")

const hostKey = "host"

const holdingHost = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.andThen(hostLock.held, effect)

const REATTACH_DEADLINE = "10 seconds"

const SHUTDOWN_DEADLINE = "5 seconds"

export const JOURNAL_RETRY_SPACING = Duration.seconds(1)

class ReattachTimedOut extends Data.TaggedError("ReattachTimedOut") {}

const lostConnection = (error: RpcClientError.RpcClientError | ThreadError | HostReplaced) =>
  Predicate.isTagged(error, "RpcClientError")

const unavailable = () =>
  new ThreadError({
    message: "Glass couldn't start the process that runs Threads. Restart Glass and try again.",
  })

const hostUrl = (port: number, path: string) => `http://127.0.0.1:${port}${path}`

const glassStartedNoOtherTurn = (running: string | null, hostTurn: string) =>
  running === null || running === hostTurn

const hostEnded = new Socket.SocketError({
  reason: new Socket.SocketOpenError({
    kind: "Unknown",
    cause: new Error("The recorded agent host has ended"),
  }),
})

const askToShutDown = ({ port, token }: Pick<RecordedHost, "port" | "token">) =>
  Effect.tryPromise((signal) =>
    fetch(hostUrl(port, SHUTDOWN_PATH), {
      method: "POST",
      headers: { [HOST_TOKEN_HEADER]: token },
      signal,
    }),
  ).pipe(
    Effect.timeoutOrElse({ duration: SHUTDOWN_DEADLINE, orElse: () => Effect.void }),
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
    readonly resumeThreads: Effect.Effect<CarriedOn>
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

      const hostAlive = ({ token }: RecordedHost) => hostHoldsPort(fs, recordPath, token)

      const shutDownHost = (recorded: RecordedHost) =>
        Effect.when(askToShutDown(recorded), hostAlive(recorded))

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

      const openOnceHostLetsGo = openOutbox(recordPath).pipe(
        Effect.retry({
          while: outboxBusy,
          times: 50,
          schedule: Schedule.spaced("100 millis"),
        }),
        inRealTime,
      )

      const recover = Effect.gen(function* () {
        if (!(yield* fs.exists(outboxPath(recordPath)))) return
        const outbox = yield* openOnceHostLetsGo
        const pending = yield* outbox.pending

        for (const [threadId, rows] of Map.groupBy(pending, (row) => row.entry.threadId)) {
          const last = rows.at(-1)

          if (!last) continue

          const [position] = yield* sql<{ readonly saved: number }>`
            SELECT CASE WHEN journal_host = ${last.host} THEN journal_saved ELSE 0 END AS saved
            FROM (
              SELECT id, journal_host, journal_saved FROM thread WHERE removing = 0
              UNION ALL SELECT id, journal_host, journal_saved FROM global_chat_session
            )
            WHERE id = ${threadId}
          `

          if (!position || position.saved >= last.entry.sequence) continue

          const events = rows
            .filter(
              (row) =>
                row.entry.sequence > position.saved &&
                !Predicate.isTagged(row.entry.event, "AgentStatusesChanged"),
            )
            .map((row) => row.entry.event)

          yield* transcripts.save(threadId, events, {
            host: last.host,
            through: last.entry.sequence,
          })

          yield* transcripts.advanceThreads([threadId], { type: "notOnHost" })
        }

        const last = pending.at(-1)

        if (last)
          yield* journalWrites.step(last.host, {
            check: Effect.void,
            save: () => outbox.prune(last.entry.sequence),
            apply: () => Effect.void,
          })
      }).pipe(
        Effect.scoped,
        Effect.tapCause((cause) => warn("Couldn't recover the local agent host's journal", cause)),
        Effect.mapError(
          () =>
            new ThreadError({
              message:
                "Couldn't recover the previous agent host's output. Restart Glass and try again.",
            }),
        ),
      )

      const stop = (attached: Attached) =>
        hostLock.step(hostKey, {
          check: Effect.sync(() => attachedOf(host) === attached),
          save: (current) =>
            holdingHost(
              current
                ? recover.pipe(Effect.ignore, Effect.andThen(forget), Effect.as(true))
                : Effect.succeed(false),
            ),
          apply: (current) =>
            holdingHost(
              Effect.gen(function* () {
                if (!current) return

                const before = step({ type: "stopped", attached })

                if (host === before) return

                yield* warn("The agent host stopped")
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
              Effect.flatMap(hostAlive(recorded), (alive) =>
                alive ? Effect.void : Effect.fail(hostEnded),
              ),
            ).pipe(
              Effect.provideService(Socket.WebSocketConstructor, webSocketConstructor),
              Scope.provide(connectionScope),
            )

            const hostId = yield* greet(client)

            yield* configure(client, "all")

            const savedByThread = sql<{ readonly id: string; readonly saved: number }>`
              SELECT id, journal_saved AS saved FROM thread WHERE journal_host = ${hostId}
              UNION ALL
              SELECT id, journal_saved FROM global_chat_session WHERE journal_host = ${hostId}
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

                yield* warn("Lost the agent host's journal", ended.failure)

                if (!lostConnection(ended.failure) || !(yield* hostAlive(recorded))) break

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
          return yield* warn(
            "The agent host an earlier launch left running is from another build",
          ).pipe(Effect.andThen(giveUp))

        if (!(yield* hostAlive(recorded)))
          return yield* warn("The agent host an earlier launch left running has ended").pipe(
            Effect.andThen(giveUp),
          )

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
            warn("Couldn't reattach to the agent host", cause).pipe(Effect.andThen(giveUp)),
          ),
        )
      })

      const launch = Effect.gen(function* () {
        const token = newHostToken()
        const known = yield* readBundleFingerprint

        const started = Effect.acquireRelease(
          Effect.tryPromise(async () => {
            const entry = nodeEntry(config.agentHostBundle, [HOST_LOG_ARG, config.logFile])

            const child = spawn(entry.command, entry.args, {
              env: {
                ...process.env,
                ...entry.env,
                GLASS_HOST_TOKEN: token,
                GLASS_HOST_RECORD: recordPath,
              },
              detached: true,
              windowsHide: true,
              stdio: ["ignore", "ignore", "ignore", "pipe"],
            })

            await once(child, "spawn")
            child.unref()

            return child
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
          Effect.tapCause((cause) => warn("Couldn't resume the agent host", cause)),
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

                yield* recover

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
          Effect.tapCause((cause) => warn("Couldn't start the agent host", cause)),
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

      yield* settings.harnessChanges.pipe(
        Stream.runForEach(() =>
          hostOrProblem.pipe(
            Effect.andThen(
              withRunning((client) =>
                configure(client, "changed").pipe(
                  Effect.tapError((cause) => warn("Couldn't configure the harnesses", cause)),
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
        resumeThreads: resume.pipe(
          Effect.tap(({ reattached }) =>
            reattached
              ? Effect.void
              : hostLock.exclusive(
                  hostKey,
                  Effect.suspend(() =>
                    attachedOf(host) === null ? recover.pipe(Effect.ignore) : Effect.void,
                  ),
                ),
          ),
          Effect.map((resumed) => resumed.carriedOn),
        ),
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
                  Effect.tapError((cause) => warn("Couldn't recheck the harness", cause)),
                  Effect.ignore,
                ),
              ),
            ),
          ),
      })
    }),
  )
}
