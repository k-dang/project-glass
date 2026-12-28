import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import { assert, it } from "@effect/vitest"
import { Effect, FileSystem, Schema } from "effect"
import { rmSync, writeFileSync } from "node:fs"
import { isolatedHome } from "../../test/harness"
import { hostRecordPath, RecordedHost } from "./hostAddress"
import { hostHoldsPort, openOutbox } from "./outbox"

it.live("trusts the recorded port only while a host holds the outbox and its record stands", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const record = hostRecordPath(yield* isolatedHome)
    const trusted = hostHoldsPort(fs, record, "token")

    const write = () =>
      writeFileSync(
        record,
        Schema.encodeSync(RecordedHost)({ port: 5123, token: "token", fingerprint: "build" }),
      )

    write()

    yield* Effect.gen(function* () {
      yield* openOutbox(record)
      assert.isTrue(yield* trusted)

      rmSync(record)
      assert.isFalse(yield* trusted)
      write()
    }).pipe(Effect.scoped)

    assert.isFalse(yield* trusted)
  }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
)
