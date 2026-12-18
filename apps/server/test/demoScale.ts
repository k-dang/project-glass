import {
  type AgentHarness,
  PartSet,
  TextPart,
  ThinkingPart,
  ToolCallPart,
  TurnDone,
  TurnEnded,
  type TurnEnding,
  TurnFailed,
  TurnStarted,
  TurnStopped,
} from "@glass/contracts"
import { Config, Data, DateTime, Effect, Tracer } from "effect"
import { SqlClient } from "effect/sql"
import { randomUUID } from "node:crypto"
import type { HostEvent } from "../src/agentHost/protocol"
import { NewId } from "../src/NewId"
import { Transcripts } from "../src/Transcripts"
import { DEMO_REPOSITORY, demoBranch, scaledSettledPullRequest } from "./demoPullRequests"
import { lines } from "./demoScript"

const scaleKeys = ["threads", "turns", "prs", "busy", "settled", "files"] as const

type ScaleKey = (typeof scaleKeys)[number]

export type FakeScale = Readonly<Record<ScaleKey, number>>

const noScale: FakeScale = { threads: 0, turns: 1, prs: 0, busy: 0, settled: 0, files: 0 }

class FakeScaleError extends Data.TaggedError("FakeScaleError")<{
  readonly message: string
}> {}

const example = "threads=500,turns=40,busy=3"

const isScaleKey = (key: string): key is ScaleKey => scaleKeys.some((known) => known === key)

const parseFakeScale = Effect.fnUntraced(function* (spec: string) {
  const scale: Record<ScaleKey, number> = { ...noScale }
  const given = new Set<ScaleKey>()

  for (const entry of spec.split(",").map((part) => part.trim())) {
    if (entry === "") continue

    const [key = "", value, ...rest] = entry.split("=").map((part) => part.trim())

    if (!isScaleKey(key))
      return yield* new FakeScaleError({
        message: `GLASS_FAKE_SCALE has an unknown key "${key}". Use ${scaleKeys.join(", ")}, as in ${example}.`,
      })

    if (
      value === undefined ||
      rest.length > 0 ||
      !/^\d+$/.test(value) ||
      !Number.isSafeInteger(Number(value))
    )
      return yield* new FakeScaleError({
        message: `GLASS_FAKE_SCALE needs a whole number for ${key}, as in ${key}=3; it got "${entry}".`,
      })

    if (given.has(key))
      return yield* new FakeScaleError({ message: `GLASS_FAKE_SCALE gives ${key} twice.` })

    given.add(key)
    scale[key] = Number(value)
  }

  if (scale.settled > scale.threads)
    return yield* new FakeScaleError({
      message: `GLASS_FAKE_SCALE settles ${scale.settled} Threads but seeds only ${scale.threads}.`,
    })

  return scale
})

export const fakeScale = Config.String("GLASS_FAKE_SCALE").pipe(
  Config.withDefault(""),
  Effect.flatMap(parseFakeScale),
)

const topics = [
  "retry-backoff",
  "login-redirect",
  "cache-eviction",
  "search-index",
  "upload-progress",
  "webhook-signature",
  "rate-limiter",
  "session-timeout",
  "csv-export",
  "dark-mode-contrast",
  "flaky-sync-test",
  "slow-dashboard-query",
]

const reply = (turn: number) =>
  lines(
    `Step ${turn + 1}: I traced the change through the handler, the service and its tests.`,
    "",
    "- The handler only validates input and hands off to the service.",
    "- The service reads the saved rows, applies the change, and writes them back in one transaction.",
    "- The tests cover the happy path; I added one for the empty case.",
    "",
    "```ts",
    `export const step${turn + 1} = (rows: ReadonlyArray<Row>) => rows.filter((row) => row.active)`,
    "```",
    "",
    "Everything passes locally. Tell me if you want the follow-up split into its own PR.",
  )

const unusualEndings = [
  { ending: TurnDone.make({}), seen: false },
  { ending: TurnFailed.make({ reason: "The agent exited with code 1." }), seen: false },
  { ending: TurnStopped.make({}), seen: true },
]

const endingOf = (thread: number) =>
  unusualEndings[thread % 50] ?? { ending: TurnDone.make({}), seen: true }

const TURN_MINUTES = 3

const sentAtOf = (startedAt: DateTime.Utc, turn: number) =>
  DateTime.add(startedAt, { minutes: turn * TURN_MINUTES })

const endOf = (startedAt: DateTime.Utc, turn: number) =>
  DateTime.add(sentAtOf(startedAt, turn), { minutes: TURN_MINUTES - 1 })

const transcriptOf = (turns: number, startedAt: DateTime.Utc, lastEnding: TurnEnding) =>
  Array.from({ length: turns }, (_, turn): ReadonlyArray<HostEvent> => {
    const turnId = randomUUID()
    const sentAt = sentAtOf(startedAt, turn)

    return [
      TurnStarted.make({
        turnId,
        message:
          turn === 0 ? "Pick up the next piece of this work." : `Keep going with step ${turn + 1}.`,
        images: [],
        context: null,
        feedback: [],
        sentAt,
      }),
      PartSet.make({
        turnId,
        index: 0,
        part: ThinkingPart.make({ text: "Reading the relevant files before changing anything." }),
      }),
      PartSet.make({
        turnId,
        index: 1,
        part: ToolCallPart.make({
          toolCallId: `scale-${turnId}`,
          name: "bash",
          inputSummary: "pnpm test",
          input: JSON.stringify({ command: "pnpm test" }),
          output: "Test Files  12 passed (12)\n     Tests  148 passed (148)",
          status: "done",
          parentToolCallId: null,
        }),
      }),
      PartSet.make({ turnId, index: 2, part: TextPart.make({ text: reply(turn) }) }),
      TurnEnded.make({
        turnId,
        ended: {
          at: endOf(startedAt, turn),
          ending: turn === turns - 1 ? lastEnding : TurnDone.make({}),
        },
      }),
    ]
  }).flat()

// WARNING: Saving every Thread through Transcripts.save took about 9s for 500 Threads of 40 Turns, too close to the desktop's 20s start deadline, so one Thread per ending is saved and the rest copy its rows. Saving each ended Turn also records a wide event; the native tracer keeps the seeded ones out of the backend log.
export const seedScaledThreads = Effect.fnUntraced(function* (scale: FakeScale, folder: string) {
  const sql = yield* SqlClient.SqlClient
  const transcripts = yield* Transcripts
  const newId = yield* NewId
  const now = yield* DateTime.now
  const harnesses: ReadonlyArray<AgentHarness> = ["pi", "pi", "pi", "claude-code"]
  const saved = new Map<TurnEnding["_tag"], { readonly id: string; readonly thread: number }>()

  const copyTranscript = (
    from: { readonly id: string; readonly thread: number },
    to: string,
    thread: number,
  ) => {
    const suffix = `-${thread + 1}`
    const later = `${thread - from.thread} hours`

    return sql`
        INSERT INTO thread_turn (
          id, thread_id, message, sent_at, phase, ended, images, context, feedback, redelivers,
          unprompted, host_ended
        )
        SELECT
          id || ${suffix}, ${to}, message, strftime('%Y-%m-%dT%H:%M:%fZ', sent_at, ${later}), phase,
          json_set(
            ended, '$.at', strftime('%Y-%m-%dT%H:%M:%fZ', json_extract(ended, '$.at'), ${later})
          ),
          images, context, feedback, redelivers, unprompted, host_ended
        FROM thread_turn WHERE thread_id = ${from.id} ORDER BY rowid
      `.pipe(
      Effect.andThen(sql`
        INSERT INTO thread_turn_part (turn_id, position, part)
        SELECT
          p.turn_id || ${suffix}, p.position,
          CASE json_extract(p.part, '$._tag')
            WHEN 'ToolCall'
              THEN json_set(p.part, '$.toolCallId', json_extract(p.part, '$.toolCallId') || ${suffix})
            ELSE p.part
          END
        FROM thread_turn_part p JOIN thread_turn t ON t.id = p.turn_id
        WHERE t.thread_id = ${from.id} ORDER BY t.rowid, p.position
      `),
    )
  }

  yield* sql.withTransaction(
    Effect.gen(function* () {
      for (let thread = 0; thread < scale.threads; thread++) {
        const name = `scale/${topics[thread % topics.length]}-${thread + 1}`
        const id = newId(name)
        const { ending, seen } = endingOf(thread)

        const createdAt = DateTime.subtract(now, {
          hours: scale.threads - thread,
          minutes: scale.turns * TURN_MINUTES,
        })

        yield* sql`INSERT INTO thread ${sql.insert({
          id,
          name,
          owner: DEMO_REPOSITORY.owner,
          repo: DEMO_REPOSITORY.repo,
          base_branch: "main",
          harness: harnesses[thread % harnesses.length]!,
          folder,
          created_at: DateTime.formatIso(createdAt),
          branch:
            thread < scale.settled ? demoBranch(scaledSettledPullRequest(thread).title) : null,
          turn_seen_at: seen ? DateTime.formatIso(endOf(createdAt, scale.turns - 1)) : null,
        })}`

        const template = saved.get(ending._tag)

        if (template === undefined) {
          yield* transcripts.save(id, transcriptOf(scale.turns, createdAt, ending))
          saved.set(ending._tag, { id, thread })
        } else yield* copyTranscript(template, id, thread)
      }
    }),
  )
}, Effect.withTracer(Tracer.nativeTracer))
