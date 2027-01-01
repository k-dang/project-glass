import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import * as NodeSocket from "@effect/platform-node/NodeSocket"
import { assert } from "@effect/vitest"
import { RPC_PATH } from "@glass/contracts"
import { Effect, FileSystem, Schema, Stream } from "effect"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import {
  HOST_TOKEN_HEADER,
  hostRecordPath,
  readHostRecord,
  RecordedHost,
} from "../src/agentHost/hostAddress"
import { AgentHostRpcs, type JournalEntry } from "../src/agentHost/protocol"
import { greet } from "../src/hostJournal"
import { connectRpcClient } from "../src/rpcSocket"
import { eventually } from "./eventually"
import { until } from "./until"

export const recordedHost = (home: string) => {
  const dataDirectory = join(home, ".project-glass")

  const read = FileSystem.FileSystem.pipe(
    Effect.flatMap((fs) => readHostRecord(fs, hostRecordPath(dataDirectory))),
    Effect.orDie,
    Effect.provide(NodeFileSystem.layer),
  )

  return {
    read,
    fingerprint: (fingerprint: string) =>
      read.pipe(
        Effect.map((recorded) =>
          writeFileSync(
            hostRecordPath(dataDirectory),
            Schema.encodeSync(RecordedHost)({ ...recorded, fingerprint }),
          ),
        ),
      ),
  }
}

const connectToHost = (home: string) =>
  Effect.gen(function* () {
    const { port, token } = yield* recordedHost(home).read

    return yield* connectRpcClient(AgentHostRpcs, `ws://127.0.0.1:${port}${RPC_PATH}`, {
      [HOST_TOKEN_HEADER]: token,
    })
  })

export const hostTurnsAcknowledged = (home: string) =>
  Effect.gen(function* () {
    const witness = yield* connectToHost(home)

    yield* eventually(Effect.map(witness.UnacknowledgedTurns(), (turns) => assert.isEmpty(turns)))
  }).pipe(Effect.scoped, Effect.provide(NodeSocket.layerWebSocketConstructor))

export const hostJournalShows = (
  home: string,
  arrived: (entries: ReadonlyArray<JournalEntry>) => boolean,
  waitingFor: string,
) =>
  Effect.gen(function* () {
    const witness = yield* connectToHost(home)

    yield* until(
      witness.WatchJournal({ host: yield* greet(witness), after: 0 }).pipe(
        Stream.scan(
          (): ReadonlyArray<JournalEntry> => [],
          (seen, entry) => [...seen, entry],
        ),
      ),
      arrived,
      waitingFor,
    )
  }).pipe(Effect.scoped, Effect.provide(NodeSocket.layerWebSocketConstructor))
