import { Data, Deferred, Effect, type FileSystem, Option, Predicate, Schema } from "effect"
import { openSync, closeSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { WriteLock } from "../writeLock"
import { recordNamesHost } from "./hostAddress"
import { JournalEntry } from "./protocol"

export const outboxPath = (record: string) => record + ".db"

export class OutboxError extends Data.TaggedError("OutboxError")<{ readonly cause: unknown }> {}

const attempt = <A>(run: () => A) =>
  Effect.try({ try: run, catch: (cause) => new OutboxError({ cause }) })

export const journalWrites = WriteLock.keyed("AgentHost.journal")

export const outboxBusy = (error: OutboxError) =>
  Predicate.hasProperty(error.cause, "errcode") && error.cause.errcode === 5

// WARNING: Keep the probe one synchronous step, or two at once would each take the other's lock for a host's.
const hostHoldsOutbox = (record: string) =>
  attempt(() => {
    const connection = new DatabaseSync(outboxPath(record), { readOnly: true })

    try {
      connection.exec("SELECT 1 FROM pending LIMIT 1")
    } finally {
      connection.close()
    }
  }).pipe(Effect.match({ onSuccess: () => false, onFailure: outboxBusy }))

// WARNING: Glass sends its token to the recorded port while this holds. A killed host loses its lock with its port, but one that ends by itself frees its port first, so it removes its record before that.
export const hostHoldsPort = (fs: FileSystem.FileSystem, record: string, token: string) =>
  Effect.when(hostHoldsOutbox(record), recordNamesHost(fs, record, token)).pipe(
    Effect.map(Option.getOrElse(() => false)),
  )

const stored = Schema.fromJsonString(Schema.Struct({ host: Schema.String, entry: JournalEntry }))

const encode = Schema.encodeSync(stored)

const decode = Schema.decodeUnknownSync(stored)

export const openOutbox = (record: string) =>
  Effect.gen(function* () {
    const path = outboxPath(record)

    const open = journalWrites.step(path, {
      check: Effect.void,
      save: () =>
        Effect.gen(function* () {
          yield* journalWrites.held

          const connection = yield* attempt(() => {
            closeSync(openSync(path, "a", 0o600))

            return new DatabaseSync(path)
          })

          yield* attempt(() =>
            connection.exec(`
                PRAGMA locking_mode = EXCLUSIVE;
                PRAGMA journal_mode = WAL;
                PRAGMA synchronous = FULL;
                BEGIN EXCLUSIVE;
                CREATE TABLE IF NOT EXISTS pending (sequence INTEGER PRIMARY KEY, payload TEXT NOT NULL);
                COMMIT;
              `),
          ).pipe(Effect.onError(() => Effect.sync(() => connection.close())))

          return connection
        }),
      apply: (_, connection) => Effect.succeed(connection),
    })

    const db = yield* Effect.acquireRelease(open, (connection) =>
      Effect.sync(() => connection.close()),
    )

    const insert = yield* attempt(() => db.prepare("INSERT INTO pending VALUES (?, ?)"))
    const remove = yield* attempt(() => db.prepare("DELETE FROM pending WHERE sequence <= ?"))

    const write = (run: () => void) => Effect.andThen(journalWrites.held, attempt(run))

    return {
      failed: yield* Deferred.make<never, OutboxError>(),
      pending: attempt(() =>
        db
          .prepare("SELECT payload FROM pending ORDER BY sequence")
          .all()
          .map((row) => decode(row.payload)),
      ),
      append: (host: string, entry: JournalEntry) =>
        write(() => insert.run(entry.sequence, encode({ host, entry }))),
      prune: (through: number) => write(() => remove.run(through)),
    }
  })

export type Outbox = Effect.Success<ReturnType<typeof openOutbox>>
