import { openOutbox, OutboxError } from "./outbox"
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer"
import {
  Config,
  Context,
  Deferred,
  Effect,
  FileSystem,
  Layer,
  Option,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect"
import { HttpServer } from "effect/http"
import { closeSync, writeSync } from "node:fs"
import { createServer } from "node:http"
import { Changes } from "../Changes"
import { FolderFiles } from "./FolderFiles"
import { forgottenByGlass } from "./forgotten"
import type { HarnessSettings } from "@glass/contracts"
import { HostHarnesses } from "./HostHarnesses"
import { HostThreads, type Harnesses } from "./HostThreads"
import { HostGlassTools } from "./HostGlassTools"
import { Journal, LocalOutbox } from "./Journal"
import { Git } from "../git"
import { HostReady } from "./protocol"
import { hostServer, portOf } from "./server"

const unattended = (journal: Journal["Service"], threads: HostThreads["Service"]) => {
  const readAttendanceAndTurnsAtOnce = Effect.sync(
    () =>
      [
        SubscriptionRef.getUnsafe(journal.attendance),
        SubscriptionRef.getUnsafe(threads.runningTurns),
      ] as const,
  )

  return Stream.merge(
    SubscriptionRef.changes(journal.attendance),
    SubscriptionRef.changes(threads.runningTurns),
  ).pipe(
    Stream.mapEffect(() => readAttendanceAndTurnsAtOnce),
    Stream.dropWhile(([{ followers }]) => followers === 0),
    Stream.filter(
      ([{ followers, unacknowledged }, turns]) =>
        followers === 0 && turns.size === 0 && unacknowledged === 0,
    ),
    Stream.runHead,
  )
}

const reportReady = (address: HttpServer.HttpServer["Service"]["address"]) =>
  Effect.sync(() => {
    writeSync(3, Schema.encodeSync(HostReady)({ port: portOf(address) }))
    closeSync(3)
  })

export const serveAgentHost = <E, R>(
  starting: Effect.Effect<HarnessSettings, E, R>,
  harnesses: (settings: HarnessSettings) => Effect.Effect<Harnesses, never, R>,
  changes: typeof Changes.layer = Changes.layer,
) =>
  Effect.gen(function* () {
    const token = yield* Config.Redacted("GLASS_HOST_TOKEN")

    const port = yield* Config.schema(
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 65535 })),
      "GLASS_HOST_PORT",
    ).pipe(Config.option)

    const standalone = Option.isSome(port)
    const address = yield* Config.String("GLASS_HOST_ADDRESS").pipe(Config.withDefault("127.0.0.1"))
    const record = yield* Config.String("GLASS_HOST_RECORD").pipe(Config.option)

    const settings = yield* starting
    const context = yield* Effect.context<R>()

    const shutDown = yield* Deferred.make<void>()

    const outbox = Option.isSome(record) ? yield* openOutbox(record.value) : undefined

    if (outbox && (yield* outbox.pending).length)
      return yield* new OutboxError({ cause: "Local agent events await recovery" })

    const services = yield* Layer.build(
      hostServer({ token, shutDown }).pipe(
        Layer.provideMerge(
          NodeHttpServer.layer(createServer, {
            gracefulShutdownTimeout: "1 second",
            port: Option.getOrElse(port, () => 0),
            host: address,
          }),
        ),
        Layer.provideMerge(HostThreads.layer),
        Layer.provideMerge(
          HostHarnesses.make(
            (next) => harnesses(next).pipe(Effect.provideContext(context)),
            settings,
          ),
        ),
        Layer.provideMerge(HostGlassTools.layer),
        Layer.provideMerge(Journal.layer.pipe(Layer.provide(Layer.succeed(LocalOutbox, outbox)))),
        Layer.provide(changes),
        Layer.provide(FolderFiles.layer),
        Layer.provide(Git.layer),
      ),
    )

    if (Option.isSome(record)) {
      const fs = yield* FileSystem.FileSystem

      yield* Effect.addFinalizer(() => fs.remove(record.value, { force: true }).pipe(Effect.ignore))
    }

    if (!standalone || port.value === 0)
      yield* reportReady(Context.get(services, HttpServer.HttpServer).address)

    const journal = Context.get(services, Journal)

    yield* Effect.raceAllFirst([
      Deferred.await(shutDown),
      outbox ? Deferred.await(outbox.failed) : Effect.never,
      standalone ? Effect.never : unattended(journal, Context.get(services, HostThreads)),
      Option.match(record, {
        onNone: () => Effect.never,
        onSome: (path) => forgottenByGlass(path, token, journal.attendance),
      }),
    ])
  })
