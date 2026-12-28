import type { AgentHarness, SandboxProvider, SandboxState } from "@glass/plugin"
import {
  Clock,
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Queue,
  Redacted,
  Schema,
  Scope,
} from "effect"
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer"
import { HttpRouter, HttpServer, HttpServerResponse } from "effect/http"
import { Rpc, RpcGroup, RpcSerialization, RpcServer } from "effect/rpc"
import { RPC_PATH } from "@glass/contracts"
import { mkdtempSync, rmSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import type { Socket } from "node:net"
import { Changes } from "../src/Changes"
import type { FolderFiles } from "../src/agentHost/FolderFiles"
import type { HostHarnesses } from "../src/agentHost/HostHarnesses"
import { HostThreads } from "../src/agentHost/HostThreads"
import type { HostGlassTools } from "../src/agentHost/HostGlassTools"
import { Journal } from "../src/agentHost/Journal"
import { Hello, SHUTDOWN_PATH } from "../src/agentHost/hostAddress"
import { hostServer } from "../src/agentHost/server"
import { missingLogin, noCapacity, SandboxGone } from "../src/sandboxFailures"

export type ProviderCall = "target" | "extend" | "remove" | "models"

type MakingCall = "prepare" | "allocate" | "setUp" | "startHost"

export interface InProcessSandboxSettings {
  readonly harnesses?: readonly [AgentHarness, ...Array<AgentHarness>]
  readonly holdAt?: MakingCall
  readonly failAt?: Exclude<MakingCall, "prepare">
  readonly missingLogin?: { readonly login: string; readonly fix: string }
  readonly noCapacity?: string
  readonly extensionMillis?: number
  readonly maxLifetimeMillis?: number
  readonly stall?: ProviderCall
}

const TWO_DAYS = Duration.toMillis(Duration.days(2))

const SandboxId = Schema.Struct({ threadId: Schema.String })

const threadIdOf = (state: SandboxState) => Schema.decodeUnknownSync(SandboxId)(state).threadId

const VersionedHost = RpcGroup.make(Hello)

const UnversionedHost = RpcGroup.make(Rpc.make("Acknowledge"))

const serveRpcs = <Rpcs extends Rpc.Any>(
  group: RpcGroup.RpcGroup<Rpcs>,
  handlers: Layer.Layer<Rpc.ToHandler<Rpcs>>,
  shutDown: Deferred.Deferred<void>,
) =>
  HttpRouter.serve(
    Layer.merge(
      RpcServer.layerHttp({ group, path: RPC_PATH, protocol: "websocket" }),
      HttpRouter.add(
        "POST",
        SHUTDOWN_PATH,
        Deferred.succeed(shutDown, undefined).pipe(
          Effect.as(HttpServerResponse.empty({ headers: { connection: "close" } })),
        ),
      ),
    ),
    { disableLogger: true, disableListenLog: true },
  ).pipe(Layer.provide(handlers), Layer.provide(RpcSerialization.layerJson))

export type HostKind =
  | { readonly kind: "current" }
  | { readonly kind: "unversioned" }
  | { readonly kind: "versioned"; readonly protocol: number }

const current: HostKind = { kind: "current" }

const otherHost = (
  kind: Exclude<HostKind, { readonly kind: "current" }>,
  shutDown: Deferred.Deferred<void>,
) =>
  kind.kind === "unversioned"
    ? serveRpcs(
        UnversionedHost,
        UnversionedHost.toLayer({ Acknowledge: () => Effect.void }),
        shutDown,
      )
    : serveRpcs(
        VersionedHost,
        VersionedHost.toLayer({
          Hello: () => Effect.succeed({ host: "other", protocol: kind.protocol }),
        }),
        shutDown,
      )

export const inProcessSandboxes = Effect.fnUntraced(function* (
  host: () => Layer.Layer<
    HostThreads | HostHarnesses | HostGlassTools | Journal | Changes | FolderFiles
  >,
) {
  const clock = yield* Clock.Clock
  const context = yield* Effect.context()
  const runPromise = Effect.runPromiseWith(context)
  const runFork = Effect.runForkWith(context)
  let settings: InProcessSandboxSettings = {}

  const waiting: Array<() => void> = []
  const holding = yield* Queue.unbounded<MakingCall>()
  const urls = new Map<string, string>()
  const gone = new Set<string>()
  const createdAt = new Map<string, number>()
  const expiries = new Map<string, Fiber.Fiber<void>>()

  const hosts = new Map<
    string,
    {
      readonly scope: Scope.Closeable
      readonly sockets: ReadonlySet<Socket>
      readonly token: string
      readonly journal: Journal["Service"] | undefined
    }
  >()

  const shutDowns = new Map<string, Deferred.Deferred<void>>()
  const events: Array<string> = []
  const branches = new Map<string, string>()

  const noteEnded = (threadId: string) => {
    if (!events.includes(`ended ${threadId}`)) events.push(`ended ${threadId}`)
  }

  const refuseLogin = () => {
    if (settings.missingLogin !== undefined)
      throw missingLogin(settings.missingLogin.login, settings.missingLogin.fix)
  }

  const held = (isHeld: () => boolean, signal?: AbortSignal, onAbort = () => {}) =>
    new Promise<void>((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason)

      signal?.addEventListener(
        "abort",
        () => {
          onAbort()
          reject(signal.reason)
        },
        { once: true },
      )

      const check = () => {
        if (signal?.aborted) return

        if (isHeld()) waiting.push(check)
        else resolve()
      }

      check()
    })

  const reached = async (call: MakingCall, signal?: AbortSignal) => {
    if (settings.holdAt === call) Queue.offerUnsafe(holding, call)

    await held(() => settings.holdAt === call, signal)
  }

  const failIfAsked = (call: MakingCall) => {
    if (settings.failAt === call) throw new Error(`The fake Sandbox failed in ${call}`)
  }

  const answered = (call: ProviderCall, signal: AbortSignal) =>
    held(
      () => settings.stall === call,
      signal,
      () => events.push(`abandoned ${call}`),
    )

  const stop = (threadId: string) =>
    Effect.suspend(() => {
      const running = hosts.get(threadId)
      hosts.delete(threadId)

      if (running === undefined) return Effect.void

      for (const socket of running.sockets) socket.destroy()

      return Scope.close(running.scope, Exit.void)
    })

  const serveHost = async (threadId: string, token: string, kind: HostKind) => {
    const scope = Scope.makeUnsafe()
    const root = mkdtempSync(join(tmpdir(), "glass-sandbox-"))
    const shutDown = Deferred.makeUnsafe<void>()
    const server = createServer()
    const sockets = new Set<Socket>()

    server.on("connection", (socket) => {
      sockets.add(socket)
      socket.once("close", () => sockets.delete(socket))
    })

    const services = await runPromise(
      Layer.buildWithScope(
        (kind.kind === "current"
          ? hostServer({ token: Redacted.make(token), shutDown }).pipe(
              Layer.updateService(HostThreads, (threads) =>
                HostThreads.of({
                  ...threads,
                  start: (start) =>
                    threads.start({ ...start, folder: join(root, basename(start.folder)) }),
                }),
              ),
              Layer.updateService(Changes, (changes) =>
                Changes.of({
                  ...changes,
                  branch: () => Effect.sync(() => branches.get(threadId) ?? null),
                  useBranch: (_folder, from, branch) =>
                    Effect.sync(() => {
                      if (branches.get(threadId) === from) branches.set(threadId, branch)

                      return branches.get(threadId) ?? null
                    }),
                }),
              ),
              Layer.provideMerge(host()),
            )
          : otherHost(kind, shutDown)
        ).pipe(
          Layer.provideMerge(NodeHttpServer.layer(() => server, { port: 0, host: "127.0.0.1" })),
        ),
        scope,
      ),
    )

    await runPromise(
      Scope.addFinalizer(
        scope,
        Effect.sync(() => rmSync(root, { recursive: true, force: true })),
      ),
    )

    hosts.set(threadId, {
      scope,
      sockets,
      token,
      journal: Context.getOrUndefined(services, Journal),
    })
    shutDowns.set(threadId, shutDown)
    urls.set(
      threadId,
      HttpServer.formatAddress(Context.get(services, HttpServer.HttpServer).address),
    )

    runFork(
      Deferred.await(shutDown).pipe(
        Effect.andThen(Effect.sync(() => noteEnded(threadId))),
        Effect.andThen(stop(threadId)),
      ),
    )
  }

  const provider: SandboxProvider = {
    name: "Fake Sandboxes",
    get harnesses() {
      return settings.harnesses ?? ["claude-code", "pi"]
    },
    prepare: async ({ threadId, branch }, preparing) => {
      refuseLogin()
      await reached("prepare", preparing)

      return {
        state: { threadId },
        allocate: async () => {
          await reached("allocate")

          if (settings.noCapacity !== undefined) throw noCapacity(settings.noCapacity)

          createdAt.set(threadId, clock.currentTimeMillisUnsafe())
          events.push(`allocated ${threadId}`)
          failIfAsked("allocate")

          return async (signal) => {
            await reached("setUp", signal)
            failIfAsked("setUp")
            branches.set(threadId, branch)
          }
        },
      }
    },
    startHost: async (state, { environment }, signal) => {
      const threadId = threadIdOf(state)
      await reached("startHost", signal)
      failIfAsked("startHost")
      await runPromise(stop(threadId))
      await serveHost(threadId, environment["GLASS_HOST_TOKEN"] ?? "", current)
    },
    target: async (state, signal) => {
      await answered("target", signal)
      const threadId = threadIdOf(state)

      if (gone.has(threadId)) throw new SandboxGone()

      const url = urls.get(threadId)

      if (url === undefined) throw new Error("No such fake Sandbox")

      return { url, headers: {} }
    },
    extend: async (state, signal) => {
      await answered("extend", signal)
      const threadId = threadIdOf(state)

      if (gone.has(threadId)) throw new SandboxGone()

      const expiresAt = Math.min(
        clock.currentTimeMillisUnsafe() + (settings.extensionMillis ?? TWO_DAYS),
        (createdAt.get(threadId) ?? clock.currentTimeMillisUnsafe()) +
          (settings.maxLifetimeMillis ?? TWO_DAYS),
      )

      reclaimAt(threadId, expiresAt)

      return new Date(expiresAt)
    },
    remove: async (state, signal) => {
      await answered("remove", signal)
      refuseLogin()

      const threadId = threadIdOf(state)
      const shutDown = shutDowns.get(threadId)

      if (shutDown !== undefined && Deferred.isDoneUnsafe(shutDown)) noteEnded(threadId)

      await runPromise(stop(threadId))
      urls.delete(threadId)
      events.push(`removed ${threadId}`)
    },
    models: async (_harness, signal) => {
      await answered("models", signal)

      return { defaultModel: null, models: [] }
    },
  }

  const reclaim = (threadId: string) =>
    stop(threadId).pipe(
      Effect.andThen(
        Effect.sync(() => {
          expiries.get(threadId)?.interruptUnsafe()
          expiries.delete(threadId)
          gone.add(threadId)
        }),
      ),
    )

  const reclaimAt = (threadId: string, expiresAt: number) => {
    expiries.get(threadId)?.interruptUnsafe()
    expiries.set(
      threadId,
      runFork(
        clock.sleep(Duration.millis(expiresAt - clock.currentTimeMillisUnsafe())).pipe(
          Effect.andThen(() => {
            expiries.delete(threadId)

            return reclaim(threadId)
          }),
        ),
      ),
    )
  }

  return {
    provider,
    events,
    branches,
    reachedHold: Queue.take(holding),
    configure: (next: InProcessSandboxSettings) => {
      settings = next

      for (const check of waiting.splice(0)) check()
    },
    stopHost: stop,
    dropConnections: (threadId: string) =>
      Effect.sync(() => {
        for (const socket of hosts.get(threadId)?.sockets ?? []) socket.destroy()
      }),
    restartHost: (threadId: string, kind: HostKind = current) =>
      Effect.suspend(() => {
        const running = hosts.get(threadId)

        if (running === undefined) return Effect.die(`No running host for ${threadId}`)

        return stop(threadId).pipe(
          Effect.andThen(Effect.promise(() => serveHost(threadId, running.token, kind))),
        )
      }),
    journal: (threadId: string) =>
      Effect.suspend(() => Effect.fromNullishOr(hosts.get(threadId)?.journal)).pipe(Effect.orDie),
    connections: (threadId: string) => hosts.get(threadId)?.sockets.size ?? 0,
    hostPort: (threadId: string) => Number(new URL(urls.get(threadId) ?? "").port),
    reclaim,
    setGone: (threadId: string, isGone: boolean) => {
      if (isGone) gone.add(threadId)
      else gone.delete(threadId)
    },
    closeAll: Effect.suspend(() => {
      return Effect.forEach(expiries.values(), Fiber.interrupt, { discard: true }).pipe(
        Effect.andThen(Effect.forEach([...hosts.keys()], stop, { discard: true })),
      )
    }),
  }
})
