import { NodeServices } from "@effect/platform-node"
import { assert, it } from "@effect/vitest"
import type { Transcript } from "@glass/contracts"
import { ConfigProvider, DateTime, Effect, Layer, Predicate } from "effect"
import { SqlClient } from "effect/sql"
import { DatabaseLive } from "../src/Database"
import { ServerConfig } from "../src/ServerConfig"
import { Transcripts } from "../src/Transcripts"
import { parseFakeScale, seedScaledThreads } from "./demoScale"
import { isolatedHome } from "./harness"

it.effect("reads each scale key and gives each seeded Thread one Turn unless told otherwise", () =>
  Effect.gen(function* () {
    assert.deepStrictEqual(yield* parseFakeScale("threads=500, turns=40,busy=3,settled=450"), {
      threads: 500,
      turns: 40,
      prs: 0,
      busy: 3,
      settled: 450,
    })
    assert.deepStrictEqual(yield* parseFakeScale("prs=200"), {
      threads: 0,
      turns: 1,
      prs: 200,
      busy: 0,
      settled: 0,
    })
  }),
)

const refusal = (spec: string) =>
  parseFakeScale(spec).pipe(
    Effect.flip,
    Effect.map(({ message }) => message),
  )

it.effect("refuses a spec it can't read, saying what is wrong", () =>
  Effect.gen(function* () {
    assert.strictEqual(
      yield* refusal("threads=5,users=2"),
      'GLASS_FAKE_SCALE has an unknown key "users". Use threads, turns, prs, busy, settled, as in threads=500,turns=40,busy=3.',
    )
    assert.strictEqual(
      yield* refusal("threads=lots"),
      'GLASS_FAKE_SCALE needs a whole number for threads, as in threads=3; it got "threads=lots".',
    )
    assert.strictEqual(
      yield* refusal("busy"),
      'GLASS_FAKE_SCALE needs a whole number for busy, as in busy=3; it got "busy".',
    )
    assert.strictEqual(yield* refusal("prs=1,prs=2"), "GLASS_FAKE_SCALE gives prs twice.")
    assert.strictEqual(
      yield* refusal("threads=3,settled=4"),
      "GLASS_FAKE_SCALE settles 4 Threads but seeds only 3.",
    )
  }),
)

const withoutIdsOrTimes = ({ turns }: Transcript) =>
  turns.map(({ id: _id, sentAt: _sentAt, ended, parts, ...turn }) => ({
    ...turn,
    ending: ended?.ending,
    parts: parts.map((part) =>
      Predicate.isTagged(part, "ToolCall") ? { ...part, toolCallId: "" } : part,
    ),
  }))

it.live(
  "copies a saved Thread's transcript to later Threads, an hour later for each Thread between",
  () =>
    Effect.gen(function* () {
      const home = yield* isolatedHome

      const configured = ConfigProvider.layer(
        ConfigProvider.fromEnvRecord({ GLASS_PORT: "0", GLASS_TOKEN: "unused", GLASS_HOME: home }),
      )

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const transcripts = yield* Transcripts

        yield* seedScaledThreads({ threads: 4, turns: 2, prs: 0, busy: 0, settled: 0 }, home)

        const rows = yield* sql<{ readonly id: string }>`SELECT id FROM thread ORDER BY created_at`
        const [saved, , , copied] = yield* Effect.forEach(rows, ({ id }) => transcripts.read(id))

        assert.deepStrictEqual(withoutIdsOrTimes(copied!), withoutIdsOrTimes(saved!))
        assert.deepStrictEqual(
          copied!.turns.map(({ sentAt }) => DateTime.toEpochMillis(sentAt)),
          saved!.turns.map(({ sentAt }) => DateTime.toEpochMillis(sentAt) + 3 * 3_600_000),
        )
        assert.lengthOf(new Set([...saved!.turns, ...copied!.turns].map(({ id }) => id)), 4)
      }).pipe(
        Effect.provide(
          Transcripts.layer.pipe(
            Layer.provideMerge(DatabaseLive),
            Layer.provide(NodeServices.layer),
            Layer.provide(ServerConfig.layer),
            Layer.provide(configured),
          ),
        ),
      )
    }),
)
